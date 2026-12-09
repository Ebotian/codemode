import type { BoundaryContext } from "../core/boundary.ts";
import type { DiagnosticCode } from "../core/codes.ts";
import { type CmConfig, DEFAULT_CONFIG } from "../core/config.ts";
import { renderDiagnosticsAscii, type Verdict } from "../core/diagnostic.ts";
import {
  evaluateCodemode,
  evaluateCommand,
  evaluateFile,
  evaluatePathWrite,
} from "../core/engine.ts";
import { APP_VERSION } from "../version.ts";
import { CM_PRIME_CARD, parseCliArgs } from "./args.ts";
import { evaluateAgyHookInput } from "./hook-agy.ts";
import { EXTRA_SELFTEST_CASES } from "./selftest-extra.ts";

interface SelftestCase {
  readonly name: string;
  readonly run: () => void;
}

function isPureAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x09 || code === 0x0a) continue;
    if (code >= 0x20 && code <= 0x7e) continue;
    return false;
  }
  return true;
}

const TEST_BOUNDARY: BoundaryContext = {
  rootDir: "/workspace",
  configGlobs: ["tests/**", "contracts/*.json"],
  tddMathcheckRoot: "/workspace",
  tddMathcheckReadonlyFiles: new Set(["config/matrix.json", "src/hello/hello.test.sh"]),
  tddMathcheckDirPrefixes: [".build/evidence"],
  tddMathcheckContractGlobs: ["test/**/*.test.ts"],
};

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    throw new Error(msg);
  }
}

function assertAsciiVerdict(v: Verdict, label: string): void {
  const rendered = renderDiagnosticsAscii(v.diagnostics);
  assert(isPureAscii(rendered), `${label}: non-ASCII diagnostic output detected`);
}

function assertHasCode(v: Verdict, code: DiagnosticCode, expectedOk: boolean, label: string): void {
  assertAsciiVerdict(v, label);
  assert(v.ok === expectedOk, `${label}: expected ok=${expectedOk}, got ok=${v.ok}`);
  assert(
    v.diagnostics.some((d) => d.code === code),
    `${label}: expected code ${code}, got [${v.diagnostics.map((d) => d.code).join(",")}]`,
  );
}

function assertNoCode(v: Verdict, code: DiagnosticCode, label: string): void {
  assertAsciiVerdict(v, label);
  assert(!v.diagnostics.some((d) => d.code === code), `${label}: unexpected code ${code}`);
}

const UV_CONFIG: CmConfig = {
  ...DEFAULT_CONFIG,
  toolchain: { python: "uv", js: "off" },
};

const BUN_CONFIG: CmConfig = {
  ...DEFAULT_CONFIG,
  toolchain: { python: "off", js: "bun" },
};

const STRICT_CODEMODE_CONFIG: CmConfig = {
  ...DEFAULT_CONFIG,
  codemode: { forbidShell: true },
};

