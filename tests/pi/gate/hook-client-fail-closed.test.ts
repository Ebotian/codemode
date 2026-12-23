import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
  ToolCallEvent,
} from "@earendil-works/pi-coding-agent";
import {
  CmPiClient,
  parseWireDecision,
} from "../../../integrations/pi/codemode/src/gate/client.ts";
import {
  CodemodeExemptionTracker,
  createGateToolCallHandler,
} from "../../../integrations/pi/codemode/src/gate/handlers.ts";
import { PolicyController } from "../../../integrations/pi/codemode/src/gate/policy.ts";
import { SessionToolRouter } from "../../../integrations/pi/codemode/src/router/router.ts";
import { resolveTmpBase } from "../../../scripts/verify/pi/env.ts";

const DIST_CM = path.resolve(import.meta.dir, "../../../dist/cm");
const SCRATCH = resolveTmpBase();

function makeFakePi(): ExtensionAPI {
  return {
    getFlag: () => undefined,
    registerCommand: () => undefined,
    registerFlag: () => undefined,
    appendEntry: () => undefined,
    on: () => undefined,
  } as unknown as ExtensionAPI;
}

function makeFakeCtx(cwd: string): ExtensionContext {
  return {
    cwd,
    hasUI: false,
    ui: { notify: () => undefined },
    sessionManager: { getBranch: () => [] },
  } as unknown as ExtensionContext;
}

