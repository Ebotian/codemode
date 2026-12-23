// L6 mod.verify_oracles — exact collapsed V_spec deps:
//   mod.ts_erasable, mod.hook_pi_eval, mod.pi_gate (Ce = 3)
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { applyInPlaceMutation } from "../../../integrations/pi/codemode/src/gate/handlers.ts";
import {
  evaluateParsedPiPayload,
  type PiHookDecision,
} from "../../../src/cli/hooks/pi/evaluate.ts";
import { buildBoundaryContext } from "../../../src/core/boundary.ts";
import { resolveTmpBase, resolveToolBinary } from "./env.ts";
import { runTopologyDriftCheck, type TopologyDriftReport } from "./oracles-drift.ts";
import {
  buildExpectedGrepCombo,
  GREP_COMBO_FLAGS,
  LIVE_E106_CASES,
  LIVE_NEGATIVE_FIXTURES,
  LIVE_W203_POSITIVE_PAIRS,
} from "./oracles-fixtures.ts";
import {
  checkBinaryExists,
  cloneSandbox,
  runHostCapabilityPreflight,
  runPipeCommand,
  runPtyCommand,
  type SandboxTreeEntry,
  sameBytes,
  sameTree,
  snapshotSandboxTreeImpl,
  verifyBashRawArgvOracleImpl,
} from "./oracles-pty.ts";
import { verifyQuickJsCompileOnlyImpl, verifyQuickJsErasableOracleImpl } from "./oracles-qjs.ts";

export type { SandboxTreeEntry, TopologyDriftReport };

const SCRATCH_BASE = resolveTmpBase();
const SHFMT_BIN = resolveToolBinary("shfmt", "CM_SHFMT_BIN", "/usr/bin/shfmt");
const BASH_BIN = resolveToolBinary("bash", "CM_BASH_BIN", "/bin/bash");
const POLICY_OFF = { autofix: "off" as const, availableTools: ["rg", "sd", "fd", "ast-grep"] };
const POLICY_ON = { autofix: "on" as const, availableTools: ["rg", "sd", "fd", "ast-grep"] };

export interface LivePositiveCandidateTuple {
  readonly name: string;
  readonly toolName: "bash" | "codemode";
  readonly rawInput: string;
  readonly precommittedExpected: string;
  readonly actualCandidate: string;
  readonly appliedFixes: readonly {
    readonly code: "E106" | "W203" | "TS_ERASE";
    readonly startOffset: number;
    readonly endOffset: number;
    readonly before: string;
    readonly after: string;
  }[];
  readonly offBeforeDenied: boolean;
  readonly offBeforeCodes: readonly string[];
  readonly onAllowed: boolean;
  readonly offAfterAllowed: boolean;
  readonly secondPassAllowed: boolean;
  readonly secondPassOutput: string;
  readonly syntaxOracleOk: boolean;
}

export interface OracleSuiteResult {
  readonly ok: boolean;
  readonly quickJsOk: boolean;
  readonly syntaxOk: boolean;
  readonly liveW203Pairs: number;
  readonly ptyGrepCombos: number;
  readonly e106Pairs: number;
  readonly negativeFixtures: number;
  readonly pipeByteDiffs: number;
  readonly ptyByteDiffs: number;
  readonly positiveCandidates: readonly LivePositiveCandidateTuple[];
  readonly drift: TopologyDriftReport;
  readonly errors: readonly string[];
}

export function snapshotSandboxTree(rootDir: string): SandboxTreeEntry[] {
  return snapshotSandboxTreeImpl(rootDir);
}

export function verifyBashRawArgvOracle(
  rawFixtureCmd: string,
  expectedArgv: readonly string[],
): { readonly ok: boolean; readonly actual: readonly string[]; readonly reason?: string } {
  return verifyBashRawArgvOracleImpl(rawFixtureCmd, expectedArgv);
}

function extractCodes(decision: PiHookDecision): string[] {
  if (decision.decision !== "deny") return [];
  const out: string[] = [];
  for (const line of decision.reason.split("\n")) {
    if (line.trim().length === 0) continue;
    try {
      const obj = JSON.parse(line) as { code?: unknown };
      if (typeof obj.code === "string" && !out.includes(obj.code)) out.push(obj.code);
    } catch (err) {
      void err;
    }
  }
  return out;
}

function evalHookCmd(
  cwd: string,
  cmd: string,
  policy: typeof POLICY_OFF | typeof POLICY_ON,
): PiHookDecision {
  return evaluateParsedPiPayload({ cwd, toolName: "bash", input: { command: cmd }, policy });
}

export async function verifyQuickJsCompileOnly(scripts: readonly string[]): Promise<{
  readonly ok: boolean;
  readonly results: readonly boolean[];
  readonly errors: readonly string[];
}> {
  return verifyQuickJsCompileOnlyImpl(scripts);
}

