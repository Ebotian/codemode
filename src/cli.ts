import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { CM_PRIME_CARD, HELP_TEXT, parseCliArgs } from "./cli/commands/args.ts";
import { renderExplainAll, renderExplainCode } from "./cli/commands/explain.ts";
import { runAgyHook } from "./cli/hooks/agy.ts";
import { runPiHook, runPiHookServer } from "./cli/hooks/pi/server.ts";
import { runSelftest } from "./cli/selftest/runner.ts";
import { evaluateAudit, renderAuditAscii } from "./core/audit/git-audit.ts";
import { loadConfig } from "./core/config.ts";
import {
  type Diagnostic,
  makeVerdict,
  renderDiagnosticsAscii,
  renderVerdictJson,
  type Verdict,
} from "./core/diagnostics/diagnostic.ts";
import { evaluateCommand, evaluateFile, evaluatePathWrite } from "./core/engine.ts";
import { APP_VERSION } from "./version.ts";

const CM_VERSION = APP_VERSION;
const LINT_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"]);
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", ".cm-cache"]);

function computeDriverSha256(): string {
  try {
    const selfPath =
      existsSync(process.execPath) && path.basename(process.execPath) !== "bun"
        ? process.execPath
        : import.meta.path;
    const bytes = readFileSync(selfPath);
    const hasher = new Bun.CryptoHasher("sha256");
    hasher.update(bytes);
    return hasher.digest("hex");
  } catch {
    return "unknown";
  }
}

function collectLintTargets(
  cwd: string,
  rawPaths: readonly string[],
):
  | {
      readonly ok: true;
      readonly files: readonly string[];
    }
  | {
      readonly ok: false;
      readonly error: string;
    } {
  const files: string[] = [];
  const seen = new Set<string>();

  const walk = (absPath: string): void => {
    const st = statSync(absPath);
    if (st.isFile()) {
      if (LINT_EXTENSIONS.has(path.extname(absPath)) && !seen.has(absPath)) {
        seen.add(absPath);
        files.push(absPath);
      }
      return;
    }
    if (st.isDirectory()) {
      const entries = readdirSync(absPath, { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name),
      );
      for (const entry of entries) {
        if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
        walk(path.join(absPath, entry.name));
      }
    }
  };

  for (const p of rawPaths) {
    const abs = path.resolve(cwd, p);
    if (!existsSync(abs)) {
      return { ok: false, error: `lint target does not exist: '${p}'` };
    }
    walk(abs);
  }
  return { ok: true, files };
}

function emitVerdict(verdict: Verdict, json: boolean): number {
  if (json) {
    process.stdout.write(`${renderVerdictJson(verdict)}\n`);
  } else if (verdict.diagnostics.length > 0) {
    process.stderr.write(`${renderDiagnosticsAscii(verdict.diagnostics)}\n`);
  }
  return verdict.ok ? 0 : 2;
}

async function main(): Promise<number> {
  const parsed = parseCliArgs(process.argv.slice(2), process.cwd());
  if (!parsed.ok) {
    process.stderr.write(`cm: error: ${parsed.error}\n`);
    return 3;
  }

  const action = parsed.action;
  if (action.kind === "help") {
    process.stdout.write(`${HELP_TEXT}\n`);
    return 0;
  }
  if (action.kind === "version") {
    process.stdout.write(`cm ${CM_VERSION}\ndriver sha256 ${computeDriverSha256()}\n`);
    return 0;
  }
  if (action.kind === "prime") {
    process.stdout.write(`${CM_PRIME_CARD}\n`);
    return 0;
  }
  if (action.kind === "selftest") {
    const res = runSelftest();
    process.stdout.write(`${res.output}\n`);
    return res.ok ? 0 : 1;
  }
  if (action.kind === "explain") {
    const out = action.code !== undefined ? renderExplainCode(action.code) : renderExplainAll();
    process.stdout.write(`${out}\n`);
    return 0;
  }
  if (action.kind === "hook") {
    if (action.target === "agy") {
      return runAgyHook();
    }
    return action.serve ? runPiHookServer() : runPiHook();
  }

  const absDir = path.resolve(action.dir);
  if (!existsSync(absDir)) {
    process.stderr.write(`cm: error: directory does not exist: '${action.dir}'\n`);
    return 3;
  }

  const cfgRes = loadConfig(absDir);
  if (!cfgRes.ok) {
    process.stderr.write(`cm: error: ${cfgRes.error} (${cfgRes.configPath})\n`);
    return 3;
  }

  if (action.kind === "gate") {
    const verdict = evaluateCommand(
      {
        command: action.command,
        cwd: absDir,
        ...(action.only !== undefined ? { only: action.only } : {}),
        strict: action.strict,
      },
      cfgRes.config,
    );
    return emitVerdict(verdict, action.json);
  }

  if (action.kind === "gate-path") {
    const verdict = evaluatePathWrite(
      {
        filePath: action.filePath,
        cwd: absDir,
        ...(action.only !== undefined ? { only: action.only } : {}),
        strict: action.strict,
      },
      cfgRes.config,
    );
    return emitVerdict(verdict, action.json);
  }

  if (action.kind === "audit") {
    const report = evaluateAudit({ cwd: absDir, strict: action.strict }, cfgRes.config);
    if (action.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(`${renderAuditAscii(report)}\n`);
    }
    return report.ok ? 0 : 2;
  }

  // action.kind === "lint"
  const targets = collectLintTargets(absDir, action.paths);
  if (!targets.ok) {
    process.stderr.write(`cm: error: ${targets.error}\n`);
    return 3;
  }
  const allDiags: Diagnostic[] = [];
  for (const file of targets.files) {
    const v = evaluateFile(
      {
        filePath: file,
        cwd: absDir,
        ...(action.only !== undefined ? { only: action.only } : {}),
        strict: action.strict,
      },
      cfgRes.config,
    );
    allDiags.push(...v.diagnostics);
  }
  return emitVerdict(makeVerdict(allDiags), action.json);
}

main()
  .then((code) => {
    process.exit(code);
  })
  .catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`cm: internal error: ${msg}\n`);
    process.exit(1);
  });
