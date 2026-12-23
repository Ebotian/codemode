import type {
  ExtensionAPI,
  ExtensionContext,
  ToolCallEvent,
  ToolResultEvent,
} from "@earendil-works/pi-coding-agent";
import {
  checkBashShouldUsePty,
  formatRouteJsonl,
  type SessionToolRouter,
} from "../router/router.ts";
import type { CmPiClient } from "./client.ts";
import { checkOfflineNetGate, isOfflineNetGateEnabled } from "./net.ts";
import type { PolicyController } from "./policy.ts";

const MAX_TRACKED_CODEMODE_CALLS = 64;

export function extractCodesFromReason(reason: string): string {
  const codes: string[] = [];
  for (const line of reason.split("\n")) {
    if (line.trim().length === 0) continue;
    try {
      const obj = JSON.parse(line) as { code?: unknown };
      if (typeof obj.code === "string" && !codes.includes(obj.code)) {
        codes.push(obj.code);
      }
    } catch (err) {
      void err;
    }
  }
  return codes.join(",");
}

export class CodemodeExemptionTracker {
  private readonly byCallId = new Map<string, readonly string[]>();

  public remember(toolCallId: string, codes: readonly string[]): void {
    if (codes.length === 0 || toolCallId.length === 0) return;
    if (this.byCallId.size >= MAX_TRACKED_CODEMODE_CALLS) {
      const oldest = this.byCallId.keys().next().value;
      if (oldest !== undefined) this.byCallId.delete(oldest);
    }
    this.byCallId.set(toolCallId, codes);
  }

  public resolveParent(
    toolCallId: string | undefined,
    parentToolCallId: string | undefined,
  ): readonly string[] | undefined {
    if (typeof parentToolCallId === "string" && parentToolCallId.length > 0) {
      const direct = this.byCallId.get(parentToolCallId);
      if (direct !== undefined) return direct;
    }
    if (typeof toolCallId === "string") {
      const slashIdx = toolCallId.indexOf("/");
      if (slashIdx > 0) {
        return this.byCallId.get(toolCallId.slice(0, slashIdx));
      }
    }
    return undefined;
  }

  public delete(toolCallId: string): void {
    this.byCallId.delete(toolCallId);
  }

  public clear(): void {
    this.byCallId.clear();
  }
}

export interface GateHandlerDeps {
  readonly pi: ExtensionAPI;
  readonly client: CmPiClient;
  readonly policyCtrl: PolicyController;
  readonly router: SessionToolRouter;
  readonly exemptions: CodemodeExemptionTracker;
}

