import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
  ToolCallEvent,
} from "@earendil-works/pi-coding-agent";
import { CmPiClient } from "../../../integrations/pi/codemode/src/gate/client.ts";
import {
  CodemodeExemptionTracker,
  createGateToolCallHandler,
  createGateToolResultHandler,
} from "../../../integrations/pi/codemode/src/gate/handlers.ts";
import { PolicyController } from "../../../integrations/pi/codemode/src/gate/policy.ts";
import { SessionToolRouter } from "../../../integrations/pi/codemode/src/router/router.ts";
import { resolveTmpBase } from "../../../scripts/verify/pi/env.ts";
import { evaluatePiHookInput } from "../../../src/cli/hooks/pi/evaluate.ts";

const DIST_CM = path.resolve(import.meta.dir, "../../../dist/cm");
const SCRATCH = resolveTmpBase();

function makeFakePi(flags: Record<string, string | boolean>): ExtensionAPI {
  return {
    getFlag: (name: string) => flags[name],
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

describe("REQ-HOOK-001: policy.autofix defaults, transactional writeback, net/PTY & RPC quantiles", () => {
  test("stateless CLI defaults omitted autofix to 'off', Pi extension defaults to 'on'", () => {
    const dir = mkdtempSync(path.join(SCRATCH, "hook-af-def-"));
    try {
      const omitted = evaluatePiHookInput(
        JSON.stringify({
          cwd: dir,
          toolName: "bash",
          input: { command: "g++ a.cpp | head -5" },
        }),
      );
      expect(omitted.decision).toBe("deny");

      const offRes = evaluatePiHookInput(
        JSON.stringify({
          cwd: dir,
          toolName: "bash",
          input: { command: "g++ a.cpp | head -5" },
          policy: { autofix: "off" },
        }),
      );
      expect(offRes.decision).toBe("deny");

      const onRes = evaluatePiHookInput(
        JSON.stringify({
          cwd: dir,
          toolName: "bash",
          input: { command: "g++ a.cpp | head -5" },
          policy: { autofix: "on" },
        }),
      );
      expect(onRes.decision).toBe("allow");
      if (onRes.decision === "allow") {
        expect(onRes.rewrite?.key).toBe("command");
        expect(onRes.rewrite?.value).toBe("set -o pipefail; g++ a.cpp | head -5");
      }

      const piOn = new PolicyController(makeFakePi({}));
      expect(piOn.toHookPolicy().autofix).toBe("on");
      const piOff = new PolicyController(makeFakePi({ "cm-autofix": "off" }));
      expect(piOff.toHookPolicy().autofix).toBe("off");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("commits transactional single-key writeback across command/cmd/CommandLine and cleans exemptions", async () => {
    const dir = mkdtempSync(path.join(SCRATCH, "hook-af-tx-"));
    const client = new CmPiClient(DIST_CM);
    const router = new SessionToolRouter();
    const exemptions = new CodemodeExemptionTracker();
    const policyCtrl = new PolicyController(makeFakePi({ "cm-net-gate": "on" }));
    const onToolCall = createGateToolCallHandler({
      pi: makeFakePi({ "cm-net-gate": "on" }),
      client,
      policyCtrl,
      router,
      exemptions,
    });
    const onToolResult = createGateToolResultHandler(router, exemptions);
    const ctx = makeFakeCtx(dir);

    try {
      for (const activeKey of ["command", "cmd", "CommandLine"] as const) {
        const input: Record<string, unknown> = { [activeKey]: "g++ a.cpp | head -5" };
        const res = await onToolCall(
          { toolName: "bash", toolCallId: `tc-${activeKey}`, input } as unknown as ToolCallEvent,
          ctx,
        );
        expect(res).toBeUndefined();
        expect(input[activeKey]).toBe("set -o pipefail; g++ a.cpp | head -5");
      }

      // Offline net-gate covers CommandLine too
      const netInput: Record<string, unknown> = {
        CommandLine: "curl https://registry.npmjs.org/foo",
      };
      const netBlocked = await onToolCall(
        { toolName: "bash", toolCallId: "tc-net", input: netInput } as unknown as ToolCallEvent,
        ctx,
      );
      expect(netBlocked?.block).toBe(true);
      expect(netInput.CommandLine).toBe("curl https://registry.npmjs.org/foo");

      // Codemode exemption remembered then cleaned on tool_result
      const cmInput: Record<string, unknown> = {
        code: '// cm-allow[W204]: literal\nawait tools.bash({ command: "rg foo a.ts" });',
      };
      const cmAllow = await onToolCall(
        { toolName: "codemode", toolCallId: "cm-1", input: cmInput } as unknown as ToolCallEvent,
        ctx,
      );
      expect(cmAllow).toBeUndefined();
      expect(exemptions.resolveParent("cm-1/0", "cm-1")).toEqual(["W204"]);
      onToolResult({
        toolName: "codemode",
        toolCallId: "cm-1",
        content: [],
      } as unknown as Parameters<typeof onToolResult>[0]);
      expect(exemptions.resolveParent("cm-1/0", "cm-1")).toBeUndefined();

      // Warm persistent RPC quantiles (small <=64 KiB file tier & 16 MiB bounded scan tier)
      const smallPath = path.join(dir, "small.txt");
      writeFileSync(smallPath, "abc hello\n".repeat(6000), "utf8");
      const smallReq = {
        cwd: dir,
        toolName: "bash",
        input: { command: "grep -F -i abc small.txt" },
        policy: { autofix: "on" as const, availableTools: ["rg", "sd"] },
      };
      for (let i = 0; i < 25; i++) await client.evaluate(smallReq);
      const smallTimes: number[] = [];
      for (let i = 0; i < 120; i++) {
        const t0 = performance.now();
        const d = await client.evaluate(smallReq);
        smallTimes.push(performance.now() - t0);
        expect(d.decision).toBe("allow");
      }
      smallTimes.sort((a, b) => a - b);
      const smallP50 = smallTimes[Math.floor(smallTimes.length * 0.5)] ?? 0;
      const smallP99 = smallTimes[Math.floor(smallTimes.length * 0.99)] ?? 0;
      expect(smallP50).toBeLessThanOrEqual(0.25);
      expect(smallP99).toBeLessThanOrEqual(2.5);

      const largePath = path.join(dir, "large.txt");
      writeFileSync(largePath, `${"x".repeat(1023)}\n`.repeat(16384), "utf8");
      const largeReq = {
        cwd: dir,
        toolName: "bash",
        input: { command: "grep -F -i abc large.txt" },
        policy: { autofix: "on" as const, availableTools: ["rg", "sd"] },
      };
      for (let i = 0; i < 3; i++) await client.evaluate(largeReq);
      const largeTimes: number[] = [];
      for (let i = 0; i < 15; i++) {
        const t0 = performance.now();
        const d = await client.evaluate(largeReq);
        largeTimes.push(performance.now() - t0);
        expect(d.decision).toBe("allow");
      }
      largeTimes.sort((a, b) => a - b);
      const largeP99 = largeTimes[Math.floor(largeTimes.length * 0.99)] ?? 0;
      expect(largeP99).toBeLessThanOrEqual(8.0);
    } finally {
      client.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("preserves CLI/ENV autofix=off across restoreFromBranch and rejects invalid write/edit paths without @RO", async () => {
    const dir = mkdtempSync(path.join(SCRATCH, "hook-af-prec-"));
    const prevEnv = process.env.CM_AUTOFIX;
    try {
      const historyBranch = [
        {
          type: "custom",
          customType: "codemode-policy",
          data: { autofix: "on", readonlyGlobs: [], tddmathcheck: "off" },
        },
      ];
      const cliCtrl = new PolicyController(makeFakePi({ "cm-autofix": "off" }));
      cliCtrl.restoreFromBranch({
        cwd: dir,
        hasUI: false,
        ui: { notify: () => undefined },
        sessionManager: { getBranch: () => historyBranch },
      } as unknown as ExtensionContext);
      expect(cliCtrl.toHookPolicy().autofix).toBe("off");

      process.env.CM_AUTOFIX = "off";
      const envCtrl = new PolicyController(makeFakePi({}));
      envCtrl.restoreFromBranch({
        cwd: dir,
        hasUI: false,
        ui: { notify: () => undefined },
        sessionManager: { getBranch: () => historyBranch },
      } as unknown as ExtensionContext);
      expect(envCtrl.toHookPolicy().autofix).toBe("off");

      const client = new CmPiClient(DIST_CM);
      try {
        const handler = createGateToolCallHandler({
          pi: makeFakePi({}),
          client,
          policyCtrl: new PolicyController(makeFakePi({})),
          router: new SessionToolRouter(),
          exemptions: new CodemodeExemptionTracker(),
        });
        const badWrite = await handler(
          { toolName: "write", toolCallId: "w-bad", input: {} } as unknown as ToolCallEvent,
          makeFakeCtx(dir),
        );
        expect(badWrite?.block).toBe(true);
        const badEdit = await handler(
          {
            toolName: "edit",
            toolCallId: "e-bad",
            input: { path: "   " },
          } as unknown as ToolCallEvent,
          makeFakeCtx(dir),
        );
        expect(badEdit?.block).toBe(true);
      } finally {
        client.close();
      }
    } finally {
      if (prevEnv === undefined) delete process.env.CM_AUTOFIX;
      else process.env.CM_AUTOFIX = prevEnv;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