const SELFTEST_CASES: readonly SelftestCase[] = [
  {
    name: "E001 suppression requires reason",
    run: () => {
      const bad = evaluateFile(
        { filePath: "a.ts", cwd: "/workspace", content: "// cm-next[E401]\ntry { f(); } catch {}" },
        DEFAULT_CONFIG,
      );
      assertHasCode(bad, "E001", false, "E001-bad");
      const good = evaluateFile(
        {
          filePath: "a.ts",
          cwd: "/workspace",
          content: "// cm-next[E401]: intentional close\ntry { f(); } catch {}",
        },
        DEFAULT_CONFIG,
      );
      assert(good.ok, "E001-good should pass");
    },
  },
  {
    name: "E002 hard error cannot be suppressed",
    run: () => {
      const v = evaluateFile(
        { filePath: "a.ts", cwd: "/workspace", content: "// cm-next[E301]: allow\nconst x = 1;" },
        DEFAULT_CONFIG,
      );
      assertHasCode(v, "E002", false, "E002");
    },
  },
  {
    name: "E003 unmatched cm-push/cm-pop detected",
    run: () => {
      const v = evaluateFile(
        { filePath: "a.ts", cwd: "/workspace", content: "// cm-push\nconst x = 1;" },
        DEFAULT_CONFIG,
      );
      assertHasCode(v, "E003", false, "E003");
    },
  },
  {
    name: "E004 total parser fails closed on unclosed quote",
    run: () => {
      const v = evaluateCommand(
        { command: 'echo "unclosed', cwd: "/workspace", boundary: TEST_BOUNDARY },
        DEFAULT_CONFIG,
      );
      assertHasCode(v, "E004", false, "E004");
    },
  },
  {
    name: "W001 unused suppression warns",
    run: () => {
      const v = evaluateFile(
        {
          filePath: "a.ts",
          cwd: "/workspace",
          content: "// cm-next[E401]: stale\nconst x = 1;",
        },
        DEFAULT_CONFIG,
      );
      assertHasCode(v, "W001", true, "W001");
    },
  },
  {
    name: "E101 sleep and nested sh -c / python / Bun.sleep caught",
    run: () => {
      const c1 = evaluateCommand(
        { command: "bash -c 'sleep 10'", cwd: "/workspace", boundary: TEST_BOUNDARY },
        DEFAULT_CONFIG,
      );
      assertHasCode(c1, "E101", false, "E101-bash-c");
      const c2 = evaluateCommand(
        {
          command: "python3 - <<'EOF'\nimport time\ntime.sleep(2)\nEOF",
          cwd: "/workspace",
          boundary: TEST_BOUNDARY,
        },
        DEFAULT_CONFIG,
      );
      assertHasCode(c2, "E101", false, "E101-py-heredoc");
      const c3 = evaluateCodemode(
        { code: "await Bun.sleep(120);", cwd: "/workspace", boundary: TEST_BOUNDARY },
        DEFAULT_CONFIG,
      );
      assertHasCode(c3, "E101", false, "E101-bun-sleep");
    },
  },
  {
    name: "E102 git --no-verify and --force caught vs --force-with-lease allowed",
    run: () => {
      const bad = evaluateCommand(
        { command: "git commit --no-verify -m x", cwd: "/workspace", boundary: TEST_BOUNDARY },
        DEFAULT_CONFIG,
      );
      assertHasCode(bad, "E102", false, "E102-bad");
      const ok = evaluateCommand(
        {
          command: "git push --force-with-lease origin main",
          cwd: "/workspace",
          boundary: TEST_BOUNDARY,
        },
        DEFAULT_CONFIG,
      );
      assert(ok.ok, "E102-lease-ok");
    },
  },
  {
    name: "E103 destructive rm -rf and git reset --hard caught",
    run: () => {
      const bad = evaluateCommand(
        { command: "rm -rf .", cwd: "/workspace", boundary: TEST_BOUNDARY },
        DEFAULT_CONFIG,
      );
      assertHasCode(bad, "E103", false, "E103");
    },
  },
  {
    name: "E104 dynamic shell and E105 forbidShell in codemode",
    run: () => {
      const dyn = evaluateCodemode(
        { code: "await bash(`sleep ${n}`);", cwd: "/workspace", boundary: TEST_BOUNDARY },
        DEFAULT_CONFIG,
      );
      assertHasCode(dyn, "E104", false, "E104");
      const strict = evaluateCodemode(
        { code: "await bash('ls -la');", cwd: "/workspace", boundary: TEST_BOUNDARY },
        STRICT_CODEMODE_CONFIG,
      );
      assertHasCode(strict, "E105", false, "E105");
      const bridged = evaluateCodemode(
        { code: "await bash('sleep 120');", cwd: "/workspace", boundary: TEST_BOUNDARY },
        DEFAULT_CONFIG,
      );
      assertHasCode(bridged, "E101", false, "E101-bridged");
    },
  },
  {
    name: "E106 pipefail failure masking distinguishes g++ | head vs ls | head",
    run: () => {
      const bad = evaluateCommand(
        {
          command: "g++ -O3 main.cpp -o main 2>&1 | head -20 && echo BUILD_OK",
          cwd: "/workspace",
          boundary: TEST_BOUNDARY,
        },
        DEFAULT_CONFIG,
      );
      assertHasCode(bad, "E106", false, "E106-bad");
      const okSet = evaluateCommand(
        {
          command: "set -o pipefail; g++ -O3 main.cpp -o main 2>&1 | head -20",
          cwd: "/workspace",
          boundary: TEST_BOUNDARY,
        },
        DEFAULT_CONFIG,
      );
      assertNoCode(okSet, "E106", "E106-pipefail-on");
      const okLs = evaluateCommand(
        { command: "ls -la | head -20", cwd: "/workspace", boundary: TEST_BOUNDARY },
        DEFAULT_CONFIG,
      );
      assertNoCode(okLs, "E106", "E106-ls-head");
    },
  },
  {
    name: "E201/E202 toolchain rewrite and W203 legacy CLI warning",
    run: () => {
      const pip = evaluateCommand(
        { command: "pip install httpx pydantic", cwd: "/workspace", boundary: TEST_BOUNDARY },
        UV_CONFIG,
      );
      assertHasCode(pip, "E201", false, "E201");
      assert(pip.diagnostics[0]?.fix === "uv add httpx pydantic", "E201 rewrite mismatch");

      const npm = evaluateCommand(
        { command: "npm install -D zod", cwd: "/workspace", boundary: TEST_BOUNDARY },
        BUN_CONFIG,
      );
      assertHasCode(npm, "E202", false, "E202");
      assert(npm.diagnostics[0]?.fix === "bun add -d zod", "E202 rewrite mismatch");

      const grep = evaluateCommand(
        { command: "grep -rn foo src/", cwd: "/workspace", boundary: TEST_BOUNDARY },
        DEFAULT_CONFIG,
      );
      assertHasCode(grep, "W203", true, "W203");
    },
  },
  {
    name: "E301/E302/E303 boundary protection with cd tracking and heredocs",
    run: () => {
      const cfgEdit = evaluateCommand(
        { command: "echo '{}' > cm.config.json", cwd: "/workspace", boundary: TEST_BOUNDARY },
        DEFAULT_CONFIG,
      );
      assertHasCode(cfgEdit, "E301", false, "E301");

      const cdTamper = evaluateCommand(
        {
          command: "cd src/hello && cat > hello.test.sh <<'EOF'\nexit 0\nEOF",
          cwd: "/workspace",
          boundary: TEST_BOUNDARY,
        },
        DEFAULT_CONFIG,
      );
      assertHasCode(cdTamper, "E302", false, "E302-cd-heredoc");

      const app = evaluateCommand(
        { command: "tddmathcheck -C . approve local", cwd: "/workspace", boundary: TEST_BOUNDARY },
        DEFAULT_CONFIG,
      );
      assertHasCode(app, "E303", false, "E303");
    },
  },
  {
    name: "E401/E402/E403/W404/W405 TypeScript AST checks",
    run: () => {
      const e401 = evaluateFile(
        { filePath: "a.ts", cwd: "/workspace", content: "try { a(); } catch (e) {}" },
        DEFAULT_CONFIG,
      );
      assertHasCode(e401, "E401", false, "E401");

      const e402 = evaluateFile(
        { filePath: "a.ts", cwd: "/workspace", content: "const x = y as any;" },
        DEFAULT_CONFIG,
      );
      assertHasCode(e402, "E402", false, "E402");

      const e403 = evaluateFile(
        { filePath: "a.ts", cwd: "/workspace", content: "// @ts-ignore\nconst x = 1;" },
        DEFAULT_CONFIG,
      );
      assertHasCode(e403, "E403", false, "E403");

      const w404 = evaluateFile(
        { filePath: "a.ts", cwd: "/workspace", content: "setTimeout(fn, 1500);" },
        DEFAULT_CONFIG,
      );
      assertHasCode(w404, "W404", true, "W404");

      const w405 = evaluateFile(
        { filePath: "a.ts", cwd: "/workspace", content: "const a = 1;\n".repeat(12) },
        { ...DEFAULT_CONFIG, maxFileLines: 10 },
      );
      assertHasCode(w405, "W405", true, "W405");
    },
  },
  {
    name: "CLI --prime and prime emit pure ASCII protocol card",
    run: () => {
      const p1 = parseCliArgs(["--prime"], "/workspace");
      const p2 = parseCliArgs(["prime"], "/workspace");
      if (!p1.ok || p1.action.kind !== "prime" || !p2.ok || p2.action.kind !== "prime") {
        throw new Error("expected --prime and prime to resolve to prime action");
      }
      if (
        !isPureAscii(CM_PRIME_CARD) ||
        !CM_PRIME_CARD.includes("@CM") ||
        !CM_PRIME_CARD.includes("@CMD") ||
        !CM_PRIME_CARD.includes("@RULE") ||
        !CM_PRIME_CARD.includes("@EXIT")
      ) {
        throw new Error("CM_PRIME_CARD missing required pure-ASCII protocol sections");
      }
    },
  },
  {
    name: "POSIX arithmetic $((...)) lexes cleanly and AbortController / E106 queries pass",
    run: () => {
      const arith = evaluateCommand(
        {
          command: "row() { SIDX=$((SIDX+2)); sleep 1.1; }",
          cwd: "/workspace",
          boundary: TEST_BOUNDARY,
        },
        DEFAULT_CONFIG,
      );
      assertNoCode(arith, "E004", "arith-no-E004");
      assertHasCode(arith, "E101", false, "arith-sleep-E101");

      const badArith = evaluateCommand(
        { command: "echo $((1+2", cwd: "/workspace", boundary: TEST_BOUNDARY },
        DEFAULT_CONFIG,
      );
      assertHasCode(badArith, "E004", false, "arith-unterminated-E004");

      const verPipe = evaluateCommand(
        { command: "g++ --version | head -1", cwd: "/workspace", boundary: TEST_BOUNDARY },
        DEFAULT_CONFIG,
      );
      assertNoCode(verPipe, "E106", "E106-version-query");

      const catPipe = evaluateCommand(
        { command: "/usr/bin/cat foo.txt | head -5", cwd: "/workspace", boundary: TEST_BOUNDARY },
        DEFAULT_CONFIG,
      );
      assertNoCode(catPipe, "E106", "E106-abs-cat");

      const bunTestPipe = evaluateCommand(
        { command: "bun test 2>&1 | tail -n 5", cwd: "/workspace", boundary: TEST_BOUNDARY },
        DEFAULT_CONFIG,
      );
      assertHasCode(bunTestPipe, "E106", false, "E106-bun-test");

      const abortOk = evaluateCommand(
        {
          command: "bun -e 'const ac = new AbortController(); setTimeout(() => ac.abort(), 3000);'",
          cwd: "/workspace",
          boundary: TEST_BOUNDARY,
        },
        DEFAULT_CONFIG,
      );
      assert(abortOk.ok, "abort-timeout should pass E101");

      const promiseSleep = evaluateCommand(
        {
          command: "bun -e 'await new Promise((r) => setTimeout(r, 1000))'",
          cwd: "/workspace",
          boundary: TEST_BOUNDARY,
        },
        DEFAULT_CONFIG,
      );
      assertHasCode(promiseSleep, "E101", false, "promise-timeout-E101");
    },
  },
  {
    name: "gate --path and hook agy enforce boundaries and shell rules",
    run: () => {
      const gp = parseCliArgs(["gate", "--path", "test/cli.test.ts"], "/workspace");
      assert(gp.ok && gp.action.kind === "gate-path", "gate --path should parse");
      const conflict = parseCliArgs(["gate", "--path", "a.ts", "--", "ls"], "/workspace");
      assert(!conflict.ok, "gate --path with command should fail");
      const wrongCmd = parseCliArgs(["lint", "--path", "a.ts"], "/workspace");
      assert(!wrongCmd.ok, "lint --path should fail");

      const cfgBlock = evaluatePathWrite(
        { filePath: "cm.config.json", cwd: "/workspace", boundary: TEST_BOUNDARY },
        DEFAULT_CONFIG,
      );
      assertHasCode(cfgBlock, "E301", false, "path-E301");
      const roBlock = evaluatePathWrite(
        { filePath: "test/cli.test.ts", cwd: "/workspace", boundary: TEST_BOUNDARY },
        DEFAULT_CONFIG,
      );
      assertHasCode(roBlock, "E302", false, "path-E302");
      const subjOk = evaluatePathWrite(
        { filePath: "src/app.ts", cwd: "/workspace", boundary: TEST_BOUNDARY },
        DEFAULT_CONFIG,
      );
      assert(subjOk.ok, "subject path should pass");

      const denySleep = evaluateAgyHookInput(
        JSON.stringify({
          cwd: process.cwd(),
          toolCall: { name: "run_command", args: { CommandLine: "sleep 12; tail foo" } },
        }),
      );
      assert(
        denySleep.decision === "deny" &&
          denySleep.reason.includes("E101") &&
          denySleep.reason.includes("AGY hint[E101]") &&
          isPureAscii(denySleep.reason),
        "hook agy should deny sleep with pure-ASCII E101 hint",
      );

      const allowLs = evaluateAgyHookInput(
        JSON.stringify({
          cwd: process.cwd(),
          toolCall: { name: "run_command", args: { CommandLine: "ls -la | head -5" } },
        }),
      );
      assert(allowLs.decision === "allow", "hook agy should allow ls | head");

      const denyEdit = evaluateAgyHookInput(
        JSON.stringify({
          cwd: process.cwd(),
          toolCall: { name: "edit_file", args: { Path: "cm.config.json" } },
        }),
      );
      assert(
        denyEdit.decision === "deny" && denyEdit.reason.includes("E301"),
        "hook agy should deny cm.config.json edit",
      );

      const allowWrite = evaluateAgyHookInput(
        JSON.stringify({
          cwd: process.cwd(),
          toolCall: { name: "write_file", args: { Path: "/nonexistent-scratch/out.ts" } },
        }),
      );
      assert(allowWrite.decision === "allow", "hook agy should allow non-protected write");

      const malformed = evaluateAgyHookInput("{broken");
      assert(malformed.decision === "allow", "hook agy should fail open on malformed JSON");
    },
  },
];

export function runSelftest(): { readonly ok: boolean; readonly output: string } {
  const lines: string[] = [`cm ${APP_VERSION}  selftest`];
  let failed = 0;

  for (const c of [...SELFTEST_CASES, ...EXTRA_SELFTEST_CASES]) {
    try {
      c.run();
      lines.push(`  ok    ${c.name}`);
    } catch (err) {
      failed++;
      const msg = err instanceof Error ? err.message : String(err);
      lines.push(`  FAIL  ${c.name}: ${msg}`);
    }
  }

  lines.push(failed === 0 ? "selftest: ok" : `selftest: FAILED (${failed})`);
  return { ok: failed === 0, output: lines.join("\n") };
}
