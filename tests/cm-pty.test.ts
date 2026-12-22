import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildDaemonPayload,
  CM_PTY_DEFAULT_TIMEOUT_MS,
  CM_PTY_MAX_TIMEOUT_MS,
  clampCmPtyTimeoutMs,
  normalizeDaemonResponse,
} from "../integrations/pi/codemode/extensions/cm-pty-core.ts";
import { resolveProfile } from "../src/pty/profiles.ts";
import {
  clampStepTimeoutMs,
  DEFAULT_STEP_TIMEOUT_MS,
  MAX_STEP_TIMEOUT_MS,
} from "../src/pty/protocol.ts";
import { PtySession } from "../src/pty/session.ts";

describe("REQ-TIME-003: cm_pty step timeout defaults & ceiling", () => {
  test("clamps default timeoutMs=15000 and max timeoutMs=30000 in core and daemon protocol", () => {
    expect(CM_PTY_DEFAULT_TIMEOUT_MS).toBe(15_000);
    expect(CM_PTY_MAX_TIMEOUT_MS).toBe(30_000);
    expect(DEFAULT_STEP_TIMEOUT_MS).toBe(15_000);
    expect(MAX_STEP_TIMEOUT_MS).toBe(30_000);

    expect(clampCmPtyTimeoutMs(undefined)).toBe(15_000);
    expect(clampCmPtyTimeoutMs(0)).toBe(15_000);
    expect(clampCmPtyTimeoutMs(500)).toBe(500);
    expect(clampCmPtyTimeoutMs(60_000)).toBe(30_000);
    expect(clampStepTimeoutMs(undefined, 15_000)).toBe(15_000);
    expect(clampStepTimeoutMs(60_000, 15_000)).toBe(30_000);
    expect(clampStepTimeoutMs(250, 15_000)).toBe(250);

    const openDef = buildDaemonPayload({ action: "open", argv: ["python3"] }, "/tmp");
    expect(openDef.ok).toBe(true);
    if (openDef.ok) expect(openDef.payload.timeoutMs).toBe(15_000);

    const openCap = buildDaemonPayload(
      { action: "open", argv: ["python3"], timeoutMs: 60_000 },
      "/tmp",
    );
    expect(openCap.ok).toBe(true);
    if (openCap.ok) expect(openCap.payload.timeoutMs).toBe(30_000);

    const sendDef = buildDaemonPayload({ action: "send", id: "s1", command: "1+1" }, "/tmp");
    expect(sendDef.ok).toBe(true);
    if (sendDef.ok) expect(sendDef.payload.timeoutMs).toBe(15_000);

    const sendCap = buildDaemonPayload(
      { action: "send", id: "s1", command: "1+1", timeoutMs: 90_000 },
      "/tmp",
    );
    expect(sendCap.ok).toBe(true);
    if (sendCap.ok) expect(sendCap.payload.timeoutMs).toBe(30_000);

    const keyCap = buildDaemonPayload(
      { action: "key", id: "s1", keys: ["Enter"], timeoutMs: 60_000 },
      "/tmp",
    );
    expect(keyCap.ok).toBe(true);
    if (keyCap.ok) expect(keyCap.payload.timeoutMs).toBe(30_000);

    const readCap = buildDaemonPayload({ action: "read", id: "s1", timeoutMs: 60_000 }, "/tmp");
    expect(readCap.ok).toBe(true);
    if (readCap.ok) expect(readCap.payload.timeoutMs).toBe(30_000);
  });

  test("returns incremental buffered output with timedOut=true on step deadline expiry", async () => {
    const tmpBase = process.env.TMPDIR ?? os.tmpdir();
    const logDir = mkdtempSync(path.join(tmpBase, "cm-pty-timeout-"));
    const argv = [
      "sh",
      "-c",
      'printf "PARTIAL_LINE_1\\n"; exec python3 -c "import signal; signal.pause()"',
    ];
    const profile = resolveProfile("raw", argv);
    const session = new PtySession({
      id: "t1",
      profile,
      rawArgv: argv,
      cwd: logDir,
      logDir,
    });
    try {
      const step = await session.waitReady({ expect: "__NEVER_MATCH__", timeoutMs: 250 });
      expect(step.timedOut).toBe(true);
      expect(step.output).toContain("PARTIAL_LINE_1");

      const norm = normalizeDaemonResponse(
        "open",
        { ok: true, kind: "step", step },
        { action: "open", argv },
      );
      expect(norm.isError).toBe(true);
      expect(norm.structured.timedOut).toBe(true);
      expect(norm.structured.output).toContain("PARTIAL_LINE_1");
    } finally {
      await session.close();
      rmSync(logDir, { recursive: true, force: true });
    }
  });
});