export async function verifyQuickJsErasableOracle(): Promise<{
  readonly ok: boolean;
  readonly fixtures: number;
  readonly p50Ms: number;
  readonly p99Ms: number;
  readonly errors: readonly string[];
}> {
  return verifyQuickJsErasableOracleImpl();
}

export function verifyShellSyntaxOracles(commands: readonly string[]): {
  readonly ok: boolean;
  readonly checked: number;
  readonly results: readonly boolean[];
  readonly errors: readonly string[];
} {
  const errors: string[] = [];
  const results: boolean[] = [];
  if (!checkBinaryExists(BASH_BIN) || !checkBinaryExists(SHFMT_BIN)) {
    return {
      ok: false,
      checked: 0,
      results: commands.map(() => false),
      errors: [`missing ${BASH_BIN} or ${SHFMT_BIN}`],
    };
  }
  for (const cmd of commands) {
    const b = Bun.spawnSync([BASH_BIN, "-n", "-c", cmd], { stdout: "pipe", stderr: "pipe" });
    if (b.exitCode !== 0) {
      results.push(false);
      errors.push(`bash -n failed for ${cmd}: ${b.stderr.toString("utf8").trim()}`);
      continue;
    }
    const s = Bun.spawnSync([SHFMT_BIN, "-ln", "bash"], {
      stdin: new TextEncoder().encode(`${cmd}\n`),
      stdout: "pipe",
      stderr: "pipe",
    });
    const sOk = s.exitCode === 0;
    results.push(sOk);
    if (!sOk) errors.push(`shfmt failed for ${cmd}: ${s.stderr.toString("utf8").trim()}`);
  }
  return { ok: errors.length === 0, checked: commands.length, results, errors };
}

function recordHookPositive(
  baseDir: string,
  cmd: string,
  expected: string,
  envC: Record<string, string>,
): { readonly tuple: LivePositiveCandidateTuple; readonly ok: boolean; readonly err?: string } {
  const prevEnv = process.env.LC_ALL;
  process.env.LC_ALL = envC.LC_ALL ?? "C.UTF-8";
  try {
    const offBefore = evalHookCmd(baseDir, cmd, POLICY_OFF);
    const onRes = evalHookCmd(baseDir, cmd, POLICY_ON);
    const cand =
      onRes.decision === "allow" && onRes.rewrite !== undefined ? onRes.rewrite.value : cmd;
    const offAfter = evalHookCmd(baseDir, cand, POLICY_OFF);
    const secondPass = evalHookCmd(baseDir, cand, POLICY_ON);
    const fixes =
      onRes.decision === "allow" && onRes.rewrite !== undefined ? onRes.rewrite.fixes : [];
    let mutErr: string | undefined;
    if (onRes.decision === "allow" && onRes.rewrite !== undefined) {
      const m = applyInPlaceMutation({ command: cmd }, "command", onRes.rewrite, "bash");
      if (!m.ok) mutErr = `mutation check failed on ${cmd}: ${m.reason}`;
    }
    const syn =
      mutErr === undefined && onRes.decision === "allow"
        ? verifyShellSyntaxOracles([cand])
        : { ok: false };
    const secondOut =
      secondPass.decision === "allow" && secondPass.rewrite !== undefined
        ? secondPass.rewrite.value
        : cand;
    const tuple: LivePositiveCandidateTuple = {
      name: cmd,
      toolName: "bash",
      rawInput: cmd,
      precommittedExpected: expected,
      actualCandidate: cand,
      appliedFixes: fixes,
      offBeforeDenied: offBefore.decision === "deny",
      offBeforeCodes: extractCodes(offBefore),
      onAllowed:
        mutErr === undefined &&
        onRes.decision === "allow" &&
        onRes.rewrite !== undefined &&
        cand !== cmd,
      offAfterAllowed: mutErr === undefined && offAfter.decision === "allow",
      secondPassAllowed:
        mutErr === undefined && secondPass.decision === "allow" && secondPass.rewrite === undefined,
      secondPassOutput: secondOut,
      syntaxOracleOk: syn.ok,
    };
    const ok =
      tuple.onAllowed && tuple.offBeforeDenied && tuple.offAfterAllowed && tuple.secondPassAllowed;
    return { tuple, ok, ...(mutErr !== undefined ? { err: mutErr } : {}) };
  } finally {
    if (prevEnv === undefined) delete process.env.LC_ALL;
    else process.env.LC_ALL = prevEnv;
  }
}

