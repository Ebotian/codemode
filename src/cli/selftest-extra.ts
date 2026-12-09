import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BoundaryContext } from "../core/boundary.ts";
import { type CmConfig, DEFAULT_CONFIG } from "../core/config.ts";
import { renderDiagnosticsAscii, type Verdict } from "../core/diagnostic.ts";
import { evaluateCodemode, evaluateCommand } from "../core/engine.ts";
import { evaluateCorpusEntries, renderCorpusReportAscii } from "../corpus/replay.ts";
import { collectLocalCorpora } from "../corpus/sources.ts";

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
      const tmpBase = process.env.TMPDIR ?? os.tmpdir();
      const root = path.join(tmpBase, `cm-corpus-selftest-${process.pid}-${Date.now()}`);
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
];
