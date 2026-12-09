import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { APP_VERSION } from "../src/version.ts";

const ROOT_DIR = path.resolve(import.meta.dir, "..");
const TEMP_DIRS: string[] = [];

function isPureAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) continue;
    if (code >= 0x20 && code <= 0x7e) continue;
    return false;
  }
  return true;
}

function runCm(args: readonly string[], cwd = ROOT_DIR) {
  const res = Bun.spawnSync(["bun", "run", path.join(ROOT_DIR, "src/cli.ts"), ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = res.stdout.toString();
  const stderr = res.stderr.toString();
  expect(isPureAscii(stdout)).toBe(true);
  expect(isPureAscii(stderr)).toBe(true);
  return { exitCode: res.exitCode, stdout, stderr };
}

afterAll(() => {
  for (const d of TEMP_DIRS) {
    rmSync(d, { recursive: true, force: true });
  }
});

describe("cm CLI contract", () => {
  test("supports --help, --version, --selftest, and explain with exit 0", () => {
    const help = runCm(["--help"]);
    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain("Usage:");

    const ver = runCm(["--version"]);
    expect(ver.exitCode).toBe(0);
    expect(ver.stdout).toContain(`cm ${APP_VERSION}`);
    expect(ver.stdout).toContain("driver sha256 ");

    const self = runCm(["--selftest"]);
    expect(self.exitCode).toBe(0);
    expect(self.stdout).toContain("selftest: ok");

    const exp = runCm(["explain", "E106"]);
    expect(exp.exitCode).toBe(0);
    expect(exp.stdout).toContain("E106 [shell]");
  });

  test("returns exit 2 on gate block and exit 0 on pass, with --json parity", () => {
    const blocked = runCm(["gate", "--", "sleep 5"]);
    expect(blocked.exitCode).toBe(2);
    expect(blocked.stderr).toContain("error[E101]:");
    expect(blocked.stderr).toContain("repro[E101]: cm gate -- 'sleep 5'");

    const jsonBlocked = runCm(["gate", "--json", "--", "sleep 5"]);
    expect(jsonBlocked.exitCode).toBe(2);
    const parsed = JSON.parse(jsonBlocked.stdout) as {
      ok: boolean;
      error_count: number;
      diagnostics: { code: string; repro: string }[];
    };
    expect(parsed.ok).toBe(false);
    expect(parsed.error_count).toBe(1);
    expect(parsed.diagnostics[0]?.code).toBe("E101");

    const ok = runCm(["gate", "--", "ls -la | head -5"]);
    expect(ok.exitCode).toBe(0);
  });

  test("returns exit 3 on usage or invalid config errors", () => {
    expect(runCm(["unknowncmd"]).exitCode).toBe(3);
    expect(runCm(["gate"]).exitCode).toBe(3);
    expect(runCm(["lint"]).exitCode).toBe(3);
    expect(runCm(["--only", "NOPE", "gate", "--", "ls"]).exitCode).toBe(3);

    const tmpBase = process.env.TMPDIR ?? os.tmpdir();
    const badDir = path.join(tmpBase, `cm-badcfg-${Date.now()}`);
    mkdirSync(badDir, { recursive: true });
    TEMP_DIRS.push(badDir);
    writeFileSync(path.join(badDir, "cm.config.json"), "{ invalid json", "utf8");
    const badCfg = runCm(["-C", badDir, "gate", "--", "ls"]);
    expect(badCfg.exitCode).toBe(3);
  });
});
