import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { encodeKeySequence } from "../src/pty/keys.ts";
import { resolveLogDir } from "../src/pty/protocol.ts";
import { createTuiDiffState, renderTuiFrame } from "../src/pty/tui-diff.ts";
import { extractTuiFrame } from "../src/pty/tui-extract.ts";
import { Vt100Screen } from "../src/pty/vt100.ts";

const ROOT_DIR = path.resolve(import.meta.dir, "..");
const BIN_PATH = path.join(ROOT_DIR, "dist", "cm-pty");
const TMP_BASE = os.tmpdir();
const SOCKET_PATH = path.join(TMP_BASE, `cmpt-${process.pid}-${Date.now() % 100000}.sock`);
const LOG_DIR = resolveLogDir(SOCKET_PATH);

const HAS_NCDU = Bun.which("ncdu") !== null;
const HAS_HTOP = Bun.which("htop") !== null;
const HAS_TOP = Bun.which("top") !== null;
const HAS_TRACEXEC = Bun.which("tracexec") !== null;
const HAS_LESS = Bun.which("less") !== null;
const HAS_GDB = Bun.which("gdb") !== null;

function isPureAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) continue;
    if (code >= 0x20 && code <= 0x7e) continue;
    return false;
  }
  return true;
}

function runPty(args: readonly string[]): {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
} {
  const proc = Bun.spawnSync([BIN_PATH, "--socket", SOCKET_PATH, ...args], {
    cwd: ROOT_DIR,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, CM_PTY_IDLE_MS: "60000" },
  });
  return {
    status: proc.exitCode,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  };
}

beforeAll(() => {
  mkdirSync(TMP_BASE, { recursive: true });
});

afterAll(() => {
  runPty(["daemon-stop"]);
  rmSync(SOCKET_PATH, { force: true });
  rmSync(LOG_DIR, { recursive: true, force: true });
});

