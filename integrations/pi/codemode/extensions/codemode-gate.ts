import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { CmPiClient, resolveBinary } from "../src/gate/client.ts";
import {
  CodemodeExemptionTracker,
  createGateToolCallHandler,
  createGateToolResultHandler,
} from "../src/gate/handlers.ts";
import { PolicyController } from "../src/gate/policy.ts";
import { buildGateSection } from "../src/gate/prompt.ts";
import { PtySocketClient } from "../src/pty/socket-client.ts";
import { registerCmPtyTool } from "../src/pty/tool.ts";
import { PtyStepCache, SessionToolRouter } from "../src/router/router.ts";

export default function codemodeGateExtension(pi: ExtensionAPI): void {
  pi.registerFlag("cm-ro", {
    description: "Comma-separated @RO path globs (default: none, all @RW)",
    type: "string",
    default: "",
  });
  pi.registerFlag("cm-ro-tddmc", {
    description: "Enable tddmathcheck scope --json @RO enforcement",
    type: "boolean",
    default: false,
  });
  pi.registerFlag("cm-ro-exec", {
    description:
      "Executable @RO verifier command receiving target path (exit 0 = @RW, non-zero = @RO)",
    type: "string",
    default: "",
  });
  pi.registerFlag("cm-tool-gate", {
    description: "Tool priority gate mode: soft|strict|off (default: soft)",
    type: "string",
    default: "soft",
  });
  pi.registerFlag("cm-forbid-shell", {
    description: "Forbid raw shell invocation inside codemode scripts (E105)",
    type: "boolean",
    default: false,
  });
  pi.registerFlag("cm-available-tools", {
    description:
      "Comma-separated tools available in target env (unset = probe host; 'none' = empty set)",
    type: "string",
    default: "",
  });
  pi.registerFlag("cm-net-gate", {
    description:
      "Offline network gate mode for air-gapped evals: off|on (default: off, or CM_NET_GATE=on)",
    type: "string",
    default: "",
  });
  pi.registerFlag("cm-autofix", {
    description: "Automatic safe rewrite mode: on|off (default: on, or CM_AUTOFIX=off)",
    type: "string",
    default: "",
  });

  const ptyPath = resolveBinary("cm-pty", "CM_PTY_BIN");
  const ptyClient = ptyPath !== null ? new PtySocketClient(ptyPath) : null;
  const ptyStepCache = new PtyStepCache();
  if (ptyClient !== null) {
    registerCmPtyTool(pi, ptyClient, ptyStepCache);
  }

  const client = new CmPiClient();
  const policyCtrl = new PolicyController(pi);
  const router = new SessionToolRouter();
  const exemptions = new CodemodeExemptionTracker();

  pi.on("session_start", (_event, ctx) => {
    policyCtrl.restoreFromBranch(ctx);
    router.reset();
    ptyStepCache.clear();
    exemptions.clear();
  });

  pi.on("session_shutdown", () => {
    exemptions.clear();
    client.close();
    ptyClient?.close();
  });

  pi.on("before_agent_start", (event) => {
    ptyStepCache.clear();
    event.systemPromptOptions.sections.codemode_gate = buildGateSection({
      hasPty: ptyPath !== null,
      hasRo: policyCtrl.hasRoConstraint(),
      toolGate: policyCtrl.current.toolGate,
      availableTools: policyCtrl.current.availableTools,
    });
  });

  pi.on(
    "tool_call",
    createGateToolCallHandler({ pi, client, policyCtrl, router, exemptions, ptyStepCache }),
  );
  pi.on("tool_result", createGateToolResultHandler(router, exemptions));

  policyCtrl.registerCmRoCommand();
}
