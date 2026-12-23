import { mkdirSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { formatStepOutput } from "../cli/format.ts";
import { compressDebuggerOutput, EMPTY_DEBUGGER_SNAPSHOT } from "../diff-debugger.ts";
import { resolveExpectRegex, resolveProfile } from "../profiles.ts";
import { type DaemonWireResponse, PTY_VERSION, resolveLogDir } from "../protocol.ts";
import { sendDaemonRequest } from "../rpc/client.ts";
import { startDaemon } from "../rpc/daemon.ts";
import {
  collapseRepetitions,
  detectAltScreen,
  sanitizeStreamText,
  truncateLinesBudget,
} from "../sanitize.ts";
import { executeStreamDeltaStep, waitForStreamDelta } from "../session/helpers.ts";
import { SlidingStreamBuffer } from "../session/io.ts";
import { createTuiDiffState, renderTuiFrame } from "../tui-diff.ts";
import { extractTuiFrame } from "../tui-extract.ts";
import { Vt100Screen } from "../vt100.ts";
import { runFastFailPtyChecks } from "./fastfail.ts";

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
          const fastReadRes = await sendDaemonRequest(
            sock,
            { action: "read", id: "st1", timeoutMs: 2500 },
            { autoSpawn: false },
          );
          assert(
            fastReadRes.ok &&
              fastReadRes.kind === "step" &&
              fastReadRes.step.state === "ready" &&
              fastReadRes.step.output === "" &&
              fastReadRes.step.elapsedMs < 400,
            `read at ready prompt should return immediately, got ${JSON.stringify(fastReadRes)}`,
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

        const logLines: string[] = [];
        let capturedLog = "";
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
          writeLog: (txt) => {
            capturedLog += txt;
          },
          promptRegex: gdbProf.promptRegex,
          full: false,
        });
        assert(res.nextState === "ready", `expected ready state, got ${res.nextState}`);
        assert(capturedLog.includes("Breakpoint 1"), "writeLog missing expected output");
        assert(
          !res.lines.join("\n").includes("<<CM_PTY_GDB>>"),
          "timeout branch leaked internal sentinel",
        );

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
    {
      name: "keepalive-mux-and-buffer",
      run: async () => {
        const buf = new SlidingStreamBuffer();
        const chunk = "A".repeat(40_000);
        for (let i = 0; i < 6; i++) buf.append(chunk);
        buf.compact(220_000);
        assert(
          buf.getBufferedLength() < 40_000,
          `buffer compaction failed: ${buf.getBufferedLength()}`,
        );
        assert(buf.sliceFrom(239_990) === "A".repeat(10), "buffer tail slice corrupted");

        const t0 = Date.now();
        const eofWait = await waitForStreamDelta(
          {
            getSlice: () => "done\n",
            isEof: () => true,
            getExitCode: () => 0,
            getMode: () => "stream",
            getSyncEndCount: () => 0,
            addWaiter: () => {},
            removeWaiter: () => {},
          },
          0,
          { promptRegex: null, timeoutMs: 2000, idleMs: 200, requireInitialByte: true },
        );
        assert(eofWait.exited && Date.now() - t0 < 20, "ptyEof fast-exit took too long");

        const base = os.tmpdir();
        mkdirSync(base, { recursive: true });
        const sock = path.join(base, `cmpx-${process.pid}-${Date.now()}.sock`);
        const logDir = resolveLogDir(sock);
        const daemon = await startDaemon({
          socketPath: sock,
          idleExitMs: 15_000,
          exitOnStop: false,
        });
        try {
          const client = net.createConnection(sock);
          await new Promise<void>((resolve, reject) => {
            client.once("connect", resolve);
            client.once("error", reject);
          });
          const pending = new Map<number, (r: DaemonWireResponse) => void>();
          let rx = "";
          client.on("data", (d: Buffer) => {
            rx += d.toString("utf8");
            const parts = rx.split("\n");
            rx = parts.pop() ?? "";
            for (const p of parts) {
              if (p.trim().length === 0) continue;
              const obj = JSON.parse(p) as DaemonWireResponse;
              if (typeof obj.reqId === "number") {
                const fn = pending.get(obj.reqId);
                pending.delete(obj.reqId);
                fn?.(obj);
              }
            }
          });
          const sendMux = (reqId: number, payload: Record<string, unknown>) =>
            new Promise<DaemonWireResponse>((resolve) => {
              pending.set(reqId, resolve);
              client.write(`${JSON.stringify({ ...payload, reqId, keepAlive: true })}\n`);
            });
          const [o1, o2] = await Promise.all([
            sendMux(1, {
              action: "open",
              id: "m1",
              profile: "raw",
              argv: ["bash", "-c", "PS1='M1> ' exec bash --norc --noprofile -i"],
              cwd: process.cwd(),
              prompt: "M1>\\s*$",
              timeoutMs: 3000,
            }),
            sendMux(2, {
              action: "open",
              id: "m2",
              profile: "raw",
              argv: ["bash", "-c", "PS1='M2> ' exec bash --norc --noprofile -i"],
              cwd: process.cwd(),
              prompt: "M2>\\s*$",
              timeoutMs: 3000,
            }),
          ]);
          assert(
            o1.ok && o1.reqId === 1 && o2.ok && o2.reqId === 2,
            "parallel keepAlive open failed",
          );
          const order: string[] = [];
          const pA = sendMux(3, {
            action: "send",
            id: "m1",
            command: "echo FIFO_A",
            timeoutMs: 3000,
          }).then((r) => {
            order.push("A");
            return r;
          });
          const pB = sendMux(4, {
            action: "send",
            id: "m1",
            command: "echo FIFO_B",
            timeoutMs: 3000,
          }).then((r) => {
            order.push("B");
            return r;
          });
          const [rA, rB] = await Promise.all([pA, pB]);
          assert(
            rA.ok && rB.ok && order.join(",") === "A,B",
            `FIFO order failed: ${order.join(",")}`,
          );
          await sendMux(5, { action: "close", all: true });
          client.destroy();
        } finally {
          await daemon.stop();
          rmSync(sock, { force: true });
          rmSync(logDir, { recursive: true, force: true });
        }
        await runFastFailPtyChecks();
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