export async function verifyDifferentialSandboxPairs(): Promise<{
  readonly ok: boolean;
  readonly liveW203Pairs: number;
  readonly ptyGrepCombos: number;
  readonly e106Pairs: number;
  readonly negativeFixtures: number;
  readonly pipeByteDiffs: number;
  readonly ptyByteDiffs: number;
  readonly positiveCandidates: readonly LivePositiveCandidateTuple[];
  readonly errors: readonly string[];
}> {
  const errors: string[] = [];
  const cap = await runHostCapabilityPreflight();
  if (!cap.ok) {
    return {
      ok: false,
      liveW203Pairs: 0,
      ptyGrepCombos: 0,
      e106Pairs: 0,
      negativeFixtures: 0,
      pipeByteDiffs: 0,
      ptyByteDiffs: 0,
      positiveCandidates: [],
      errors: [cap.reason ?? "ENV_CAPABILITY_BLOCKED"],
    };
  }

  const baseDir = mkdtempSync(path.join(SCRATCH_BASE, "oracle-base-"));
  const positiveCandidates: LivePositiveCandidateTuple[] = [];
  const envC = { LC_ALL: "C.UTF-8" };
  let liveW203Pairs = 0;
  let ptyGrepCombos = 0;
  let e106Pairs = 0;
  let negativeFixtures = 0;
  let pipeByteDiffs = 0;
  let ptyByteDiffs = 0;

  try {
    writeFileSync(path.join(baseDir, "a.txt"), "foo\nfoo1\nbar\nFOO\n", "utf8");
    writeFileSync(path.join(baseDir, "b.txt"), "foo2\nbaz\nfoo\n", "utf8");
    writeFileSync(path.join(baseDir, "notes.txt"), "foo hello\nfoo world\n", "utf8");
    writeFileSync(path.join(baseDir, "bin.txt"), "bar\0foo\n", "utf8");
    mkdirSync(path.join(baseDir, "sub/deep"), { recursive: true });
    writeFileSync(path.join(baseDir, "sub/a.txt"), "bar\0foo\n", "utf8");
    symlinkSync(path.join(baseDir, "sub/deep"), path.join(baseDir, "jump"));
    symlinkSync(path.join(baseDir, "a.txt"), path.join(baseDir, "link.txt"));
    mkdirSync(path.join(baseDir, "ro"), { recursive: true });
    writeFileSync(path.join(baseDir, "ro/secret.txt"), "foo\n", "utf8");

    const argvCheck = verifyBashRawArgvOracle(
      'sed -i "s/foo/it\'s/g" notes.txt # KEEP-THIS-COMMENT',
      ["sed", "-i", "s/foo/it's/g", "notes.txt"],
    );
    if (!argvCheck.ok) errors.push(`bash argv oracle failed: ${argvCheck.reason}`);

    const normalizeRoot = (bytes: Uint8Array, dir: string): Uint8Array => {
      const text = Buffer.from(bytes).toString("utf8");
      return text.includes(dir) ? Buffer.from(text.split(dir).join("<SANDBOX>"), "utf8") : bytes;
    };

    const checkPair = async (cmd: string, expected: string, wantExit?: number): Promise<void> => {
      const rec = recordHookPositive(baseDir, cmd, expected, envC);
      positiveCandidates.push(rec.tuple);
      if (!rec.ok) errors.push(rec.err ?? `positive hook check failed: ${cmd}`);
      const d1 = cloneSandbox(baseDir, "or-orig-");
      const d2 = cloneSandbox(baseDir, "or-cand-");
      const td1 = cloneSandbox(baseDir, "pty-orig-");
      const td2 = cloneSandbox(baseDir, "pty-cand-");
      try {
        const pr1 = runPipeCommand(cmd, d1, envC);
        const pr2 = runPipeCommand(rec.tuple.actualCandidate, d2, envC);
        const pe1 = wantExit !== undefined ? normalizeRoot(pr1.stderr, d1) : pr1.stderr;
        const pe2 = wantExit !== undefined ? normalizeRoot(pr2.stderr, d2) : pr2.stderr;
        if (
          !(wantExit !== undefined ? pr2.exitCode === wantExit : pr1.exitCode === pr2.exitCode) ||
          !sameBytes(pr1.stdout, pr2.stdout) ||
          !sameBytes(pe1, pe2) ||
          !sameTree(snapshotSandboxTreeImpl(d1), snapshotSandboxTreeImpl(d2))
        ) {
          pipeByteDiffs++;
          errors.push(`pipe diff on: ${cmd}`);
        }
        const tr1 = await runPtyCommand(cmd, td1, envC);
        const tr2 = await runPtyCommand(rec.tuple.actualCandidate, td2, envC);
        const te1 = wantExit !== undefined ? normalizeRoot(tr1.stderr, td1) : tr1.stderr;
        const te2 = wantExit !== undefined ? normalizeRoot(tr2.stderr, td2) : tr2.stderr;
        if (
          !(wantExit !== undefined ? tr2.exitCode === wantExit : tr1.exitCode === tr2.exitCode) ||
          !sameBytes(tr1.stdout, tr2.stdout) ||
          !sameBytes(te1, te2) ||
          !sameTree(snapshotSandboxTreeImpl(td1), snapshotSandboxTreeImpl(td2))
        ) {
          ptyByteDiffs++;
          errors.push(`PTY diff on: ${cmd}`);
        }
      } finally {
        for (const d of [d1, d2, td1, td2]) rmSync(d, { recursive: true, force: true });
      }
    };

    for (const pair of LIVE_W203_POSITIVE_PAIRS) {
      await checkPair(pair.cmd, pair.expected);
      liveW203Pairs++;
    }
    for (const fl of GREP_COMBO_FLAGS) {
      for (const target of ["a.txt", "a.txt b.txt"]) {
        const cmd = `grep ${fl} foo ${target}`;
        await checkPair(cmd, buildExpectedGrepCombo(fl, target));
        ptyGrepCombos++;
      }
    }
    for (const ep of LIVE_E106_CASES) {
      await checkPair(ep.cmd, `set -o pipefail; ${ep.cmd}`, ep.wantExit);
      e106Pairs++;
    }

    const roRes = buildBoundaryContext(baseDir, ["ro/**"], "off");
    const roGlobs = roRes.ok ? ["ro/**"] : [];
    const beforeTree = snapshotSandboxTreeImpl(baseDir);
    for (const neg of LIVE_NEGATIVE_FIXTURES) {
      const prevEnv: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(neg.env ?? envC)) {
        prevEnv[k] = process.env[k];
        process.env[k] = v;
      }
      try {
        const r = evaluateParsedPiPayload({
          cwd: baseDir,
          toolName: "bash",
          input: { command: neg.cmd },
          policy: { ...POLICY_ON, readonlyGlobs: roGlobs },
        });
        if (r.decision !== "deny") {
          errors.push(`negative fixture unexpectedly allowed: ${neg.cmd}`);
        } else if (neg.expectCode !== undefined && !extractCodes(r).includes(neg.expectCode)) {
          errors.push(`negative fixture wrong code on ${neg.cmd}: expected ${neg.expectCode}`);
        }
      } finally {
        for (const [k, v] of Object.entries(prevEnv)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }
      negativeFixtures++;
    }
    if (!sameTree(beforeTree, snapshotSandboxTreeImpl(baseDir))) {
      errors.push("negative fixtures mutated sandbox filesystem");
    }

    // Layer-1 codemode TOCTOU deferral check via real hook
    const cmToctou = evaluateParsedPiPayload({
      cwd: baseDir,
      toolName: "codemode",
      input: {
        code: 'await tools.write({ path: "a.txt", content: "bar\\0foo\\n" });\nawait tools.bash({ command: "grep -F -q -x foo a.txt" });',
      },
      policy: POLICY_ON,
    });
    if (cmToctou.decision !== "allow" || cmToctou.rewrite !== undefined) {
      errors.push("codemode intra-script TOCTOU failed to defer W203 via real hook");
    }
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }

  return {
    ok: errors.length === 0 && pipeByteDiffs === 0 && ptyByteDiffs === 0,
    liveW203Pairs,
    ptyGrepCombos,
    e106Pairs,
    negativeFixtures,
    pipeByteDiffs,
    ptyByteDiffs,
    positiveCandidates,
    errors,
  };
}

