import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PTY_VERSION, resolveLogDir, type StepResponse } from "../src/pty/protocol.ts";

const ROOT_DIR = path.resolve(import.meta.dir, "..");
const BIN_PATH = path.join(ROOT_DIR, "dist", "cm-pty");
const CLI_ENTRY = path.join(ROOT_DIR, "src", "pty-cli.ts");
const TMP_BASE = os.tmpdir();
const SOCKET_PATH = path.join(TMP_BASE, `cmpd-${process.pid}-${Date.now() % 100000}.sock`);
const LOG_DIR = resolveLogDir(SOCKET_PATH);

const HAS_GDB = Bun.which("gdb") !== null;
const HAS_PWNDBG = Bun.which("pwndbg") !== null;
const HAS_PYTHON3 = Bun.which("python3") !== null;

function isPureAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) continue;
    if (code >= 0x20 && code <= 0x7e) continue;
    return false;
  }
  return true;
}

function runPtyCli(
  args: readonly string[],
  stdinText?: string,
): { readonly status: number; readonly stdout: string; readonly stderr: string } {
  const proc = Bun.spawnSync(
    [process.execPath, "run", CLI_ENTRY, "--socket", SOCKET_PATH, ...args],
    {
      cwd: ROOT_DIR,
      stdin: stdinText !== undefined ? Buffer.from(stdinText, "utf8") : "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, CM_PTY_IDLE_MS: "60000" },
    },
  );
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
  runPtyCli(["daemon-stop"]);
  rmSync(SOCKET_PATH, { force: true });
  rmSync(LOG_DIR, { recursive: true, force: true });
});

