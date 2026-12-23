import path from "node:path";
import { type BoundaryContext, buildBoundaryContext, checkWriteBoundary } from "../boundary.ts";
import type { CmConfig } from "../config.ts";
import { sanitizeSingleLine } from "../diagnostics/diagnostic.ts";

export type AuditFileClass = "rw" | "contract" | "ledger" | "gatekeeper";

export interface AuditFileEntry {
  readonly path: string;
  readonly gitStatus: string;
  readonly cls: AuditFileClass;
  readonly reason?: string;
  readonly additions: number | null;
  readonly deletions: number | null;
}

export interface AuditReport {
  readonly ok: boolean;
  readonly inGitRepo: boolean;
  readonly rootDir: string;
  readonly tddMathcheckRoot: string | null;
  readonly dirtyCount: number;
  readonly rwCount: number;
  readonly contractDrift: readonly AuditFileEntry[];
  readonly ledgerDrift: readonly AuditFileEntry[];
  readonly gatekeeperDrift: readonly AuditFileEntry[];
  readonly rwDirty: readonly AuditFileEntry[];
}

export interface AuditEvalInput {
  readonly cwd: string;
  readonly strict?: boolean;
  readonly boundary?: BoundaryContext;
}

function runGit(
  cwd: string,
  args: readonly string[],
): { readonly ok: boolean; readonly stdout: string } {
  const gitBin = Bun.which("git");
  if (gitBin === null) {
    return { ok: false, stdout: "" };
  }
  try {
    const proc = Bun.spawnSync([gitBin, "-C", cwd, ...args], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    return {
      ok: proc.exitCode === 0,
      stdout: (proc.stdout ?? "").toString(),
    };
  } catch (err) {
    void err;
    return { ok: false, stdout: "" };
  }
}

function unquoteGitPath(raw: string): string {
  const trimmed = raw.trimEnd();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === "string") return parsed;
    } catch (err) {
      void err;
    }
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parsePorcelainStatus(
  raw: string,
): { readonly gitStatus: string; readonly relPath: string }[] {
  const out: { readonly gitStatus: string; readonly relPath: string }[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (line.length < 4) continue;
    const statusCode = line.slice(0, 2);
    let rel = line.slice(3);
    if ((statusCode[0] === "R" || statusCode[0] === "C") && rel.includes(" -> ")) {
      const arrowIdx = rel.indexOf(" -> ");
      rel = rel.slice(arrowIdx + 4);
    }
    const clean = unquoteGitPath(rel);
    if (clean.length === 0) continue;
    out.push({ gitStatus: statusCode.trim() || "M", relPath: clean });
  }
  return out;
}

function mergeNumstatOutput(
  out: Map<string, { readonly additions: number | null; readonly deletions: number | null }>,
  raw: string,
): void {
  for (const line of raw.split(/\r?\n/)) {
    if (line.length === 0) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const addRaw = parts[0] ?? "-";
    const delRaw = parts[1] ?? "-";
    const fileRaw = parts.slice(2).join("\t");
    const rel = unquoteGitPath(fileRaw);
    const additions = /^\d+$/.test(addRaw) ? Number.parseInt(addRaw, 10) : null;
    const deletions = /^\d+$/.test(delRaw) ? Number.parseInt(delRaw, 10) : null;
    out.set(rel, { additions, deletions });
  }
}

function collectNumstat(
  gitRoot: string,
): Map<string, { readonly additions: number | null; readonly deletions: number | null }> {
  const map = new Map<
    string,
    { readonly additions: number | null; readonly deletions: number | null }
  >();
  const headRes = runGit(gitRoot, ["diff", "--numstat", "HEAD"]);
  if (headRes.ok) {
    mergeNumstatOutput(map, headRes.stdout);
    return map;
  }
  const unstaged = runGit(gitRoot, ["diff", "--numstat"]);
  if (unstaged.ok) mergeNumstatOutput(map, unstaged.stdout);
  const staged = runGit(gitRoot, ["diff", "--cached", "--numstat"]);
  if (staged.ok) mergeNumstatOutput(map, staged.stdout);
  return map;
}

function shellQuoteArg(p: string): string {
  if (/^[A-Za-z0-9_./:-]+$/.test(p)) return p;
  return `'${p.replace(/'/g, "'\\''")}'`;
}

function formatEntryStats(entry: AuditFileEntry): string {
  if (entry.additions === null && entry.deletions === null) return "";
  const a = entry.additions !== null ? `+${entry.additions}` : "+?";
  const d = entry.deletions !== null ? `-${entry.deletions}` : "-?";
  return ` (${a}/${d})`;
}

