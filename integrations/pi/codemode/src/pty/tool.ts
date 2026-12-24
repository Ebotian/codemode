import { defineTool, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { PtyStepCache } from "../router/router.ts";
import {
  ALLOWED_PARAMS_BY_ACTION,
  buildDaemonPayload,
  CM_PTY_DESCRIPTION,
  type CmPtyInput,
  type CmPtyStructured,
  executeCmPtyCore,
  normalizeDaemonResponse,
} from "./core.ts";
import { cmPtyOutputSchema, cmPtyParamsSchema } from "./schema.ts";
import type { PtySocketClient } from "./socket-client.ts";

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
        const serialized = JSON.stringify(res.structured);
        const projectionUtf8Bytes = Buffer.byteLength(serialized, "utf8");
        return {
          content: [{ type: "text" as const, text: serialized }],
          details: { ...res.structured, projectionUtf8Bytes },
          structuredContent: res.structured,
          ...(res.isError ? { isError: true } : {}),
        };
      },
    }),
  );
}
