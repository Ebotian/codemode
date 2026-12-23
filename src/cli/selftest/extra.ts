import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { evaluateAudit, renderAuditAscii } from "../../core/audit/git-audit.ts";
import type { BoundaryContext } from "../../core/boundary.ts";
import { type CmConfig, DEFAULT_CONFIG, parseConfigObject } from "../../core/config.ts";
import { renderDiagnosticsAscii, type Verdict } from "../../core/diagnostics/diagnostic.ts";
import { evaluateCodemode, evaluateCommand, evaluatePathWrite } from "../../core/engine.ts";
import { evaluateCorpusEntries, renderCorpusReportAscii } from "../../corpus/replay.ts";
import { collectLocalCorpora } from "../../corpus/sources.ts";
import { parseCliArgs } from "../commands/args.ts";
import { evaluateAgyHookInput } from "../hooks/agy.ts";

export interface ExtraSelftestCase {
  readonly name: string;
  readonly run: () => void;
}

const TEST_BOUNDARY: BoundaryContext = {
  rootDir: "/workspace",
  configGlobs: ["tests/**", "contracts/*.json"],
  tddMathcheckRoot: "/workspace",
  tddMathcheckReadonlyFiles: new Set(["config/matrix.json", "src/hello/hello.test.sh"]),
  tddMathcheckDirPrefixes: [".build/evidence"],
  tddMathcheckContractGlobs: ["test/**/*.test.ts"],
};

const STRICT_CODEMODE_CONFIG: CmConfig = {
  ...DEFAULT_CONFIG,
  codemode: { forbidShell: true },
};

function isPureAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x09 || code === 0x0a) continue;
    if (code >= 0x20 && code <= 0x7e) continue;
    return false;
  }
  return true;
}

function resolveTmpBase(): string {
  return process.env.TMPDIR || os.tmpdir();
}

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
}

function assertHasCode(v: Verdict, code: string, label: string): void {
  assert(isPureAscii(renderDiagnosticsAscii(v.diagnostics)), `${label}: non-ASCII`);
  assert(!v.ok, `${label}: expected ok=false`);
  assert(
    v.diagnostics.some((d) => d.code === code),
    `${label}: expected ${code}, got [${v.diagnostics.map((d) => d.code).join(",")}]`,
  );
}

function assertNoCode(v: Verdict, code: string, label: string): void {
  assert(isPureAscii(renderDiagnosticsAscii(v.diagnostics)), `${label}: non-ASCII`);
  assert(!v.diagnostics.some((d) => d.code === code), `${label}: unexpected ${code}`);
}