export function evaluateAudit(input: AuditEvalInput, config: CmConfig): AuditReport {
  const absCwd = path.resolve(input.cwd);
  const topRes = runGit(absCwd, ["rev-parse", "--show-toplevel"]);
  if (!topRes.ok || topRes.stdout.trim().length === 0) {
    return {
      ok: true,
      inGitRepo: false,
      rootDir: absCwd,
      tddMathcheckRoot: null,
      dirtyCount: 0,
      rwCount: 0,
      contractDrift: [],
      ledgerDrift: [],
      gatekeeperDrift: [],
      rwDirty: [],
    };
  }

  const gitRoot = path.resolve(topRes.stdout.trim());
  let boundary = input.boundary;
  if (boundary === undefined) {
    const bRes = buildBoundaryContext(gitRoot, config.readonly, config.tddmathcheck);
    boundary = bRes.ok
      ? bRes.boundary
      : {
          rootDir: gitRoot,
          configGlobs: config.readonly,
          tddMathcheckRoot: null,
          tddMathcheckReadonlyFiles: new Set(),
          tddMathcheckDirPrefixes: [],
          tddMathcheckContractGlobs: [],
        };
  }

  const statusRes = runGit(gitRoot, ["status", "--porcelain=v1", "-uall"]);
  const parsed = statusRes.ok ? parsePorcelainStatus(statusRes.stdout) : [];
  const numstat = collectNumstat(gitRoot);

  const rwDirty: AuditFileEntry[] = [];
  const contractDrift: AuditFileEntry[] = [];
  const ledgerDrift: AuditFileEntry[] = [];
  const gatekeeperDrift: AuditFileEntry[] = [];

  for (const item of parsed) {
    const absTarget = path.resolve(boundary.rootDir, item.relPath);
    const hit = checkWriteBoundary(absTarget, boundary.rootDir, boundary);
    const stat = numstat.get(item.relPath);
    const entry: AuditFileEntry = {
      path: item.relPath,
      gitStatus: item.gitStatus,
      cls: hit === null ? "rw" : hit.tier,
      ...(hit !== null ? { reason: hit.reason } : {}),
      additions: stat?.additions ?? null,
      deletions: stat?.deletions ?? null,
    };

    if (entry.cls === "rw") rwDirty.push(entry);
    else if (entry.cls === "contract") contractDrift.push(entry);
    else if (entry.cls === "ledger") ledgerDrift.push(entry);
    else gatekeeperDrift.push(entry);
  }

  const strictContract =
    input.strict === true || config.boundary.contractEdit === "strict" || config.diagnostics.werror;
  const ok =
    gatekeeperDrift.length === 0 &&
    ledgerDrift.length === 0 &&
    (!strictContract || contractDrift.length === 0);

  return {
    ok,
    inGitRepo: true,
    rootDir: gitRoot,
    tddMathcheckRoot: boundary.tddMathcheckRoot,
    dirtyCount: parsed.length,
    rwCount: rwDirty.length,
    contractDrift,
    ledgerDrift,
    gatekeeperDrift,
    rwDirty,
  };
}

export function renderAuditAscii(report: AuditReport): string {
  if (!report.inGitRepo) {
    return "@AUDIT    git=none (not inside a git repository)";
  }

  const lines: string[] = [
    `@AUDIT    dirty=${report.dirtyCount} rw=${report.rwCount} contract_drift=${report.contractDrift.length} ledger_drift=${report.ledgerDrift.length} gatekeeper_drift=${report.gatekeeperDrift.length}`,
  ];

  for (const e of [...report.gatekeeperDrift, ...report.ledgerDrift]) {
    lines.push(
      `@BLOCKED  [${e.cls}] ${sanitizeSingleLine(e.gitStatus, 8)} ${sanitizeSingleLine(e.path, 160)}${formatEntryStats(e)}`,
    );
  }
  for (const e of report.contractDrift) {
    lines.push(
      `@DRIFT    [contract] ${sanitizeSingleLine(e.gitStatus, 8)} ${sanitizeSingleLine(e.path, 160)}${formatEntryStats(e)}`,
    );
  }

  if (report.contractDrift.length > 0) {
    const paths = report.contractDrift.map((e) => shellQuoteArg(sanitizeSingleLine(e.path, 160)));
    lines.push(`@NEXT     git diff -- ${paths.join(" ")}`);
    if (report.tddMathcheckRoot !== null) {
      lines.push('          tddmathcheck approve local --reason "<why>"');
    }
  }

  const allDrift = [...report.gatekeeperDrift, ...report.ledgerDrift, ...report.contractDrift];
  if (allDrift.length > 0) {
    const tracked = allDrift
      .filter((e) => e.gitStatus !== "??")
      .map((e) => shellQuoteArg(sanitizeSingleLine(e.path, 160)));
    const untracked = allDrift
      .filter((e) => e.gitStatus === "??")
      .map((e) => shellQuoteArg(sanitizeSingleLine(e.path, 160)));
    if (tracked.length > 0) {
      lines.push(`@ROLLBACK git restore -- ${tracked.join(" ")}`);
    }
    if (untracked.length > 0) {
      lines.push(`@ROLLBACK trash-put ${untracked.join(" ")}`);
    }
  }

  return lines.join("\n");
}
