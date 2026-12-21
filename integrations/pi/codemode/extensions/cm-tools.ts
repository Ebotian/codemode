import { defineTool, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  ALLOWED_PARAMS_BY_ACTION,
  buildDaemonPayload,
  CM_PTY_DESCRIPTION,
  type CmPtyInput,
  type CmPtyStructured,
  executeCmPtyCore,
  normalizeDaemonResponse,
} from "./cm-pty-core.ts";
import { cmPtyOutputSchema, cmPtyParamsSchema } from "./cm-tools-schema.ts";
import type { PtySocketClient } from "./pty-socket-client.ts";
import { PtyStepCache } from "./tool-router.ts";

export {
  ALLOWED_PARAMS_BY_ACTION,
  buildDaemonPayload,
  CM_PTY_DESCRIPTION,
  type CmPtyInput,
  type CmPtyStructured,
  cmPtyOutputSchema,
  cmPtyParamsSchema,
  normalizeDaemonResponse,
};

export function registerCmPtyTool(
  pi: ExtensionAPI,
  ptyClient: PtySocketClient,
  stepCache?: PtyStepCache,
): void {
  const cache = stepCache ?? new PtyStepCache();
  pi.registerTool(
    defineTool({
      name: "cm_pty",
      label: "cm_pty",
      description: CM_PTY_DESCRIPTION,
      exposure: "codemode",
      parameters: cmPtyParamsSchema,
      outputSchema: cmPtyOutputSchema,
      async execute(_toolCallId, params, signal, _onUpdate, ctx) {
        const res = await executeCmPtyCore(params, ctx.cwd, ptyClient, cache, signal);
        return {
          content: [{ type: "text" as const, text: JSON.stringify(res.structured) }],
          details: res.structured,
          structuredContent: res.structured,
          ...(res.isError ? { isError: true } : {}),
        };
      },
    }),
  );
}