describe("REQ-HOOK-003: client fail-closed IPC, <=1ms bad-line cleanup & per-ChildProcess isolation", () => {
  test("rejects malformed/missing-id/invalid-decision/invalid-rewrite lines", () => {
    for (const bad of [
      "",
      "   ",
      "not-json",
      "[]",
      JSON.stringify({ decision: "allow" }),
      JSON.stringify({ id: 1, decision: "maybe" }),
      JSON.stringify({ id: 1, decision: "deny", reason: "" }),
      JSON.stringify({ id: 1, decision: "allow", exemptCodes: ["W203", 3] }),
      JSON.stringify({
        id: 1,
        decision: "allow",
        rewrite: { key: "command", value: "x", fixes: [] },
      }),
      JSON.stringify({
        id: 1,
        decision: "allow",
        rewrite: {
          key: "command",
          value: "x",
          fixes: [{ code: "E106", startOffset: -1, endOffset: 1, before: "a", after: "x" }],
        },
      }),
      JSON.stringify({
        id: 1,
        decision: "allow",
        rewrite: {
          key: "command",
          value: "x",
          fixes: [{ code: "E106", startOffset: 3, endOffset: 1, before: "a", after: "x" }],
        },
      }),
    ]) {
      expect(parseWireDecision(bad).ok, bad).toBe(false);
    }
  });

  test("missing binary and immediate /usr/bin/false exit fail closed within <= 50ms e2e", async () => {
    const missing = new CmPiClient(null);
    const d1 = await missing.evaluate({
      cwd: process.cwd(),
      toolName: "bash",
      input: { command: "ls" },
      policy: { autofix: "on" },
    });
    expect(d1.decision).toBe("deny");
    if (d1.decision === "deny") expect(d1.reason).toContain("HOOK_INTERNAL");

    const dead = new CmPiClient("/usr/bin/false");
    const t0 = performance.now();
    const d2 = await dead.evaluate({
      cwd: process.cwd(),
      toolName: "bash",
      input: { command: "ls" },
      policy: { autofix: "on" },
    });
    const elapsed = performance.now() - t0;
    expect(d2.decision).toBe("deny");
    if (d2.decision === "deny") expect(d2.reason).toContain("HOOK_INTERNAL");
    expect(elapsed).toBeLessThanOrEqual(50.0);
    dead.close();
  });

  test("bad stdout line flushes pending deny in <= 1.0ms with zero input mutation", async () => {
    const dir = mkdtempSync(path.join(SCRATCH, "hook-cli-bad-"));
    const scriptPath = path.join(dir, "bad-server.sh");
    writeFileSync(scriptPath, "#!/bin/sh\nprintf 'not-valid-json\\n'\nexec cat >/dev/null\n", {
      mode: 0o755,
    });
    const client = new CmPiClient(DIST_CM);
    const router = new SessionToolRouter();
    const exemptions = new CodemodeExemptionTracker();
    const handler = createGateToolCallHandler({
      pi: makeFakePi(),
      client,
      policyCtrl: new PolicyController(makeFakePi()),
      router,
      exemptions,
    });
    try {
      const p1 = client.evaluate({
        cwd: dir,
        toolName: "bash",
        input: { command: "echo hi" },
        policy: { autofix: "on" },
      });
      const t0 = performance.now();
      client.injectLineForTest("{corrupt");
      const elapsed = performance.now() - t0;
      const d = await p1;
      expect(elapsed).toBeLessThanOrEqual(1.0);
      expect(d.decision).toBe("deny");
      if (d.decision === "deny") expect(d.reason).toContain("HOOK_INTERNAL");

      // After evicted dead process, a fresh request succeeds (isolated ChildSession)
      const fresh = await client.evaluate({
        cwd: dir,
        toolName: "bash",
        input: { command: "echo recovered" },
        policy: { autofix: "on" },
      });
      expect(fresh.decision).toBe("allow");

      // Fault on handler leaves event.input untouched
      const evInput: Record<string, unknown> = { command: "g++ a.cpp | head -5" };
      const faultHandler = createGateToolCallHandler({
        pi: makeFakePi(),
        client: new CmPiClient(null),
        policyCtrl: new PolicyController(makeFakePi()),
        router: new SessionToolRouter(),
        exemptions: new CodemodeExemptionTracker(),
      });
      const blocked = await faultHandler(
        { toolName: "bash", toolCallId: "f1", input: evInput } as unknown as ToolCallEvent,
        makeFakeCtx(dir),
      );
      expect(blocked?.block).toBe(true);
      expect(evInput.command).toBe("g++ a.cpp | head -5");
      void handler;
    } finally {
      client.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("rejects blank line, duplicate/unknown id, wrong rewrite key, and rewrite under autofix=off", async () => {
    const dir = mkdtempSync(path.join(SCRATCH, "hook-cli-snap-"));
    const client = new CmPiClient(DIST_CM);
    try {
      const pBlank = client.evaluate({
        cwd: dir,
        toolName: "bash",
        input: { command: "echo hi" },
        policy: { autofix: "on" },
      });
      const t0 = performance.now();
      client.injectLineForTest("");
      const blankElapsed = performance.now() - t0;
      const blankDec = await pBlank;
      expect(blankElapsed).toBeLessThanOrEqual(1.0);
      expect(blankDec.decision).toBe("deny");

      // Unknown id fails closed
      const pUnk = client.evaluate({
        cwd: dir,
        toolName: "bash",
        input: { command: "echo hi" },
        policy: { autofix: "on" },
      });
      client.injectLineForTest(JSON.stringify({ id: 99999, decision: "allow" }));
      expect((await pUnk).decision).toBe("deny");

      // Wrong rewrite key fails closed against RequestSnapshot
      const pKey = client.evaluate({
        cwd: dir,
        toolName: "bash",
        input: { command: "g++ a.cpp | head -5" },
        policy: { autofix: "on" },
      });
      client.injectLineForTest(
        JSON.stringify({
          id: 3,
          decision: "allow",
          rewrite: {
            key: "cmd",
            value: "set -o pipefail; g++ a.cpp | head -5",
            fixes: [
              {
                code: "E106",
                startOffset: 0,
                endOffset: 19,
                before: "g++ a.cpp | head -5",
                after: "set -o pipefail; g++ a.cpp | head -5",
              },
            ],
          },
        }),
      );
      expect((await pKey).decision).toBe("deny");

      // Rewrite emitted when autofix is "off" fails closed
      const pOff = client.evaluate({
        cwd: dir,
        toolName: "bash",
        input: { command: "g++ a.cpp | head -5" },
        policy: { autofix: "off" },
      });
      client.injectLineForTest(
        JSON.stringify({
          id: 4,
          decision: "allow",
          rewrite: {
            key: "command",
            value: "set -o pipefail; g++ a.cpp | head -5",
            fixes: [
              {
                code: "E106",
                startOffset: 0,
                endOffset: 19,
                before: "g++ a.cpp | head -5",
                after: "set -o pipefail; g++ a.cpp | head -5",
              },
            ],
          },
        }),
      );
      expect((await pOff).decision).toBe("deny");

      // Duplicate already-completed id fails closed
      const pDup = client.evaluate({
        cwd: dir,
        toolName: "bash",
        input: { command: "echo dup" },
        policy: { autofix: "on" },
      });
      client.injectLineForTest(JSON.stringify({ id: 1, decision: "allow" }));
      expect((await pDup).decision).toBe("deny");
    } finally {
      client.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
