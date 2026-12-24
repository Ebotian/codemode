import { readFileSync } from "node:fs";
import path from "node:path";
import type { ShellNode } from "../../../../src/frontends/shell/ast.ts";
import { parseShell } from "../../../../src/frontends/shell/parser.ts";
import { truncateLinesBudget } from "../../../../src/pty/sanitize.ts";
import { evaluateDominance, hoeffdingRadius, powerSampleSize } from "../base/stats.ts";
import { sha256Hex, stableJson } from "../base/types.ts";

const AUDIT_ROOT = path.resolve(import.meta.dir, "../..");
const REPO_ROOT = path.resolve(AUDIT_ROOT, "../..");
const TARGET_DIR = path.join(REPO_ROOT, "todo", "20261224T075507Z-todo");

export interface ColdWarmFlipRow {
  readonly caseName: string;
  readonly arm: string;
  readonly coldOk: number;
  readonly warmOk: number;
  readonly coldActuals: readonly string[];
  readonly warmActuals: readonly string[];
}

export interface StatsAuditResult {
  readonly kind: "proposal-stats";
  readonly recheckExitCode: number;
  readonly typstBarDRepr: string;
  readonly barDBugConfirmed: boolean;
  readonly sampleSizeComparison: ReturnType<typeof powerSampleSize>;
  readonly tiedStochasticFailure: ReturnType<typeof evaluateDominance>;
  readonly correctedGateExample: ReturnType<typeof evaluateDominance>;
  readonly coldWarmFlips: readonly ColdWarmFlipRow[];
  readonly dominanceSmtMissingJBehavior: boolean;
}

export interface CodeAuditResult {
  readonly kind: "proposal-code";
  readonly sanitize120B: {
    readonly maxBytes: number;
    readonly actualLines: number;
    readonly actualBytes: number;
    readonly overflowFactor: number;
    readonly truncated: boolean;
  };
  readonly sanitizeEdgeCases: readonly {
    readonly label: string;
    readonly maxBytes: number;
    readonly actualBytes: number;
    readonly exceededBudget: boolean;
  }[];
  readonly shellAstVsRegex: readonly {
    readonly command: string;
    readonly regexMatched: boolean;
    readonly astHasPipeline: boolean;
    readonly falsePositive: boolean;
  }[];
  readonly experimentUtf8AndMarker: {
    readonly utf8SplitInvalidBytes: boolean;
    readonly markerCollisionSpoofedCount: number;
  };
  readonly previewEdgeProbes: {
    readonly piSurrogateSplit: boolean;
    readonly qwenSurrogateSplit: boolean;
    readonly doubleEscapeRatio: number;
  };
  readonly w405NearLimitFiles: readonly {
    readonly path: string;
    readonly lines: number;
    readonly headroom: number;
  }[];
  readonly digest: string;
}

function collectPipelines(node: ShellNode | null | undefined): number {
  if (!node) return 0;
  if (node.kind === "pipeline") {
    return (
      (node.commands.length > 1 ? 1 : 0) +
      node.commands.reduce((acc, c) => acc + collectPipelines(c), 0)
    );
  }
  if (node.kind === "list") {
    return node.items.reduce((acc, item) => acc + collectPipelines(item.node), 0);
  }
  if (node.kind === "compound") {
    return node.body.reduce((acc, b) => acc + collectPipelines(b), 0);
  }
  return 0;
}

/** Group scored.json rows by (case, arm) and isolate deterministic cold/warm flips. */
export function summarizeColdWarmFlips(
  scoredRaw: ReadonlyArray<{
    case: string;
    arm: string;
    mode: string;
    correct: boolean;
    actual: string;
  }>,
): readonly ColdWarmFlipRow[] {
  const grouped = new Map<
    string,
    { coldOk: number; warmOk: number; coldActuals: string[]; warmActuals: string[] }
  >();
  for (const row of scoredRaw) {
    const key = `${row.case}::${row.arm}`;
    const entry = grouped.get(key) ?? { coldOk: 0, warmOk: 0, coldActuals: [], warmActuals: [] };
    if (row.mode === "cold") {
      if (row.correct) entry.coldOk += 1;
      entry.coldActuals.push(row.actual);
    } else {
      if (row.correct) entry.warmOk += 1;
      entry.warmActuals.push(row.actual);
    }
    grouped.set(key, entry);
  }
  const coldWarmFlips: ColdWarmFlipRow[] = [];
  for (const [k, v] of grouped.entries()) {
    if (v.coldOk !== v.warmOk) {
      const [caseName = "", arm = ""] = k.split("::");
      coldWarmFlips.push({
        caseName,
        arm,
        coldOk: v.coldOk,
        warmOk: v.warmOk,
        coldActuals: [...new Set(v.coldActuals)],
        warmActuals: [...new Set(v.warmActuals)],
      });
    }
  }
  return coldWarmFlips;
}