export function verifyTopologyAndCohesionDrift(
  rootDir = path.resolve(import.meta.dir, "../../.."),
): TopologyDriftReport {
  return runTopologyDriftCheck(rootDir);
}

export async function runAllOraclesAndDiffs(): Promise<OracleSuiteResult> {
  const qjs = await verifyQuickJsErasableOracle();
  const syn = verifyShellSyntaxOracles([
    "set -o pipefail; g++ a.cpp | head -5",
    "sd -F -- foo bar notes.txt",
    "rg --no-config --encoding=none --color=never --no-heading -N -I -F -- foo a.txt",
  ]);
  const diffs = await verifyDifferentialSandboxPairs();
  const drift = verifyTopologyAndCohesionDrift();
  const errors = [...qjs.errors, ...syn.errors, ...diffs.errors, ...drift.errors];
  return {
    ok: errors.length === 0 && qjs.ok && syn.ok && diffs.ok && drift.ok,
    quickJsOk: qjs.ok,
    syntaxOk: syn.ok,
    liveW203Pairs: diffs.liveW203Pairs,
    ptyGrepCombos: diffs.ptyGrepCombos,
    e106Pairs: diffs.e106Pairs,
    negativeFixtures: diffs.negativeFixtures,
    pipeByteDiffs: diffs.pipeByteDiffs,
    ptyByteDiffs: diffs.ptyByteDiffs,
    positiveCandidates: diffs.positiveCandidates,
    drift,
    errors,
  };
}
