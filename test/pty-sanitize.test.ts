import { describe, expect, test } from "bun:test";
import { compressDebuggerOutput } from "../src/pty/diff-debugger.ts";
import { resolveProfile } from "../src/pty/profiles.ts";
import {
  collapseRepetitions,
  detectAltScreen,
  sanitizeStreamText,
  truncateLinesBudget,
} from "../src/pty/sanitize.ts";

function isPureAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) continue;
    if (code >= 0x20 && code <= 0x7e) continue;
    return false;
  }
  return true;
}

describe("cm-pty 1D sanitization and debugger diff pipeline", () => {
  test("strips ANSI, OSC, readline markers, resolves CR/BS, and transliterates to ASCII", () => {
    const raw = [
      "p\bprint(1)",
      "\x1b]0;title\x07\x1b[38;5;196mRAX\x1b[0m \x01\x020x10 \u25c2\u2014 0x1\u25baok",
      "downloading 10%\rdownloading 50%\rdownloading 100%",
      "ab\bcd",
      "\u2500\u2502\u250c\u2510\u2514\u2518",
      "<<CM_PTY_GDB>> ",
    ].join("\r\n");

    const clean = sanitizeStreamText(raw, {
      stripEcho: "print(1)",
      promptRegex: /<<CM_PTY_GDB>>\s*$/,
    });

    expect(isPureAscii(clean)).toBe(true);
    expect(clean).not.toContain("print(1)");
    expect(clean).not.toContain("<<CM_PTY_GDB>>");
    expect(clean).toContain("RAX 0x10 <- 0x1=>ok");
    expect(clean).toContain("downloading 100%");
    expect(clean).not.toContain("downloading 10%");
    expect(clean).toContain("acd");
    expect(clean).toContain("-|++++");
  });

  test("detects alternate screen enter and exit transitions accurately", () => {
    expect(detectAltScreen("normal\x1b[?1049htui")).toEqual({ entered: true, exited: false });
    expect(detectAltScreen("\x1b[?1049h\x1b[?1049lnormal")).toEqual({
      entered: false,
      exited: true,
    });
    expect(detectAltScreen("plain line\n")).toEqual({ entered: false, exited: false });
  });

  test("collapses repeated lines and truncates over budget with log inspection hint", () => {
    const folded = collapseRepetitions(["x", "x", "x", "x", "x", "y"]);
    expect(folded).toEqual(["x", "... (x4 more)", "y"]);

    const lines = Array.from({ length: 60 }, (_, idx) => `frame #${idx + 1}`);
    const trunc = truncateLinesBudget(lines, 14, 4096, "dbg1", 100);
    expect(trunc.truncated).toBe(true);
    expect(trunc.omittedLines).toBeGreaterThan(30);
    expect(trunc.logCommand).toContain("cm-pty log dbg1 --lines ");
    expect(trunc.lines.some((l) => l.includes("cm-pty log dbg1 --lines"))).toBe(true);
  });

  test("compresses pwndbg/gef register panels into high-entropy @REG_DELTA diffs", () => {
    const stop1 = [
      "Program stopped.",
      "LEGEND: STACK | HEAP | CODE | DATA | WX | RODATA",
      "---------------------------------[ REGISTERS / show-flags off ]---------------------------------",
      " RAX  0",
      " RBX  0",
      " RCX  0",
      " RDX  0",
      " RDI  0",
      " RSP  0x7fffffffd630 <- 1",
      " RIP  0x7ffff7fdf820 <- mov rdi, rsp",
      "-----------------------------------------[ DISASM / x86-64 ]-----------------------------------------",
      " => 0x7ffff7fdf820   mov rdi, rsp",
      "-------------------------------------------[ BACKTRACE ]-------------------------------------------",
      " #0 0x7ffff7fdf820 in _start ()",
    ].join("\n");

    const stop2 = [
      "---------------------------------[ REGISTERS / show-flags off ]---------------------------------",
      " RAX  0",
      " RBX  0",
      " RCX  0",
      " RDX  0",
      " RDI  0x7fffffffd630 <- 1",
      " RSP  0x7fffffffd630 <- 1",
      " RIP  0x7ffff7fdf823 <- call 0x7ffff7fe04d0",
      "-----------------------------------------[ DISASM / x86-64 ]-----------------------------------------",
      " => 0x7ffff7fdf823   call 0x7ffff7fe04d0",
      "-------------------------------------------[ BACKTRACE ]-------------------------------------------",
      " #0 0x7ffff7fdf820 in _start ()",
    ].join("\n");

    const c1 = compressDebuggerOutput(stop1, null);
    expect(c1.text).not.toContain("LEGEND:");
    expect(c1.text).toContain("@REG");
    expect(c1.text).toContain("(+5 zero regs)");
    expect(c1.text).toContain("@DISASM");

    const c2 = compressDebuggerOutput(stop2, c1.next);
    expect(c2.text).toContain("@REG_DELTA (2 changed, 5 unchanged)");
    expect(c2.text).toContain("RDI: 0 -> 0x7fffffffd630 <- 1");
    expect(c2.text).toContain(
      "RIP: 0x7ffff7fdf820 <- mov rdi, rsp -> 0x7ffff7fdf823 <- call 0x7ffff7fe04d0",
    );
    expect(c2.text).not.toContain("RAX:");
    expect(c2.text).toContain("@BT (unchanged, 1 frames)");
  });

  test("diffs @STACK slots, folds partial @BT frame 0 changes, and parses GEF code:x86:64", () => {
    const glyphRaw = "\u25cf \u21b3 \u2718 \u2713";
    expect(sanitizeStreamText(glyphRaw)).toBe("* |-> x +");

    const stop1 = [
      "--- stack ---",
      "00:0000| rsp 0x7fffffffd898 -> 0x401100",
      "01:0008|     0x7fffffffd8a0 <- 0",
      "--- code:x86:64 ---",
      "-> 0x401000 mov eax, edi",
      "--- trace ---",
      "[#0] 0x401000 -> foo()",
      "[#1] 0x401100 -> main()",
    ].join("\n");

    const stop2 = [
      "--- stack ---",
      "00:0000| rsp 0x7fffffffd898 -> 0x401100",
      "01:0008|     0x7fffffffd8a0 <- 42",
      "--- code:x86:64 ---",
      "-> 0x401004 ret",
      "--- trace ---",
      "[#0] 0x401004 -> foo()",
      "[#1] 0x401100 -> main()",
    ].join("\n");

    const stop3 = [
      "--- stack ---",
      "00:0000| rsp 0x7fffffffd898 -> 0x401100",
      "01:0008|     0x7fffffffd8a0 <- 42",
      "--- code:x86:64 ---",
      "-> 0x401004 ret",
      "--- trace ---",
      "[#0] 0x401004 -> foo()",
      "[#1] 0x401100 -> main()",
    ].join("\n");

    const r1 = compressDebuggerOutput(stop1, null);
    expect(r1.text).toContain("@STACK");
    expect(r1.text).toContain("@DISASM");

    const r2 = compressDebuggerOutput(stop2, r1.next);
    expect(r2.text).toContain("@STACK_DELTA (1 changed, 1 unchanged)");
    expect(r2.text).toContain("01:0008|     0x7fffffffd8a0 <- 42");
    expect(r2.text).not.toContain("00:0000|");
    expect(r2.text).toContain("@BT_DELTA (frame 0 changed, 1 callers unchanged)");
    expect(r2.text).toContain("[#0] 0x401004 -> foo()");
    expect(r2.text).not.toContain("[#1]");

    const r3 = compressDebuggerOutput(stop3, r2.next);
    expect(r3.text).toContain("@STACK (unchanged, 2 slots)");
    expect(r3.text).toContain("@BT (unchanged, 2 frames)");
  });

  test("resolves debugger profiles automatically with anti-hang flags", () => {
    const gdb = resolveProfile("auto", ["/usr/bin/gdb", "./a.out"]);
    expect(gdb.name).toBe("gdb");
    expect(gdb.argv).toContain("-nx");
    expect(gdb.argv).toContain("set debuginfod enabled off");

    const pwndbg = resolveProfile("auto", ["pwndbg", "./a.out"]);
    expect(pwndbg.name).toBe("pwndbg");
    expect(pwndbg.diffDebugger).toBe(true);

    const gef = resolveProfile("auto", ["gdb", "-ex", "source /usr/share/gef/gef.py", "./a.out"]);
    expect(gef.name).toBe("gef");
    expect(gef.diffDebugger).toBe(true);

    const rr = resolveProfile("auto", ["rr", "replay", "trace-0"]);
    expect(rr.name).toBe("gdb");
    expect(rr.argv).toContain("replay");
  });
});