/** Audit Typst formulas, dominance.smt2, Hoeffding power, and scored.json cold/warm flips. */
export function auditTypstAndSmt(): StatsAuditResult {
  const recheck = Bun.spawnSync(["sh", path.join(TARGET_DIR, "recheck.sh")], {
    cwd: TARGET_DIR,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  if (recheck.exitCode !== 0) {
    throw new Error(`Baseline recheck.sh failed: ${recheck.stderr.toString("utf8")}`);
  }

  const typstEval = Bun.spawnSync(
    ["typst", "eval", "--in", path.join(TARGET_DIR, "main.typ"), "repr($bar(d)$)"],
    { cwd: TARGET_DIR, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
  );
  if (typstEval.exitCode !== 0) {
    throw new Error(`typst eval failed: ${typstEval.stderr.toString("utf8")}`);
  }
  const typstBarDRepr = typstEval.stdout.toString("utf8").trim();
  const barDBugConfirmed = typstBarDRepr.includes("sequence([|], [d], [|])");

  const sampleSizeComparison = powerSampleSize(2, 0.05, 60, 0.05, 0.2);

  const tiedStochasticFailure = evaluateDominance(
    [
      {
        id: "task_pass_rate",
        kind: "protected_stochastic",
        meanDiff: 0,
        rangeWidth: 1,
        nClusters: 100,
        nonInferiorityMargin: 0,
        structuralZeroProof: false,
      },
      {
        id: "followup_reads",
        kind: "behavior_target",
        meanDiff: -0.25,
        rangeWidth: 1,
        nClusters: 100,
        nonInferiorityMargin: 0,
        structuralZeroProof: false,
      },
    ],
    6,
  );

  const correctedGateExample = evaluateDominance(
    [
      {
        id: "task_pass_rate",
        kind: "protected_stochastic",
        meanDiff: 0,
        rangeWidth: 1,
        nClusters: 600,
        nonInferiorityMargin: 0.1,
        structuralZeroProof: false,
      },
      {
        id: "followup_reads",
        kind: "behavior_target",
        meanDiff: -0.25,
        rangeWidth: 1,
        nClusters: 600,
        nonInferiorityMargin: 0,
        structuralZeroProof: false,
      },
    ],
    6,
  );

  const scoredRaw = JSON.parse(
    readFileSync(path.join(TARGET_DIR, "live/runs/20261224T084649Z/scored.json"), "utf8"),
  ) as Array<{ case: string; arm: string; mode: string; correct: boolean; actual: string }>;
  const coldWarmFlips = summarizeColdWarmFlips(scoredRaw);

  const smtText = readFileSync(path.join(TARGET_DIR, "evidence/dominance.smt2"), "utf8");
  const dominanceSmtMissingJBehavior = smtText.includes("(or (< x 0) (< y 0) (< z 0))");

  return {
    kind: "proposal-stats",
    recheckExitCode: recheck.exitCode,
    typstBarDRepr,
    barDBugConfirmed,
    sampleSizeComparison,
    tiedStochasticFailure,
    correctedGateExample,
    coldWarmFlips,
    dominanceSmtMissingJBehavior,
  };
}

/** Probe sanitize.ts 120B overflow, Shell AST vs regex STAGES, UTF-8/marker bugs, and W405 line counts. */
export function auditCorpusAndSanitize(stats: StatsAuditResult): CodeAuditResult {
  const radSanity = hoeffdingRadius(1, 100, 1);
  if (radSanity <= 0 || !stats.barDBugConfirmed) {
    throw new Error("Stats invariant precheck failed");
  }

  // 1. Live invocation of repo src/pty/sanitize.ts truncateLinesBudget
  const longLines = Array.from({ length: 12 }, (_, i) => `line-${i}: ${"X".repeat(380)}`);
  const res120 = truncateLinesBudget(longLines, 64, 120, "s1", 1);
  const res120Bytes = Buffer.byteLength(res120.lines.join("\n"), "utf8");

  const edgeSpecs: Array<{ label: string; lines: string[]; maxBytes: number }> = [
    { label: "budget_120B", lines: longLines, maxBytes: 120 },
    { label: "budget_1B", lines: longLines, maxBytes: 1 },
    {
      label: "cjk_utf8_3x",
      lines: Array.from({ length: 10 }, () => "中文".repeat(80)),
      maxBytes: 300,
    },
    { label: "single_huge_line", lines: ["A".repeat(4000)], maxBytes: 120 },
  ];
  const sanitizeEdgeCases = edgeSpecs.map((spec) => {
    const r = truncateLinesBudget(spec.lines, 64, spec.maxBytes, "s1", 1);
    const actualBytes = Buffer.byteLength(r.lines.join("\n"), "utf8");
    return {
      label: spec.label,
      maxBytes: spec.maxBytes,
      actualBytes,
      exceededBudget: actualBytes > spec.maxBytes,
    };
  });

  // 2. Shell AST (src/frontends/shell/parser.ts) vs study/scan.py STAGES regex
  const stagesRegex =
    /(?<!\|)\|\s*(grep|rg|awk|sed|cut|head|tail|sort|uniq|wc|jq|yq|diff|comm|tee)(?=\s|$)/;
  const shellSamples = [
    'rg "foo|head" src/',
    'echo "status: ok | grep error"',
    "cat <<'EOF'\nalpha | sort\nEOF",
    "rg foo src/ | head -n 5",
  ];
  const shellAstVsRegex = shellSamples.map((cmd) => {
    const parsed = parseShell(cmd, "audit.sh");
    const astHasPipeline = collectPipelines(parsed.root) > 0;
    const regexMatched = stagesRegex.test(cmd);
    return {
      command: cmd,
      regexMatched,
      astHasPipeline,
      falsePositive: regexMatched && !astHasPipeline,
    };
  });

  // 3. UTF-8 mid-codepoint slicing & @repeat sentinel collision in study/experiment.py logic
  const utf8Buf = Buffer.from(`${"A".repeat(511)}中文${"B".repeat(600)}`, "utf8");
  const headSlice = utf8Buf.subarray(0, 512);
  const tailSlice = utf8Buf.subarray(utf8Buf.length - 512);
  const roundtripHead = Buffer.from(headSlice.toString("utf8"), "utf8");
  const utf8SplitInvalidBytes = !headSlice.equals(roundtripHead) || tailSlice.length !== 512;

  const spoofPayload = "hdr\n@repeat 999\n@repeat 999\ntail";
  const markerCollisionSpoofedCount = (spoofPayload.match(/^@repeat /gm) ?? []).length;

  // 4. UTF-16 surrogate pair boundary & double escaping check
  const emoji = "😀"; // 2 UTF-16 code units, 4 UTF-8 bytes
  const surrogateSample = `${"A".repeat(1023) + emoji}Z`;
  const jsSlice = surrogateSample.slice(0, 1024);
  const lastCodeUnit = jsSlice.charCodeAt(jsSlice.length - 1);
  const qwenSurrogateSplit = lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff;
  const escapedInput = '\\"'.repeat(512);
  const doubleEscapeRatio = Number(
    (
      Buffer.byteLength(JSON.stringify(escapedInput), "utf8") /
      Buffer.byteLength(escapedInput, "utf8")
    ).toFixed(3),
  );

  // 5. W405 500-line cliff check on repository integration points
  const watchTargets = [
    "src/core/autofix/autofix.ts",
    "src/cli/hooks/pi/evaluate.ts",
    "src/pty/sanitize.ts",
    "src/pty/tui-diff.ts",
    "src/pty/session/helpers.ts",
    "src/pty/session/io.ts",
  ];
  const w405NearLimitFiles = watchTargets.map((rel) => {
    const lines = readFileSync(path.join(REPO_ROOT, rel), "utf8").split("\n").length - 1;
    return { path: rel, lines, headroom: 500 - lines };
  });

  const partial = {
    kind: "proposal-code" as const,
    sanitize120B: {
      maxBytes: 120,
      actualLines: res120.lines.length,
      actualBytes: res120Bytes,
      overflowFactor: Number((res120Bytes / 120).toFixed(2)),
      truncated: res120.truncated,
    },
    sanitizeEdgeCases,
    shellAstVsRegex,
    experimentUtf8AndMarker: { utf8SplitInvalidBytes, markerCollisionSpoofedCount },
    previewEdgeProbes: {
      piSurrogateSplit: false,
      qwenSurrogateSplit,
      doubleEscapeRatio,
    },
    w405NearLimitFiles,
  };
  const digest = sha256Hex(stableJson(partial));
  return { ...partial, digest };
}

/** Execute proposal-stats or proposal-code live audit and return verified JSON payload. */
export function runProposalAudit(
  mode: "proposal-stats" | "proposal-code",
): StatsAuditResult | CodeAuditResult {
  const stats = auditTypstAndSmt();
  if (mode === "proposal-stats") {
    if (!stats.barDBugConfirmed || stats.sampleSizeComparison.power80N !== 12365) {
      throw new Error("Stats audit invariants did not match expected mathematical defects");
    }
    if (stats.tiedStochasticFailure.admissible || !stats.correctedGateExample.admissible) {
      throw new Error("Dominance evaluation mismatch");
    }
    if (stats.coldWarmFlips.length < 2) {
      throw new Error("Expected cold/warm flips in scored.json");
    }
    return stats;
  }
  const code = auditCorpusAndSanitize(stats);
  if (code.sanitize120B.actualBytes <= 120 || !code.experimentUtf8AndMarker.utf8SplitInvalidBytes) {
    throw new Error("Failed to reproduce expected sanitize/UTF-8 defects");
  }
  if (!code.shellAstVsRegex.some((r) => r.falsePositive)) {
    throw new Error("Failed to detect Shell AST vs STAGES regex false positive");
  }
  return code;
}