export const EXTRA_SELFTEST_CASES: readonly ExtraSelftestCase[] = [
  {
    name: "POSIX <> read-write redirect handles /dev/tcp cleanly and blocks protected paths",
    run: () => {
      const tcpOk = evaluateCommand(
        {
          command: "timeout 6 bash -c 'exec 3<>/dev/tcp/127.0.0.1/80 && echo open'",
          cwd: "/workspace",
          boundary: TEST_BOUNDARY,
        },
        DEFAULT_CONFIG,
      );
      assertNoCode(tcpOk, "E004", "rw-redir-tcp-no-E004");
      assert(tcpOk.ok, "rw-redir-tcp should pass");

      const roBlock = evaluateCommand(
        {
          command: "exec 3<>test/cli.test.ts",
          cwd: "/workspace",
          boundary: TEST_BOUNDARY,
        },
        DEFAULT_CONFIG,
      );
      assertHasCode(roBlock, "E302", "rw-redir-ro-E302");
    },
  },
  {
    name: "codemode penetrates tools.bash({ command }) while ignoring RegExp.exec",
    run: () => {
      const sleepHit = evaluateCodemode(
        {
          code: 'await tools.bash({ command: "sleep 5" });',
          cwd: "/workspace",
          boundary: TEST_BOUNDARY,
        },
        DEFAULT_CONFIG,
      );
      assertHasCode(sleepHit, "E101", "tools-bash-obj-E101");

      const pipefailHit = evaluateCodemode(
        {
          code: 'await tools.bash({ command: "bun test | tail -5" });',
          cwd: "/workspace",
          boundary: TEST_BOUNDARY,
        },
        DEFAULT_CONFIG,
      );
      assertHasCode(pipefailHit, "E106", "tools-bash-obj-E106");

      const safeHit = evaluateCodemode(
        {
          code: 'await tools.bash({ command: "ls -la" });',
          cwd: "/workspace",
          boundary: TEST_BOUNDARY,
        },
        DEFAULT_CONFIG,
      );
      assert(safeHit.ok, "tools-bash-obj safe command should pass");

      const dynHit = evaluateCodemode(
        { code: "await tools.bash({ command: cmd });", cwd: "/workspace", boundary: TEST_BOUNDARY },
        DEFAULT_CONFIG,
      );
      assertHasCode(dynHit, "E104", "tools-bash-obj-E104");

      const strictHit = evaluateCodemode(
        {
          code: 'await tools.bash({ command: "ls -la" });',
          cwd: "/workspace",
          boundary: TEST_BOUNDARY,
        },
        STRICT_CODEMODE_CONFIG,
      );
      assertHasCode(strictHit, "E105", "tools-bash-obj-E105");

      const regexSafe = evaluateCodemode(
        { code: 'const m = /foo/.exec("foobar");', cwd: "/workspace", boundary: TEST_BOUNDARY },
        DEFAULT_CONFIG,
      );
      assert(regexSafe.ok, "RegExp.prototype.exec must not trigger shell escape");
    },
  },
  {
    name: "multi-agent corpus collector & replay supports agy, pi, qwen, codex, claude, rsi, harbor",
    run: () => {
      const root = path.join(resolveTmpBase(), `cm-corpus-selftest-${process.pid}-${Date.now()}`);
      try {
        const agyLog = path.join(root, "agy", "conv1", ".system_generated", "logs");
        const piDir = path.join(root, "pi", "sess");
        const qwenDir = path.join(root, "qwen", "proj", "chats");
        const codexDir = path.join(root, "codex", "2026");
        const claudeDir = path.join(root, "claude", "proj");
        const rsiDir = path.join(root, "rsi");
        const harborDir = path.join(root, "harbor", "job1", "hooks");
        for (const d of [agyLog, piDir, qwenDir, codexDir, claudeDir, rsiDir, harborDir]) {
          mkdirSync(d, { recursive: true });
        }

        writeFileSync(
          path.join(agyLog, "transcript_full.jsonl"),
          `${JSON.stringify({ type: "PLANNER_RESPONSE", model: "h", tool_calls: [{ name: "run_command", args: { CommandLine: '"sleep 3"' } }] })}\n`,
        );
        writeFileSync(
          path.join(piDir, "s1.jsonl"),
          `${JSON.stringify({
            type: "message",
            message: {
              role: "assistant",
              model: "ds",
              content: [
                { type: "toolCall", name: "bash", arguments: { command: "ls -la" } },
                {
                  type: "toolCall",
                  name: "codemode",
                  arguments: { code: 'await tools.bash({ command: "bun test | tail -5" });' },
                },
              ],
            },
          })}\n`,
        );
        writeFileSync(
          path.join(qwenDir, "c1.jsonl"),
          `${JSON.stringify({ type: "assistant", model: "qwen", message: { parts: [{ functionCall: { name: "run_shell_command", args: { command: "pwd" } } }] } })}\n`,
        );
        writeFileSync(
          path.join(codexDir, "r1.jsonl"),
          `${JSON.stringify({ type: "response_item", payload: { type: "function_call", name: "exec_command", arguments: JSON.stringify({ cmd: "git status" }) } })}\n`,
        );
        writeFileSync(
          path.join(claudeDir, "cl1.jsonl"),
          `${JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "echo ok" } }] } })}\n`,
        );
        writeFileSync(
          path.join(rsiDir, "w1.json"),
          JSON.stringify({
            sessions: {
              turns: [
                {
                  parts: [
                    {
                      functionCall: {
                        name: "run_shell_command",
                        args: { command: "rg -n x src/" },
                      },
                    },
                  ],
                },
              ],
            },
          }),
        );
        writeFileSync(
          path.join(harborDir, "h1.json"),
          JSON.stringify({
            hook_event_name: "PreToolUse",
            tool_name: "bash",
            tool_input: { command: "echo hi" },
          }),
        );

        const collected = collectLocalCorpora({
          autoDiscover: false,
          env: {
            CM_CORPUS_AGY_DIR: path.join(root, "agy"),
            CM_CORPUS_PI_DIR: path.join(root, "pi"),
            CM_CORPUS_QWEN_DIR: path.join(root, "qwen"),
            CM_CORPUS_CODEX_DIR: path.join(root, "codex"),
            CM_CORPUS_CLAUDE_DIR: path.join(root, "claude"),
            CM_CORPUS_REPLAY_DIR: rsiDir,
            CM_CORPUS_HARBOR_DIR: path.join(root, "harbor"),
          },
        });
        assert(
          collected.entries.length === 8,
          `expected 8 entries, got ${collected.entries.length}`,
        );
        const report = evaluateCorpusEntries(collected.entries, collected.sources);
        assert(
          report.totalShell === 7 && report.totalCodemode === 1,
          "unexpected shell/codemode split",
        );
        assert(report.totalE004 === 0, `expected 0 E004, got ${report.totalE004}`);
        assert(
          report.totalBlocked === 2,
          `expected 2 blocked (E101 + E106), got ${report.totalBlocked}`,
        );
        const ascii = renderCorpusReportAscii(report);
        assert(isPureAscii(ascii) && ascii.includes("@CORPUS"), "invalid ASCII corpus report");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
  {
    name: "hook agy enforces sidecar ledger (.tddmc/E301/E303) while deferring @RO file edits",
    run: () => {
      const hookDir = path.join(resolveTmpBase(), `cm-hook-selftest-${process.pid}-${Date.now()}`);
      try {
        mkdirSync(path.join(hookDir, ".tddmc"), { recursive: true });
        mkdirSync(path.join(hookDir, "contracts"), { recursive: true });
        writeFileSync(
          path.join(hookDir, "cm.config.json"),
          JSON.stringify({ readonly: ["contracts/*.json"], boundary: { contractEdit: "sidecar" } }),
        );
        writeFileSync(path.join(hookDir, ".tddmc", "manifest.json"), "{}\n");
        writeFileSync(path.join(hookDir, "contracts", "spec.json"), '{"v":1}\n');

        const checks: readonly [string, Record<string, string>, "allow" | "deny", string?][] = [
          ["edit_file", { Path: path.join(hookDir, ".tddmc", "matrix.json") }, "deny", "E302"],
          ["edit_file", { Path: path.join(hookDir, "contracts", "spec.json") }, "allow"],
          ["edit_file", { Path: path.join(hookDir, "cm.config.json") }, "deny", "E301"],
          ["run_command", { CommandLine: "echo x >> .tddmc/matrix.json" }, "deny", "E302"],
          ["run_command", { CommandLine: "echo '{}' > contracts/spec.json" }, "deny", "E302"],
          ["run_command", { CommandLine: "tddmathcheck approve local" }, "deny", "E303"],
        ];
        for (const [name, args, decision, code] of checks) {
          const res = evaluateAgyHookInput(
            JSON.stringify({ cwd: hookDir, toolCall: { name, args } }),
          );
          assert(res.decision === decision, `hook agy ${name} expected ${decision}`);
          if (code !== undefined) {
            assert(res.decision === "deny" && res.reason.includes(code), `expected ${code}`);
          }
        }
      } finally {
        rmSync(hookDir, { recursive: true, force: true });
      }
    },
  },
  {
    name: "boundary tiers classify gatekeeper/ledger/contract and gate --path respects contractEdit",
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
      assertHasCode(cfgBlock, "E301", "path-gatekeeper-E301");

      const ledgerBlock = evaluatePathWrite(
        { filePath: ".tddmc/matrix.json", cwd: "/workspace", boundary: TEST_BOUNDARY },
        DEFAULT_CONFIG,
      );
      assertHasCode(ledgerBlock, "E302", "path-ledger-tddmc-E302");

      const noTddBoundary: BoundaryContext = {
        ...TEST_BOUNDARY,
        tddMathcheckRoot: null,
        tddMathcheckReadonlyFiles: new Set(),
        tddMathcheckDirPrefixes: [],
        tddMathcheckContractGlobs: [],
      };
      const orphanTdd = evaluatePathWrite(
        { filePath: ".tddmc/matrix.json", cwd: "/workspace", boundary: noTddBoundary },
        DEFAULT_CONFIG,
      );
      assertHasCode(orphanTdd, "E302", "path-orphan-tddmc-E302");
      const crossRepoTdd = evaluateCommand(
        {
          command: "echo x >> /other/repo/.tddmc/matrix.json",
          cwd: "/workspace",
          boundary: noTddBoundary,
        },
        DEFAULT_CONFIG,
      );
      assertHasCode(crossRepoTdd, "E302", "cmd-cross-repo-tddmc-E302");

      const evidenceBlock = evaluatePathWrite(
        { filePath: ".build/evidence/r.json", cwd: "/workspace", boundary: TEST_BOUNDARY },
        DEFAULT_CONFIG,
      );
      assertHasCode(evidenceBlock, "E302", "path-ledger-evidence-E302");

      const sidecarWarn = evaluatePathWrite(
        { filePath: "test/cli.test.ts", cwd: "/workspace", boundary: TEST_BOUNDARY },
        DEFAULT_CONFIG,
      );
      assert(
        sidecarWarn.ok &&
          sidecarWarn.warnCount === 1 &&
          sidecarWarn.diagnostics[0]?.code === "E302",
        "sidecar mode should emit warn-only E302 on contract edit",
      );

      const strictBlock = evaluatePathWrite(
        { filePath: "test/cli.test.ts", cwd: "/workspace", strict: true, boundary: TEST_BOUNDARY },
        DEFAULT_CONFIG,
      );
      assertHasCode(strictBlock, "E302", "strict-contract-E302");

      const subjOk = evaluatePathWrite(
        { filePath: "src/app.ts", cwd: "/workspace", boundary: TEST_BOUNDARY },
        DEFAULT_CONFIG,
      );
      assert(subjOk.ok && subjOk.diagnostics.length === 0, "subject path should pass cleanly");

      const malformed = evaluateAgyHookInput("{broken");
      assert(malformed.decision === "allow", "hook agy should fail open on malformed JSON");
    },
  },
  {
    name: "boundary.contractEdit config validation and cm audit Git drift classification",
    run: () => {
      const strictCfg = parseConfigObject({ boundary: { contractEdit: "strict" } });
      assert(
        strictCfg.ok && strictCfg.config.boundary.contractEdit === "strict",
        "boundary.contractEdit strict should parse",
      );
      const badCfg = parseConfigObject({ boundary: { contractEdit: "bogus" } });
      assert(!badCfg.ok, "invalid boundary.contractEdit must reject");

      const auditArgs = parseCliArgs(["audit", "--json", "--strict"], "/workspace");
      assert(
        auditArgs.ok &&
          auditArgs.action.kind === "audit" &&
          auditArgs.action.json &&
          auditArgs.action.strict,
        "cm audit flags should parse",
      );
      const badAuditOnly = parseCliArgs(["audit", "--only", "E302"], "/workspace");
      assert(!badAuditOnly.ok, "cm audit --only must reject");

      if (Bun.which("git") === null) return;
      const repoDir = path.join(resolveTmpBase(), `cm-audit-selftest-${process.pid}-${Date.now()}`);
      try {
        mkdirSync(path.join(repoDir, "src"), { recursive: true });
        mkdirSync(path.join(repoDir, "contracts"), { recursive: true });
        writeFileSync(
          path.join(repoDir, "cm.config.json"),
          JSON.stringify({ readonly: ["contracts/*.json"], tddmathcheck: "off" }),
        );
        writeFileSync(path.join(repoDir, "src", "app.ts"), "export const x = 1;\n");
        writeFileSync(path.join(repoDir, "contracts", "spec.json"), '{"v":1}\n');

        Bun.spawnSync(["git", "-C", repoDir, "init", "-q"], { stdout: "pipe", stderr: "pipe" });
        Bun.spawnSync(["git", "-C", repoDir, "add", "."], { stdout: "pipe", stderr: "pipe" });
        const commitRes = Bun.spawnSync(
          [
            "git",
            "-C",
            repoDir,
            "-c",
            "user.name=cm",
            "-c",
            "user.email=cm@local",
            "commit",
            "-q",
            "--no-gpg-sign",
            "-m",
            "init",
          ],
          { stdout: "pipe", stderr: "pipe" },
        );
        if (commitRes.exitCode !== 0) return;

        const cfg: CmConfig = {
          ...DEFAULT_CONFIG,
          readonly: ["contracts/*.json"],
          tddmathcheck: "off",
        };
        const cleanAudit = evaluateAudit({ cwd: repoDir }, cfg);
        assert(cleanAudit.ok && cleanAudit.dirtyCount === 0, "clean repo audit must pass");

        writeFileSync(path.join(repoDir, "src", "app.ts"), "export const x = 2;\n");
        writeFileSync(path.join(repoDir, "contracts", "spec.json"), '{"v":2}\n');

        const sidecarAudit = evaluateAudit({ cwd: repoDir }, cfg);
        assert(
          sidecarAudit.ok &&
            sidecarAudit.rwCount === 1 &&
            sidecarAudit.contractDrift.length === 1 &&
            sidecarAudit.gatekeeperDrift.length === 0,
          "sidecar audit classifies rw + contractDrift as ok",
        );
        const ascii = renderAuditAscii(sidecarAudit);
        assert(
          isPureAscii(ascii) &&
            ascii.includes("@AUDIT") &&
            ascii.includes("@DRIFT") &&
            ascii.includes("@NEXT") &&
            ascii.includes("@ROLLBACK git restore -- contracts/spec.json"),
          "renderAuditAscii missing expected pure-ASCII sections",
        );

        const strictAudit = evaluateAudit({ cwd: repoDir, strict: true }, cfg);
        assert(!strictAudit.ok, "strict audit must fail on contractDrift");

        writeFileSync(
          path.join(repoDir, "cm.config.json"),
          JSON.stringify({ readonly: [], tddmathcheck: "off" }),
        );
        const gkAudit = evaluateAudit({ cwd: repoDir }, cfg);
        assert(
          !gkAudit.ok && gkAudit.gatekeeperDrift.length === 1,
          "gatekeeperDrift must always block audit",
        );
      } finally {
        rmSync(repoDir, { recursive: true, force: true });
      }
    },
  },
];
