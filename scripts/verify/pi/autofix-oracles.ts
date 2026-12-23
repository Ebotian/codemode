// L6 mod.verify_oracles — exact collapsed V_spec deps:
//   mod.ts_erasable, mod.shell_autofix, mod.pi_gate (Ce = 3)
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { applyInPlaceMutation } from "../../../integrations/pi/codemode/src/gate/handlers.ts";
import { buildHookCommandConfig } from "../../../src/cli/hooks/common.ts";
import { autofixCodemodeScript, autofixShellCommand } from "../../../src/core/autofix/autofix.ts";
import { buildBoundaryContext } from "../../../src/core/boundary.ts";
import { createSetToolAvailability } from "../../../src/core/config/tool-probe.ts";
import { DEFAULT_CONFIG } from "../../../src/core/config.ts";
import { eraseCodemodeTypes } from "../../../src/frontends/ts/erasable.ts";
import { runTopologyDriftCheck, type TopologyDriftReport } from "./oracles-drift.ts";
import {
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

export type { SandboxTreeEntry, TopologyDriftReport };

const QJS_ENTRY = path.join(os.homedir(), ".pi/agent/npm/node_modules/quickjs-wasi/dist/index.js");
const QJS_WASM = path.join(os.homedir(), ".pi/agent/npm/node_modules/quickjs-wasi/quickjs.wasm");
const SCRATCH_BASE = path.join(os.homedir(), ".cache", "agy-tmp");
const HOOK_CFG = buildHookCommandConfig(DEFAULT_CONFIG);
const TOOLS = createSetToolAvailability(["rg", "sd", "fd", "ast-grep"]);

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

export async function verifyQuickJsErasableOracle(): Promise<{
  readonly ok: boolean;
  readonly fixtures: number;
  readonly p50Ms: number;
  readonly p99Ms: number;
  readonly errors: readonly string[];
}> {
  const errors: string[] = [];
  if (!checkBinaryExists(QJS_WASM)) {
    return { ok: false, fixtures: 0, p50Ms: 0, p99Ms: 0, errors: ["missing quickjs.wasm"] };
  }
  const mod = (await import(QJS_ENTRY)) as {
    QuickJS: {
      create: (opts: { wasm: Uint8Array }) => Promise<{
        evalCode: (c: string) => { dispose: () => void };
        resolvePromise: (h: unknown) => Promise<{
          value?: { dispose: () => void };
          error?: { dispose: () => void };
        }>;
        dump: (h: unknown) => unknown;
        dispose: () => void;
      }>;
    };
  };
  const vm = await mod.QuickJS.create({ wasm: readFileSync(QJS_WASM) });
  const fixtures: readonly { code: string; expected: unknown }[] = [
    { code: 'class C { x: number; }\nreturn Object.hasOwn(new C(), "x");', expected: true },
    {
      code: "type Fn = () => number; const obj = { v: 42, get() { return this.v; } }; return (obj.get as Fn)();",
      expected: 42,
    },
    {
      code: "const obj: { x?: number } = { x: 1 }; return delete (obj.x as unknown) && !('x' in obj);",
      expected: true,
    },
    { code: "return typeof (undeclaredQjsXYZ as unknown);", expected: "undefined" },
    {
      code: "'use strict'; const x: number = 1\nconst y: number[] = [x]\nreturn y[0];",
      expected: 1,
    },
  ];
  try {
    for (const fx of fixtures) {
      const erased = eraseCodemodeTypes(fx.code);
      if (!erased.ok) {
        errors.push(`erase failed: ${fx.code}`);
        continue;
      }
      const evalProg = async (prog: string): Promise<unknown> => {
        const h = vm.evalCode(`${prog}()`);
        const r = await vm.resolvePromise(h);
        h.dispose();
        if (r.error !== undefined) {
          const e = vm.dump(r.error);
          r.error.dispose();
          throw new Error(String(e));
        }
        const v = vm.dump(r.value);
        r.value?.dispose();
        return v;
      };
      const gotE = await evalProg(`(async () => {${erased.code}\n})`);
      const refJs = ts
        .transpileModule(`(async () => {${fx.code}\n})`, {
          compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
        })
        .outputText.replace(/;\s*$/, "");
      const gotR = await evalProg(refJs);
      if (gotE !== fx.expected || gotR !== fx.expected) {
        errors.push(`value mismatch: erased=${String(gotE)} ref=${String(gotR)}`);
      }
    }
    const sample = "interface R { a: number }\nconst r: R = { a: 1 };\nreturn r.a;";
    for (let i = 0; i < 100; i++) eraseCodemodeTypes(sample);
    const tsList: number[] = [];
    for (let i = 0; i < 300; i++) {
      const t0 = performance.now();
      eraseCodemodeTypes(sample);
      tsList.push(performance.now() - t0);
    }
    tsList.sort((a, b) => a - b);
    return {
      ok: errors.length === 0,
      fixtures: fixtures.length,
      p50Ms: tsList[Math.floor(tsList.length * 0.5)] ?? 0,
      p99Ms: tsList[Math.floor(tsList.length * 0.99)] ?? 0,
      errors,
    };
  } finally {
    vm.dispose();
  }
}

export function verifyShellSyntaxOracles(commands: readonly string[]): {
  readonly ok: boolean;
  readonly checked: number;
  readonly errors: readonly string[];
} {
  const errors: string[] = [];
  if (!checkBinaryExists("/bin/bash") || !checkBinaryExists("/usr/bin/shfmt")) {
    return { ok: false, checked: 0, errors: ["missing bash or /usr/bin/shfmt"] };
  }
  for (const cmd of commands) {
    const b = Bun.spawnSync(["/bin/bash", "-n", "-c", cmd], { stdout: "pipe", stderr: "pipe" });
    if (b.exitCode !== 0) {
      errors.push(`bash -n failed for ${cmd}: ${b.stderr.toString("utf8").trim()}`);
      continue;
    }
    const s = Bun.spawnSync(["/usr/bin/shfmt", "-ln", "bash"], {
      stdin: new TextEncoder().encode(`${cmd}\n`),
      stdout: "pipe",
      stderr: "pipe",
    });
    if (s.exitCode !== 0) {
      errors.push(`shfmt failed for ${cmd}: ${s.stderr.toString("utf8").trim()}`);
    }
  }
  return { ok: errors.length === 0, checked: commands.length, errors };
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
    symlinkSync(path.join(baseDir, "a.txt"), path.join(baseDir, "link.txt"));
    mkdirSync(path.join(baseDir, "ro"), { recursive: true });
    writeFileSync(path.join(baseDir, "ro/secret.txt"), "foo\n", "utf8");

    const argvCheck = verifyBashRawArgvOracle(
      'sed -i "s/foo/it\'s/g" notes.txt # KEEP-THIS-COMMENT',
      ["sed", "-i", "s/foo/it's/g", "notes.txt"],
    );
    if (!argvCheck.ok) errors.push(`bash argv oracle failed: ${argvCheck.reason}`);

    for (const pair of LIVE_W203_POSITIVE_PAIRS) {
      const fx = autofixShellCommand(pair.cmd, {
        cwd: baseDir,
        hookConfig: HOOK_CFG,
        availableTools: TOOLS,
        env: envC,
      });
      const again = fx.ok
        ? autofixShellCommand(fx.rewritten, {
            cwd: baseDir,
            hookConfig: HOOK_CFG,
            availableTools: TOOLS,
            env: envC,
          })
        : fx;
      const syn = fx.ok ? verifyShellSyntaxOracles([fx.rewritten]) : { ok: false, errors: [] };
      const d1 = cloneSandbox(baseDir, "w203-orig-");
      const d2 = cloneSandbox(baseDir, "w203-cand-");
      try {
        const r1 = runPipeCommand(pair.cmd, d1, envC);
        const r2 = runPipeCommand(fx.rewritten, d2, envC);
        if (
          r1.exitCode !== r2.exitCode ||
          !sameBytes(r1.stdout, r2.stdout) ||
          !sameBytes(r1.stderr, r2.stderr) ||
          !sameTree(snapshotSandboxTreeImpl(d1), snapshotSandboxTreeImpl(d2))
        ) {
          pipeByteDiffs++;
          errors.push(`W203 pipe diff on: ${pair.cmd}`);
        }
      } finally {
        rmSync(d1, { recursive: true, force: true });
        rmSync(d2, { recursive: true, force: true });
      }
      const stage: Record<string, unknown> = { command: pair.cmd };
      if (fx.ok && fx.changed) {
        applyInPlaceMutation(stage, "command", {
          key: "command",
          value: fx.rewritten,
          fixes: fx.fixes,
        });
      }
      positiveCandidates.push({
        name: pair.cmd,
        toolName: "bash",
        rawInput: pair.cmd,
        precommittedExpected: pair.expected,
        actualCandidate: fx.rewritten,
        appliedFixes: fx.fixes,
        offBeforeDenied: true,
        offBeforeCodes: ["W203"],
        onAllowed: fx.ok,
        offAfterAllowed: fx.ok && again.ok && !again.changed,
        secondPassOutput: again.rewritten,
        syntaxOracleOk: syn.ok,
      });
      liveW203Pairs++;
    }

    for (const fl of GREP_COMBO_FLAGS) {
      for (const target of ["a.txt", "a.txt b.txt"]) {
        const cmd = `grep ${fl} foo ${target}`;
        const fx = autofixShellCommand(cmd, {
          cwd: baseDir,
          hookConfig: HOOK_CFG,
          availableTools: TOOLS,
          env: envC,
        });
        if (!fx.ok) {
          errors.push(`grep combo failed autofix: ${cmd} (${fx.reason})`);
          continue;
        }
        const pr1 = runPipeCommand(cmd, baseDir, envC);
        const pr2 = runPipeCommand(fx.rewritten, baseDir, envC);
        if (
          pr1.exitCode !== pr2.exitCode ||
          !sameBytes(pr1.stdout, pr2.stdout) ||
          !sameBytes(pr1.stderr, pr2.stderr)
        ) {
          pipeByteDiffs++;
          errors.push(`pipe diff on combo: ${cmd}`);
        }
        const tr1 = await runPtyCommand(cmd, baseDir, envC);
        const tr2 = await runPtyCommand(fx.rewritten, baseDir, envC);
        if (
          tr1.exitCode !== tr2.exitCode ||
          !sameBytes(tr1.stdout, tr2.stdout) ||
          !sameBytes(tr1.stderr, tr2.stderr)
        ) {
          ptyByteDiffs++;
          errors.push(`PTY diff on combo: ${cmd}`);
        }
        ptyGrepCombos++;
      }
    }

    for (const ep of LIVE_E106_CASES) {
      const fx = autofixShellCommand(ep.cmd, {
        cwd: baseDir,
        hookConfig: HOOK_CFG,
        availableTools: TOOLS,
        env: envC,
      });
      if (!fx.ok) {
        errors.push(`E106 pair failed autofix: ${ep.cmd}`);
        continue;
      }
      const p1 = runPipeCommand(ep.cmd, baseDir, envC);
      const p2 = runPipeCommand(fx.rewritten, baseDir, envC);
      if (
        p2.exitCode !== ep.wantExit ||
        !sameBytes(p1.stdout, p2.stdout) ||
        !sameBytes(p1.stderr, p2.stderr)
      ) {
        errors.push(`E106 pipe law failed on ${ep.cmd}: got ${p2.exitCode}, want ${ep.wantExit}`);
      }
      const t2 = await runPtyCommand(fx.rewritten, baseDir, envC);
      if (t2.exitCode !== ep.wantExit) {
        ptyByteDiffs++;
        errors.push(`E106 PTY law failed on ${ep.cmd}: got ${t2.exitCode}, want ${ep.wantExit}`);
      }
      e106Pairs++;
    }

    const roRes = buildBoundaryContext(baseDir, ["ro/**"], "off");
    const roBoundary = roRes.ok ? roRes.boundary : undefined;
    for (const neg of LIVE_NEGATIVE_FIXTURES) {
      const r = autofixShellCommand(neg.cmd, {
        cwd: baseDir,
        ...(roBoundary !== undefined ? { boundary: roBoundary } : {}),
        hookConfig: HOOK_CFG,
        availableTools: TOOLS,
        env: neg.env ?? envC,
      });
      if (r.ok) errors.push(`negative fixture unexpectedly succeeded: ${neg.cmd}`);
      negativeFixtures++;
    }
    const cmToctou = autofixCodemodeScript(
      'await tools.write({ path: "a.txt", content: "bar\\0foo\\n" });\nawait tools.bash({ command: "grep -F -q -x foo a.txt" });',
      { cwd: baseDir, hookConfig: HOOK_CFG, availableTools: TOOLS, env: envC },
    );
    if (
      !cmToctou.ok ||
      !cmToctou.deferredW203 ||
      !cmToctou.rewritten.includes("grep -F -q -x foo a.txt")
    ) {
      errors.push("codemode intra-script TOCTOU failed to defer W203");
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
