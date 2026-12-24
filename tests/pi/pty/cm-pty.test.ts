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
  resolveCmPtyMaxTimeoutMs,
} from "../../../integrations/pi/codemode/src/pty/core.ts";
import { resolveProfile } from "../../../src/pty/profiles.ts";
import {
  clampStepTimeoutMs,
  DEFAULT_STEP_TIMEOUT_MS,
  MAX_STEP_TIMEOUT_MS,
  resolveMaxStepTimeoutMs,
} from "../../../src/pty/protocol.ts";
import { PtySession } from "../../../src/pty/session/session.ts";
import { resolveReadWaitOpts, resolveStepTimeoutMs } from "../../../src/pty/session/steps.ts";

describe("REQ-TIME-003: cm_pty step timeout defaults & ceiling", () => {
  test("decouples daily 300s ceiling from optional eval cap and preserves profile/read defaults", () => {
    const prevMax = process.env.CM_PTY_MAX_TIMEOUT_MS;
    delete process.env.CM_PTY_MAX_TIMEOUT_MS;
    try {
      expect(CM_PTY_DEFAULT_TIMEOUT_MS).toBe(15_000);
      expect(CM_PTY_MAX_TIMEOUT_MS).toBe(300_000);
      expect(DEFAULT_STEP_TIMEOUT_MS).toBe(15_000);
      expect(MAX_STEP_TIMEOUT_MS).toBe(300_000);

      expect(clampCmPtyTimeoutMs(undefined)).toBe(15_000);
      expect(clampCmPtyTimeoutMs(0)).toBe(15_000);
      expect(clampCmPtyTimeoutMs(500)).toBe(500);
      expect(clampCmPtyTimeoutMs(60_000)).toBe(60_000);
      expect(clampCmPtyTimeoutMs(90_000)).toBe(90_000);
      expect(clampCmPtyTimeoutMs(500_000)).toBe(300_000);
      expect(clampStepTimeoutMs(undefined, 15_000)).toBe(15_000);
      expect(clampStepTimeoutMs(60_000, 15_000)).toBe(60_000);
      expect(clampStepTimeoutMs(500_000, 15_000)).toBe(300_000);
      expect(clampStepTimeoutMs(250, 15_000)).toBe(250);

      const openDef = buildDaemonPayload({ action: "open", argv: ["python3"] }, "/tmp");
      expect(openDef.ok).toBe(true);
      if (openDef.ok) expect(openDef.payload.timeoutMs).toBeUndefined();

      const openPass = buildDaemonPayload(
        { action: "open", argv: ["python3"], timeoutMs: 60_000 },
        "/tmp",
      );
      expect(openPass.ok).toBe(true);
      if (openPass.ok) expect(openPass.payload.timeoutMs).toBe(60_000);

      const sendDef = buildDaemonPayload({ action: "send", id: "s1", command: "1+1" }, "/tmp");
      expect(sendDef.ok).toBe(true);
      if (sendDef.ok) expect(sendDef.payload.timeoutMs).toBeUndefined();

      const sendPass = buildDaemonPayload(
        { action: "send", id: "s1", command: "1+1", timeoutMs: 90_000 },
        "/tmp",
      );
      expect(sendPass.ok).toBe(true);
      if (sendPass.ok) expect(sendPass.payload.timeoutMs).toBe(90_000);

      const keyCap = buildDaemonPayload(
        { action: "key", id: "s1", keys: ["Enter"], timeoutMs: 500_000 },
        "/tmp",
      );
      expect(keyCap.ok).toBe(true);
      if (keyCap.ok) expect(keyCap.payload.timeoutMs).toBe(300_000);

      const readDef = buildDaemonPayload({ action: "read", id: "s1" }, "/tmp");
      expect(readDef.ok).toBe(true);
      if (readDef.ok) expect(readDef.payload.timeoutMs).toBeUndefined();

      const readCap = buildDaemonPayload({ action: "read", id: "s1", timeoutMs: 60_000 }, "/tmp");
      expect(readCap.ok).toBe(true);
      if (readCap.ok) expect(readCap.payload.timeoutMs).toBe(60_000);

      expect(resolveReadWaitOpts({}, 120).waitMs).toBe(300);
      expect(resolveReadWaitOpts({ expect: "READY" }, 120).waitMs).toBe(15_000);
      expect(resolveStepTimeoutMs(undefined, 10_000)).toBe(10_000);

      expect(resolveCmPtyMaxTimeoutMs("30000")).toBe(30_000);
      expect(clampCmPtyTimeoutMs(60_000, resolveCmPtyMaxTimeoutMs("30000"))).toBe(30_000);
      expect(resolveMaxStepTimeoutMs({ CM_PTY_MAX_TIMEOUT_MS: "30000" })).toBe(30_000);
      expect(
        clampStepTimeoutMs(
          60_000,
          15_000,
          resolveMaxStepTimeoutMs({ CM_PTY_MAX_TIMEOUT_MS: "30000" }),
        ),
      ).toBe(30_000);
    } finally {
      if (prevMax === undefined) delete process.env.CM_PTY_MAX_TIMEOUT_MS;
      else process.env.CM_PTY_MAX_TIMEOUT_MS = prevMax;
    }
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

  test("normalizes single-integer lines N to 1-N on screen/log and rejects invalid ranges", () => {
    for (const action of ["screen", "log"] as const) {
      for (const lines of [40, "40", "1-40"] as const) {
        const res = buildDaemonPayload({ action, id: "s1", lines }, "/tmp");
        expect(res.ok, `${action} lines=${String(lines)}`).toBe(true);
        if (res.ok) {
          expect(res.payload.startLine).toBe(1);
          expect(res.payload.endLine).toBe(40);
        }
      }
      for (const bad of [0, -5, "0", "10-5", "abc"] as const) {
        const res = buildDaemonPayload({ action, id: "s1", lines: bad }, "/tmp");
        expect(res.ok, `${action} bad lines=${String(bad)}`).toBe(false);
      }
    }
  });
});