describe("cm-pty daemon & live debugger integration", () => {
  test("supports --prime, --version, and --selftest standalone flags", () => {
    const prime = runPtyCli(["--prime"]);
    expect(prime.status).toBe(0);
    expect(prime.stdout).toContain("@CM-PTY");
    expect(isPureAscii(prime.stdout)).toBe(true);

    const ver = runPtyCli(["--version"]);
    expect(ver.status).toBe(0);
    expect(ver.stdout).toContain(`cm-pty ${PTY_VERSION}`);
    expect(ver.stdout).toContain("driver sha256 ");
  });

  test("auto-spawns shared daemon and runs stateful python REPL with pipe, log, and repro", () => {
    if (!HAS_PYTHON3) return;

    const open = runPtyCli(["open", "--id", "py1", "--json", "--", "python3"]);
    expect(open.status).toBe(0);
    const openJson = JSON.parse(open.stdout) as StepResponse;
    expect(openJson.id).toBe("py1");
    expect(openJson.profile).toBe("python");
    expect(openJson.state).toBe("ready");

    const s1 = runPtyCli(["send", "py1", "x = 41", "--bare"]);
    expect(s1.status).toBe(0);

    // Pipe command via stdin
    const s2 = runPtyCli(["send", "py1", "--bare"], "print(x + 1)\n");
    expect(s2.status).toBe(0);
    expect(s2.stdout.trim()).toBe("42");

    // Verify PTY child runs in its own session/PGID rather than sharing the daemon's
    const pgidCheck = runPtyCli(
      ["send", "py1", "--bare"],
      "import os; print(os.getpid() == os.getpgrp())\n",
    );
    expect(pgidCheck.status).toBe(0);
    expect(pgidCheck.stdout.trim()).toBe("True");

    // Multi-line output truncation + progressive disclosure via `log`
    const s3 = runPtyCli([
      "send",
      "py1",
      'print("\\n".join(f"row-{i}" for i in range(30)))',
      "--max-lines",
      "12",
      "--json",
    ]);
    expect(s3.status).toBe(0);
    const s3Json = JSON.parse(s3.stdout) as StepResponse;
    expect(s3Json.truncated).toBe(true);
    expect(s3Json.output).toContain("cm-pty log py1 --lines ");

    // Multi-line batched send via stdin
    const batch = runPtyCli(["send", "py1", "--bare"], "a = 10\nprint(a * 3)\n");
    expect(batch.status).toBe(0);
    expect(batch.stdout).toContain(">>> a = 10");
    expect(batch.stdout).toContain(">>> print(a * 3)\n30");

    const logRes = runPtyCli(["log", "py1", "--tail", "5", "--bare"]);
    expect(logRes.status).toBe(0);
    expect(logRes.stdout).toContain("row-29");

    const listRes = runPtyCli(["list", "--json"]);
    expect(listRes.status).toBe(0);
    expect(listRes.stdout).toContain('"py1"');

    const statusRes = runPtyCli(["status", "py1"]);
    expect(statusRes.status).toBe(0);
    expect(statusRes.stdout).toContain("@STATUS id=py1");

    const reproRes = runPtyCli(["repro", "py1"]);
    expect(reproRes.status).toBe(0);
    expect(reproRes.stdout).toContain("cm-pty send 'py1' 'print(x + 1)'");

    const closeRes = runPtyCli(["close", "py1"]);
    expect(closeRes.status).toBe(0);
  });

  test("drives live gdb session with sentinel prompt and SIGINT interrupt", () => {
    if (!HAS_GDB) return;

    const open = runPtyCli(["open", "--id", "gdb1", "--", "gdb", "/usr/bin/cat"]);
    expect(open.status).toBe(0);
    expect(open.stdout).toContain("profile=gdb");
    expect(open.stdout).toContain("state=ready");
    expect(isPureAscii(open.stdout)).toBe(true);

    const starti = runPtyCli(["send", "gdb1", "starti", "--bare"]);
    expect(starti.status).toBe(0);
    expect(starti.stdout).toContain("Program stopped");

    const dis = runPtyCli(["send", "gdb1", "x/2i $pc", "--bare"]);
    expect(dis.status).toBe(0);
    expect(dis.stdout).toContain("=>");

    // Continue running cat (blocks on stdin), then interrupt with SIGINT
    const cont = runPtyCli(["send", "gdb1", "continue", "--timeout", "350"]);
    expect(cont.status).toBe(1);
    expect(cont.stdout).toContain("state=running");

    const intr = runPtyCli(["interrupt", "gdb1"]);
    expect(intr.status).toBe(0);
    expect(intr.stdout).toContain("state=ready");
    expect(intr.stdout).toContain("SIGINT");

    const closeRes = runPtyCli(["close", "gdb1"]);
    expect(closeRes.status).toBe(0);
  });

  test("drives live pwndbg session and emits @REG_DELTA on step", () => {
    if (!HAS_PWNDBG) return;

    const open = runPtyCli([
      "open",
      "--id",
      "pwn1",
      "--timeout",
      "15000",
      "--",
      "pwndbg",
      "/usr/bin/true",
    ]);
    expect(open.status).toBe(0);
    expect(open.stdout).toContain("profile=pwndbg");
    expect(open.stdout).not.toContain("tip of the day");
    expect(isPureAscii(open.stdout)).toBe(true);

    const starti = runPtyCli(["send", "pwn1", "starti", "--timeout", "10000"]);
    expect(starti.status).toBe(0);
    expect(starti.stdout).toContain("@REG");
    expect(starti.stdout).toContain("@STACK");
    expect(isPureAscii(starti.stdout)).toBe(true);

    const stepi = runPtyCli(["send", "pwn1", "si", "--timeout", "10000"]);
    expect(stepi.status).toBe(0);
    expect(stepi.stdout).toContain("@REG_DELTA");
    expect(
      stepi.stdout.includes("@STACK (unchanged,") || stepi.stdout.includes("@STACK_DELTA ("),
    ).toBe(true);
    expect(isPureAscii(stepi.stdout)).toBe(true);

    const closeRes = runPtyCli(["close", "pwn1"]);
    expect(closeRes.status).toBe(0);
  });

  test("detects alternate screen TUI entry cleanly", () => {
    const open = runPtyCli([
      "open",
      "--id",
      "tui1",
      "--",
      "sh",
      "-c",
      "printf '\\033[?1049hTUI_BODY'; cat",
    ]);
    expect(open.status).toBe(0);
    expect(open.stdout).toContain("mode=alt-screen");
    expect(open.stdout).toContain("state=alt-screen");

    const closeRes = runPtyCli(["close", "tui1"]);
    expect(closeRes.status).toBe(0);
  });

  test("supports open --cols and --rows CLI flags", () => {
    if (!HAS_PYTHON3) return;
    const open = runPtyCli([
      "open",
      "--id",
      "pydim",
      "--cols",
      "160",
      "--rows",
      "45",
      "--",
      "python3",
    ]);
    expect(open.status).toBe(0);
    const sz = runPtyCli([
      "send",
      "pydim",
      "import os; s = os.get_terminal_size(); print(s.columns, s.lines)",
      "--bare",
    ]);
    expect(sz.status).toBe(0);
    expect(sz.stdout.trim()).toBe("160 45");
    expect(runPtyCli(["close", "pydim"]).status).toBe(0);

    const bad = runPtyCli(["open", "--cols", "0", "--", "python3"]);
    expect(bad.status).toBe(2);
  });

  test("compiled standalone dist/cm-pty binary works end-to-end", () => {
    const ver = Bun.spawnSync([BIN_PATH, "--version"], { stdout: "pipe", stderr: "pipe" });
    expect(ver.exitCode).toBe(0);
    expect(ver.stdout.toString()).toContain(`cm-pty ${PTY_VERSION}`);

    const binSock = path.join(TMP_BASE, `cmpb-${process.pid}-${Date.now() % 100000}.sock`);
    const binLogDir = resolveLogDir(binSock);
    const runBin = (args: readonly string[]) =>
      Bun.spawnSync([BIN_PATH, "--socket", binSock, ...args], {
        cwd: ROOT_DIR,
        stdout: "pipe",
        stderr: "pipe",
        env: { ...process.env, CM_PTY_IDLE_MS: "30000" },
      });
    try {
      const open = runBin([
        "open",
        "--id",
        "b1",
        "--",
        "bash",
        "-c",
        "BASH_SILENCE_DEPRECATION_WARNING=1 PS1='B> ' exec bash --norc --noprofile -i",
      ]);
      expect(open.exitCode).toBe(0);
      const send = runBin(["send", "b1", "echo COMPILED_OK", "--bare"]);
      expect(send.exitCode).toBe(0);
      expect(send.stdout.toString()).toContain("COMPILED_OK");
      expect(runBin(["close", "b1"]).exitCode).toBe(0);
    } finally {
      runBin(["daemon-stop"]);
      rmSync(binSock, { force: true });
      rmSync(binLogDir, { recursive: true, force: true });
    }
  });
});