describe("cm-pty v1.2 VT100 emulator, key encoder, and 2D TUI pipeline", () => {
  test("encodes symbolic keys in normal and DECCKM app-cursor modes", () => {
    expect(encodeKeySequence(["Down", "Enter"], false)).toBe("\x1b[B\r");
    expect(encodeKeySequence(["Down", "Right"], true)).toBe("\x1bOB\x1bOC");
    expect(encodeKeySequence(["F10", "C-c", "M-x", "text:quit"], false)).toBe(
      "\x1b[21~\x03\x1bxquit",
    );
  });

  test("extracts @SEL, @ALERT, @KEYS, Braille [chart], and splits 2D @PANE grids cleanly", () => {
    const vt = new Vt100Screen(80, 14);
    vt.write("\x1b[?2026h\x1b[?1049h\x1b[?1h\x1b[?25l");
    // Left pane rows 1..10, vertical divider at col 39 (1-based), right pane rows 1..10
    vt.write("\x1b[1;1H\x1b[7m 101 node   5.0%  \x1b[0m\x1b[1;39H\u2502\x1b[1;41HDETAIL pid=101");
    vt.write("\x1b[2;1H\x1b[31m 102 oom   99.2%  \x1b[0m\x1b[2;39H\u2502\x1b[2;41Hmem=4096M");
    vt.write(
      "\x1b[3;1H\x1b[33m 103 warn  68.1%  \x1b[0m\x1b[3;39H\u2502\x1b[3;41H\u28ff\u28fe\u28f7\u28ef\u28df\u28bf",
    );
    vt.write(
      "\x1b[4;1H 104 idle   0.1%  \x1b[4;39H\u2502\x1b[4;41H\u28ff\u28fe\u28f7\u28ef\u28df\u28bf",
    );
    for (let r = 5; r <= 10; r++) {
      vt.write(`\x1b[${r};39H\u2502`);
    }
    vt.write("\x1b[14;1HF1Help F6Sort F10Quit");
    vt.write("\x1b[?2026l");

    expect(vt.getSyncEndCount()).toBe(1);
    expect(vt.isAppCursorKeys()).toBe(true);
    const frame = extractTuiFrame(vt.snapshot());
    expect(frame.panes.length).toBe(2);
    expect(frame.selected?.text).toContain("101 node");
    expect(frame.alerts.length).toBe(2);
    expect(frame.keysBar).toContain("F1Help");
    expect(frame.panes[1]?.rows.some((r) => r.text.includes("[chart "))).toBe(true);

    let st = createTuiDiffState();
    const first = renderTuiFrame(frame, st, { sessionId: "t1", isActionDriven: false });
    st = first.next;
    expect(first.text).toContain("@TUI_FULL");
    expect(first.text).toContain("@PANE[1]");
    expect(first.text).toContain("@PANE[2]");
    expect(isPureAscii(first.text)).toBe(true);

    // Train idle jitter on 104, then spike 101 while 104 jitters again (0.2% -> 0.1%)
    for (let t = 0; t < 12; t++) {
      vt.write(`\x1b[4;1H 104 idle   ${(0.1 + (t % 2) * 0.1).toFixed(1)}%  `);
      st = renderTuiFrame(extractTuiFrame(vt.snapshot()), st, {
        sessionId: "t1",
        isActionDriven: false,
      }).next;
    }
    vt.write("\x1b[1;1H\x1b[7m 101 node  94.8%  \x1b[0m\x1b[4;1H 104 idle   0.1%  ");
    const delta = renderTuiFrame(extractTuiFrame(vt.snapshot()), st, {
      sessionId: "t1",
      isActionDriven: false,
    });
    expect(delta.text).toContain("@TUI_DELTA");
    expect(delta.text).toContain("94.8%");
    expect(delta.text).toContain("@JITTER_FOLDED");
    expect(isPureAscii(delta.text)).toBe(true);
  });

  test("detects primary-screen TUIs (CUP + hide cursor) without ?1049h", () => {
    const vt = new Vt100Screen(80, 20);
    vt.write("\x1b[?25l\x1b[1;1Htop - 13:45:00 up 1 day");
    expect(vt.isTuiActive()).toBe(true);
  });

  test("drives live ncdu session with @SEL, @TUI_DELTA, screen --full, and key q", () => {
    if (!HAS_NCDU) return;

    const open = runPty(["open", "--id", "ncdu1", "--", "ncdu", path.join(ROOT_DIR, "src")]);
    expect(open.status).toBe(0);
    expect(open.stdout).toContain("profile=tui");
    expect(open.stdout).toContain("@TUI_FULL");
    expect(isPureAscii(open.stdout)).toBe(true);

    const down = runPty(["key", "ncdu1", "Down"]);
    expect(down.status).toBe(0);
    expect(down.stdout).toContain("@TUI_DELTA");
    expect(down.stdout).toContain("@SEL");
    expect(isPureAscii(down.stdout)).toBe(true);

    const scr = runPty(["screen", "ncdu1", "--full"]);
    expect(scr.status).toBe(0);
    expect(scr.stdout).toContain("@SCREEN");
    expect(isPureAscii(scr.stdout)).toBe(true);

    const quit = runPty(["key", "ncdu1", "q"]);
    expect(quit.status).toBe(0);
    expect(quit.stdout).toContain("state=exited");
    runPty(["close", "ncdu1"]);
  });

  test("drives live htop session with @KEYS, resize, and F10 quit", () => {
    if (!HAS_HTOP) return;

    const open = runPty(["open", "--id", "htop1", "--", "htop"]);
    expect(open.status).toBe(0);
    expect(open.stdout).toContain("profile=tui");
    expect(open.stdout).toContain("@TUI_FULL");
    expect(open.stdout).toContain("@KEYS");
    expect(isPureAscii(open.stdout)).toBe(true);

    const down = runPty(["key", "htop1", "Down"]);
    expect(down.status).toBe(0);
    expect(down.stdout).toContain("@TUI_DELTA");
    expect(isPureAscii(down.stdout)).toBe(true);

    const rsz = runPty(["resize", "htop1", "132", "40"]);
    expect(rsz.status).toBe(0);
    expect(rsz.stdout).toContain("@RESIZE id=htop1 cols=132 rows=40");

    const quit = runPty(["key", "htop1", "F10"]);
    expect(quit.status).toBe(0);
    expect(quit.stdout).toContain("state=exited");
    runPty(["close", "htop1"]);
  });

  test("drives live top (no alt-screen) cleanly", () => {
    if (!HAS_TOP || process.platform !== "linux") return;
    const open = runPty(["open", "--id", "top1", "--", "top", "-d", "1"]);
    expect(open.status).toBe(0);
    expect(open.stdout).toContain("profile=tui");
    expect(open.stdout).toContain("@TUI_FULL");
    expect(open.stdout).toContain("panes=1");
    expect(isPureAscii(open.stdout)).toBe(true);
    const q = runPty(["key", "top1", "q"]);
    expect(q.status).toBe(0);
    expect(q.stdout).toContain("state=exited");
    runPty(["close", "top1"]);
  });

  test("drives live tracexec tui without timing out on high-frequency ticks", () => {
    if (!HAS_TRACEXEC) return;
    const open = runPty(["open", "--id", "tx1", "--", "tracexec", "tui", "--", "/usr/bin/true"]);
    expect(open.status).toBe(0);
    expect(open.stdout).toContain("profile=tui");
    expect(open.stdout).toContain("@TUI_FULL");
    expect(open.stdout).not.toContain("timeout=1");
    expect(isPureAscii(open.stdout)).toBe(true);
    const scr = runPty(["screen", "tx1", "--full"]);
    expect(scr.status).toBe(0);
    expect(isPureAscii(scr.stdout)).toBe(true);
    runPty(["close", "tx1"]);
  });

  test("drives live less and gdb -tui cleanly", () => {
    if (HAS_LESS) {
      const open = runPty([
        "open",
        "--id",
        "less1",
        "--",
        "less",
        path.join(ROOT_DIR, "README.md"),
      ]);
      expect(open.status).toBe(0);
      expect(open.stdout).toContain("profile=tui");
      expect(open.stdout).toContain("@TUI_FULL");
      const page = runPty(["key", "less1", "Space"]);
      expect(page.status).toBe(0);
      expect(isPureAscii(page.stdout)).toBe(true);
      const q = runPty(["key", "less1", "q"]);
      expect(q.status).toBe(0);
      expect(q.stdout).toContain("state=exited");
      runPty(["close", "less1"]);
    }

    if (HAS_GDB) {
      const open = runPty([
        "open",
        "--id",
        "gdbtui1",
        "--",
        "gdb",
        "-q",
        "-nx",
        "-tui",
        "-iex",
        "set debuginfod enabled off",
        "/usr/bin/true",
      ]);
      expect(open.status).toBe(0);
      expect(open.stdout).toContain("profile=tui");
      expect(isPureAscii(open.stdout)).toBe(true);
      const scr = runPty(["screen", "gdbtui1", "--full"]);
      expect(scr.status).toBe(0);
      expect(isPureAscii(scr.stdout)).toBe(true);
      runPty(["close", "gdbtui1"]);
    }
  });
});
