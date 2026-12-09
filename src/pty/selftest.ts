import { mkdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { sendDaemonRequest } from "./client.ts";
import { startDaemon } from "./daemon.ts";
import { compressDebuggerOutput, EMPTY_DEBUGGER_SNAPSHOT } from "./diff-debugger.ts";
import { formatStepOutput } from "./format.ts";
import { resolveExpectRegex, resolveProfile } from "./profiles.ts";
import { PTY_VERSION, resolveLogDir } from "./protocol.ts";
import {
  collapseRepetitions,
  detectAltScreen,
  sanitizeStreamText,
  truncateLinesBudget,
} from "./sanitize.ts";
import { executeStreamDeltaStep, waitForStreamDelta } from "./session-helpers.ts";
import { createTuiDiffState, renderTuiFrame } from "./tui-diff.ts";
import { extractTuiFrame } from "./tui-extract.ts";
import { Vt100Screen } from "./vt100.ts";

function isPureAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) continue;
    if (code >= 0x20 && code <= 0x7e) continue;
    return false;
  }
  return true;
}

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    throw new Error(msg);
  }
}

export interface PtySelftestResult {
  readonly ok: boolean;
  readonly output: string;
}

export async function runPtySelftest(): Promise<PtySelftestResult> {
  const lines: string[] = [`cm-pty ${PTY_VERSION}  selftest`];
  const cases: { readonly name: string; readonly run: () => void | Promise<void> }[] = [
    {
      name: "sanitize ANSI, SOH/STX, CR overwrite, BS, and Unicode to pure ASCII",
      run: () => {
        const raw =
          "print(1)\r\n\x1b[32mhello\x1b[0m \x01\x02world\u25c2\u2014ptr\r\nstep1\rstep2\r\nabc\bd\r\n<<CM_PTY_GDB>> ";
        const clean = sanitizeStreamText(raw, {
          stripEcho: "print(1)",
          promptRegex: /<<CM_PTY_GDB>>\s*$/,
        });
        assert(isPureAscii(clean), `non-ASCII in clean output: ${JSON.stringify(clean)}`);
        assert(clean.includes("hello world<-ptr"), `missing sanitized line: ${clean}`);
        assert(
          !clean.includes("step1") && clean.includes("step2"),
          `CR overwrite failed: ${clean}`,
        );
        assert(clean.includes("abd"), `BS failed: ${clean}`);
        assert(!clean.includes("print(1)"), `echo not stripped: ${clean}`);
        assert(!clean.includes("<<CM_PTY_GDB>>"), `prompt not stripped: ${clean}`);
      },
    },
    {
      name: "detectAltScreen tracks enter and exit transitions",
      run: () => {
        const enter = detectAltScreen("before\x1b[?1049hscreen");
        assert(enter.entered && !enter.exited, "expected alt-screen enter");
        const exit = detectAltScreen("\x1b[?1049h\x1b[?1049lback");
        assert(!exit.entered && exit.exited, "expected alt-screen exit");
      },
    },
    {
      name: "collapseRepetitions and truncateLinesBudget emit log hint",
      run: () => {
        const folded = collapseRepetitions(["a", "a", "a", "a", "b"]);
        assert(folded.length === 3 && folded[1] === "... (x3 more)", `fold mismatch: ${folded}`);
        const many = Array.from({ length: 40 }, (_, i) => `line-${i + 1}`);
        const trunc = truncateLinesBudget(many, 12, 4096, "s9", 10);
        assert(trunc.truncated && trunc.omittedLines > 0, "expected truncation");
        assert(
          Boolean(trunc.logCommand?.includes("cm-pty log s9 --lines ")),
          `missing log hint: ${trunc.logCommand}`,
        );
      },
    },
    {
      name: "compressDebuggerOutput computes register delta and folds unchanged backtrace",
      run: () => {
        const stop1 = [
          "LEGEND: STACK | HEAP",
          "---[ REGISTERS / x86-64 ]---",
          "RAX 0",
          "RBX 0",
          "RDI 0x10",
          "RIP 0x401000",
          "---[ BACKTRACE ]---",
          "0x401000 main",
        ].join("\n");
        const stop2 = [
          "---[ REGISTERS / x86-64 ]---",
          "RAX 0x2a",
          "RBX 0",
          "RDI 0x10",
          "RIP 0x401004",
          "---[ BACKTRACE ]---",
          "0x401000 main",
        ].join("\n");
        const r1 = compressDebuggerOutput(stop1, null);
        assert(!r1.text.includes("LEGEND:"), "LEGEND should be stripped");
        assert(r1.text.includes("zero regs"), "zero regs should fold on first stop");
        const r2 = compressDebuggerOutput(stop2, r1.next);
        assert(r2.text.includes("@REG_DELTA (2 changed, 2 unchanged)"), `bad delta: ${r2.text}`);
        assert(r2.text.includes("RAX: 0 -> 0x2a"), `missing RAX delta: ${r2.text}`);
        assert(r2.text.includes("@BT (unchanged, 1 frames)"), `missing BT fold: ${r2.text}`);
      },
    },
    {
      name: "VT100 semantic extractor and OnlineBayesFocus sparse amplification",
      run: () => {
        const vt = new Vt100Screen(60, 12);
        vt.write(
          "\x1b[?1049h\x1b[1;1H\x1b[7m 101 node 5.0% \x1b[0m\x1b[2;1H 102 idle 0.1% \x1b[12;1HF1Help F10Quit",
        );
        const f1 = extractTuiFrame(vt.snapshot());
        assert(Boolean(f1.selected?.text.includes("101 node")), "missing @SEL");
        assert(Boolean(f1.keysBar?.includes("F1Help")), "missing @KEYS");
        let st = createTuiDiffState();
        const r1 = renderTuiFrame(f1, st, { sessionId: "t", isActionDriven: false });
        st = r1.next;
        assert(r1.text.includes("@TUI_FULL"), "expected @TUI_FULL");

        // Train idle jitter on row 102 across 12 ticks, then spike row 101
        for (let t = 0; t < 12; t++) {
          vt.write(`\x1b[2;1H 102 idle ${(0.1 + (t % 2) * 0.1).toFixed(1)}% `);
          const fk = extractTuiFrame(vt.snapshot());
          st = renderTuiFrame(fk, st, { sessionId: "t", isActionDriven: false }).next;
        }
        vt.write("\x1b[1;1H\x1b[7m 101 node 96.5% \x1b[0m\x1b[2;1H 102 idle 0.2% ");
        const fSpike = extractTuiFrame(vt.snapshot());
        const rSpike = renderTuiFrame(fSpike, st, { sessionId: "t", isActionDriven: false });
        assert(
          rSpike.text.includes("@TUI_DELTA") && rSpike.text.includes("96.5%"),
          "missing spike delta",
        );
      },
    },
    {
      name: "live in-process daemon executes sh PTY open/send/repro/close",
      run: async () => {
        const tmpBase = os.tmpdir();
        mkdirSync(tmpBase, { recursive: true });
        const sock = path.join(tmpBase, `cmps-${process.pid}-${Date.now() % 100000}.sock`);
        const logDir = resolveLogDir(sock);
        const daemon = await startDaemon({
          socketPath: sock,
          idleExitMs: 15_000,
          exitOnStop: false,
        });
        try {
          const openRes = await sendDaemonRequest(
            sock,
            {
              action: "open",
              id: "st1",
              profile: "raw",
              argv: [
                "bash",
                "-c",
                "BASH_SILENCE_DEPRECATION_WARNING=1 PS1='SH> ' exec bash --norc --noprofile -i",
              ],
              cwd: process.cwd(),
              prompt: "SH>\\s*$",
              timeoutMs: 3000,
            },
            { autoSpawn: false },
          );
          assert(openRes.ok && openRes.kind === "step", "open failed in selftest");
          const sendRes = await sendDaemonRequest(
            sock,
            { action: "send", id: "st1", command: "echo SELFTEST_OK", timeoutMs: 3000 },
            { autoSpawn: false },
          );
          assert(
            sendRes.ok && sendRes.kind === "step" && sendRes.step.output.includes("SELFTEST_OK"),
            "send output missing SELFTEST_OK",
          );
          const reproRes = await sendDaemonRequest(
            sock,
            { action: "repro", id: "st1" },
            { autoSpawn: false },
          );
          assert(
            reproRes.ok &&
              reproRes.kind === "repro" &&
              reproRes.repro.script.includes("echo SELFTEST_OK"),
            "repro missing command",
          );
          const closeRes = await sendDaemonRequest(
            sock,
            { action: "close", id: "st1" },
            { autoSpawn: false },
          );
          assert(closeRes.ok, "close failed");
        } finally {
          await daemon.stop();
          rmSync(sock, { force: true });
          rmSync(logDir, { recursive: true, force: true });
        }
      },
    },
    {
      name: "sentinel --expect mapping, prompt-ready timeout strip, and fallback settle",
      run: async () => {
        const gdbProf = resolveProfile("gdb", ["gdb", "./a.out"]);
        const gdbExpect = resolveExpectRegex(gdbProf, "\\(gdb\\)");
        assert(
          gdbExpect?.test("Breakpoint 1\n<<CM_PTY_GDB>> ") === true,
          "gdb --expect \\(gdb\\) did not match <<CM_PTY_GDB>>",
        );
        const lldbProf = resolveProfile("lldb", ["lldb", "./a.out"]);
        const lldbExpect = resolveExpectRegex(lldbProf, "\\(lldb\\)");
        assert(
          lldbExpect?.test("<<CM_PTY_LLDB>> ") === true,
          "lldb --expect \\(lldb\\) did not match <<CM_PTY_LLDB>>",
        );

        const tmpBase = os.tmpdir();
        mkdirSync(tmpBase, { recursive: true });
        const stepLog = path.join(tmpBase, `cmps-step-${process.pid}-${Date.now()}.log`);
        try {
          const logLines: string[] = [];
          const res = executeStreamDeltaStep({
            id: "dbg1",
            profile: "gdb",
            seq: 1,
            mode: "stream",
            diffDebugger: false,
            prevDebuggerSnapshot: EMPTY_DEBUGGER_SNAPSHOT,
            exitCode: null,
            ptyEof: false,
            rawSlice: "Breakpoint 1 at 0x401164\n<<CM_PTY_GDB>> ",
            timedOut: true,
            logLines,
            logPath: stepLog,
            promptRegex: gdbProf.promptRegex,
            full: false,
          });
          assert(res.nextState === "ready", `expected ready state, got ${res.nextState}`);
          assert(
            !res.lines.join("\n").includes("<<CM_PTY_GDB>>"),
            "timeout branch leaked internal sentinel",
          );
        } finally {
          rmSync(stepLog, { force: true });
        }

        const readyHint = formatStepOutput(
          {
            id: "dbg1",
            profile: "gdb",
            seq: 2,
            state: "ready",
            mode: "stream",
            elapsedMs: 120,
            deltaLines: 1,
            totalLines: 1,
            truncated: false,
            omittedLines: 0,
            timedOut: true,
            exitCode: null,
            logCommand: null,
            output: "ok",
          },
          "default",
        );
        assert(readyHint.includes("omit --expect"), "missing prompt-ready --expect hint");

        const runningHint = formatStepOutput(
          {
            id: "dbg1",
            profile: "gdb",
            seq: 3,
            state: "running",
            mode: "stream",
            elapsedMs: 2000,
            deltaLines: 0,
            totalLines: 1,
            truncated: false,
            omittedLines: 0,
            timedOut: true,
            exitCode: null,
            logCommand: null,
            output: "",
          },
          "default",
        );
        assert(runningHint.includes("cm-pty read dbg1"), "missing still-running hint");

        const fallbackWait = await waitForStreamDelta(
          {
            getSlice: () => "ok\n<<CM_PTY_GDB>> ",
            isEof: () => false,
            getExitCode: () => null,
            getMode: () => "stream",
            getSyncEndCount: () => 0,
            addWaiter: () => {},
            removeWaiter: () => {},
          },
          0,
          {
            promptRegex: /NEVER_MATCHES/,
            fallbackPromptRegex: gdbProf.promptRegex,
            timeoutMs: 2000,
            idleMs: 25,
            requireInitialByte: true,
          },
        );
        assert(fallbackWait.timedOut === true, "fallback settle should preserve timedOut=true");
      },
    },
  ];

  let allOk = true;
  for (const tc of cases) {
    try {
      await tc.run();
      lines.push(`  ok    ${tc.name}`);
    } catch (err) {
      allOk = false;
      const msg = err instanceof Error ? err.message : String(err);
      lines.push(`  FAIL  ${tc.name}: ${msg}`);
    }
  }
  lines.push(allOk ? "selftest: ok" : "selftest: failed");
  return { ok: allOk, output: lines.join("\n") };
}