export function createGateToolCallHandler(deps: GateHandlerDeps) {
  const { pi, client, policyCtrl, router, exemptions } = deps;

  return async (event: ToolCallEvent, ctx: ExtensionContext) => {
    const toolName = event.toolName;
    if (toolName === "cm_pty") {
      if (event.input?.action === "open") {
        router.notePtyOpen();
      }
      return undefined;
    }
    if (
      toolName !== "codemode" &&
      toolName !== "bash" &&
      toolName !== "write" &&
      toolName !== "edit"
    ) {
      return undefined;
    }
    if ((toolName === "write" || toolName === "edit") && !policyCtrl.hasRoConstraint()) {
      return undefined;
    }

    if (
      toolName === "bash" &&
      isOfflineNetGateEnabled(process.env.CM_NET_GATE, pi.getFlag("cm-net-gate"))
    ) {
      const rawCmd =
        typeof event.input?.command === "string"
          ? event.input.command
          : typeof event.input?.cmd === "string"
            ? event.input.cmd
            : "";
      const netBlock = checkOfflineNetGate(rawCmd, {
        localMirror: process.env.CM_OFFLINE_LOCAL_MIRROR === "1",
      });
      if (netBlock !== null) {
        if (ctx.hasUI) {
          ctx.ui.notify(`cm gate blocked bash [${netBlock.code}]`, "warning");
        }
        return { block: true, reason: JSON.stringify(netBlock) };
      }
    }

    const parentExempt =
      toolName === "bash"
        ? exemptions.resolveParent(event.toolCallId, event.parentToolCallId)
        : undefined;
    const baseHookPolicy = policyCtrl.toHookPolicy();
    const decision = await client.evaluate({
      cwd: ctx.cwd,
      toolName,
      input: event.input as Record<string, unknown>,
      ...(event.parentToolCallId !== undefined ? { parentToolCallId: event.parentToolCallId } : {}),
      policy:
        parentExempt !== undefined
          ? { ...baseHookPolicy, exemptCodes: parentExempt }
          : baseHookPolicy,
    });
    if (decision.decision !== "allow") {
      let reason = decision.reason;
      if (toolName === "codemode") {
        const rawCode =
          typeof event.input?.code === "string"
            ? event.input.code
            : typeof event.input?.script === "string"
              ? event.input.script
              : "";
        if (/\btools\.(?:write|edit)\s*\(/.test(rawCode)) {
          reason = `${reason}\n${JSON.stringify({
            blocked: true,
            note: "script aborted before execution; prior tools.write/edit did not run",
          })}`;
        }
      }
      if (ctx.hasUI) {
        const codes = extractCodesFromReason(reason);
        ctx.ui.notify(
          `cm gate blocked ${toolName}${codes.length > 0 ? ` [${codes}]` : ""}`,
          "warning",
        );
      }
      return { block: true, reason };
    }

    if (
      toolName === "codemode" &&
      decision.exemptCodes !== undefined &&
      decision.exemptCodes.length > 0 &&
      typeof event.toolCallId === "string"
    ) {
      exemptions.remember(event.toolCallId, decision.exemptCodes);
    }

    if (toolName === "bash") {
      const cmd =
        typeof event.input?.command === "string"
          ? event.input.command
          : typeof event.input?.cmd === "string"
            ? event.input.cmd
            : "";
      if (cmd.length > 0) {
        const route = checkBashShouldUsePty(cmd);
        if (route !== null) {
          if (ctx.hasUI) {
            ctx.ui.notify(`cm routed bash [${route.code}]`, "warning");
          }
          return { block: true, reason: formatRouteJsonl(route) };
        }
        router.rememberBashCall(event.toolCallId, cmd);
      }
    }

    return undefined;
  };
}

export function createGateToolResultHandler(
  router: SessionToolRouter,
  exemptions: CodemodeExemptionTracker,
) {
  return (event: ToolResultEvent) => {
    if (event.toolName === "codemode" && typeof event.toolCallId === "string") {
      exemptions.delete(event.toolCallId);
      return undefined;
    }
    if (event.toolName !== "bash") {
      return undefined;
    }
    const hint = router.takeBashResultHint(event.toolCallId);
    if (hint === null) {
      return undefined;
    }
    const hintLine = formatRouteJsonl(hint);
    const nextContent = [...event.content];
    let attached = false;
    for (let i = nextContent.length - 1; i >= 0; i -= 1) {
      const part = nextContent[i];
      if (part?.type === "text" && typeof part.text === "string") {
        nextContent[i] = { ...part, text: `${part.text}\n${hintLine}` };
        attached = true;
        break;
      }
    }
    if (!attached) {
      nextContent.push({ type: "text", text: hintLine });
    }
    const rawStructured = event.structuredContent as Record<string, unknown> | undefined;
    let nextStructured = rawStructured;
    if (
      rawStructured !== undefined &&
      typeof rawStructured.output === "string" &&
      !rawStructured.output.includes('"ROUTE_BATCH"')
    ) {
      nextStructured = {
        ...rawStructured,
        output: `${rawStructured.output}\n${hintLine}`,
      };
    }
    return {
      content: nextContent,
      ...(event.details !== undefined ? { details: event.details } : {}),
      ...(nextStructured !== undefined ? { structuredContent: nextStructured } : {}),
    };
  };
}
