import type {
  ExtensionAPI,
  ExtensionContext,
  ToolCallEvent,
  ToolResultEvent,
} from "@earendil-works/pi-coding-agent";
import {
  checkBashShouldUsePty,
  formatRouteJsonl,
  type PtyStepCache,
  type SessionToolRouter,
} from "../router/router.ts";
import { type CmPiClient, type PiHookRewrite, reconstructRewriteFromFixes } from "./client.ts";
import { checkOfflineNetGate, isOfflineNetGateEnabled } from "./net.ts";
import type { PolicyController } from "./policy.ts";

const MAX_TRACKED_CODEMODE_CALLS = 64;
const BASH_KEYS = ["command", "cmd", "CommandLine"] as const;
const CODEMODE_KEYS = ["code", "script"] as const;
const PATH_KEYS = ["path", "filePath", "Path"] as const;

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

function resolveSingleActiveKey(
  input: Record<string, unknown> | undefined,
  keys: readonly string[],
):
  | { readonly ok: true; readonly key: string; readonly value: string }
  | { readonly ok: false; readonly reason: string } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, reason: "tool input must be an object" };
  }
  const present = keys.filter((k) => input[k] !== undefined);
  if (present.length === 0) {
    return { ok: false, reason: `missing active input key (${keys.join("|")})` };
  }
  if (present.length > 1) {
    return { ok: false, reason: `conflicting active input keys: ${present.join(",")}` };
  }
  const key = present[0] ?? "";
  const val = input[key];
  if (typeof val !== "string" || val.trim().length === 0) {
    return { ok: false, reason: `input.${key} must be a non-empty string` };
  }
  return { ok: true, key, value: val };
}

export function applyInPlaceMutation(
  targetInput: Record<string, unknown>,
  activeKey: string,
  rewrite: PiHookRewrite | undefined,
  toolName?: string,
):
  | { readonly ok: true; readonly committed: boolean }
  | { readonly ok: false; readonly reason: string } {
  if (rewrite === undefined) return { ok: true, committed: false };
  if (rewrite.key !== activeKey) {
    return { ok: false, reason: `rewrite key '${rewrite.key}' != active key '${activeKey}'` };
  }
  if (typeof rewrite.value !== "string" || rewrite.value.length === 0) {
    return { ok: false, reason: "rewrite value must be a non-empty string" };
  }
  if (!Array.isArray(rewrite.fixes) || rewrite.fixes.length === 0) {
    return { ok: false, reason: "rewrite missing non-empty fixes list" };
  }
  const orig = targetInput[activeKey];
  if (typeof orig !== "string") {
    return { ok: false, reason: `active input '${activeKey}' is not a string` };
  }
  if (rewrite.value === orig) {
    return { ok: false, reason: "rewrite value unchanged from original input" };
  }
  const inferredTool =
    toolName ?? (activeKey === "code" || activeKey === "script" ? "codemode" : "bash");
  const rebuilt = reconstructRewriteFromFixes(inferredTool, orig, rewrite.fixes);
  if (!rebuilt.ok) return { ok: false, reason: rebuilt.reason };
  if (rebuilt.value !== rewrite.value) {
    return { ok: false, reason: "rewrite patches do not reconstruct rewrite.value" };
  }
  targetInput[activeKey] = rewrite.value;
  return { ok: true, committed: true };
}

export interface GateHandlerDeps {
  readonly pi: ExtensionAPI;
  readonly client: CmPiClient;
  readonly policyCtrl: PolicyController;
  readonly router: SessionToolRouter;
  readonly exemptions: CodemodeExemptionTracker;
  readonly ptyStepCache?: PtyStepCache;
}

export function createGateToolCallHandler(deps: GateHandlerDeps) {
  const { pi, client, policyCtrl, router, exemptions, ptyStepCache } = deps;

  return async (event: ToolCallEvent, ctx: ExtensionContext) => {
    const toolName = event.toolName;
    if (toolName === "cm_pty") {
      if (event.input?.action === "open") {
        router.notePtyOpen();
      }
      return undefined;
    }
    ptyStepCache?.clear();
    if (
      toolName !== "codemode" &&
      toolName !== "bash" &&
      toolName !== "write" &&
      toolName !== "edit"
    ) {
      return undefined;
    }
    const inputObj = event.input as Record<string, unknown>;
    if (toolName === "write" || toolName === "edit") {
      const pathCheck = resolveSingleActiveKey(inputObj, PATH_KEYS);
      if (!pathCheck.ok) {
        return {
          block: true,
          reason: JSON.stringify({
            blocked: true,
            code: "HOOK_INTERNAL",
            reason: pathCheck.reason,
          }),
        };
      }
      if (!policyCtrl.hasRoConstraint()) {
        return undefined;
      }
    }
    const netGateOn = isOfflineNetGateEnabled(process.env.CM_NET_GATE, pi.getFlag("cm-net-gate"));
    const netLocalMirror = process.env.CM_OFFLINE_LOCAL_MIRROR === "1";

    let activeKey = "";
    let activeVal = "";
    if (toolName === "bash" || toolName === "codemode") {
      const checked = resolveSingleActiveKey(
        inputObj,
        toolName === "bash" ? BASH_KEYS : CODEMODE_KEYS,
      );
      if (!checked.ok) {
        return {
          block: true,
          reason: JSON.stringify({ blocked: true, code: "HOOK_INTERNAL", reason: checked.reason }),
        };
      }
      activeKey = checked.key;
      activeVal = checked.value;
    }

    if (toolName === "bash" && netGateOn) {
      const netBlock = checkOfflineNetGate(activeVal, { localMirror: netLocalMirror });
      if (netBlock !== null) {
        if (ctx.hasUI) ctx.ui.notify(`cm gate blocked bash [${netBlock.code}]`, "warning");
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
      input: inputObj,
      ...(event.parentToolCallId !== undefined ? { parentToolCallId: event.parentToolCallId } : {}),
      policy:
        parentExempt !== undefined
          ? { ...baseHookPolicy, exemptCodes: parentExempt }
          : baseHookPolicy,
    });
    if (decision.decision !== "allow") {
      let reason = decision.reason;
      if (toolName === "codemode" && /\btools\.(?:write|edit)\s*\(/.test(activeVal)) {
        reason = `${reason}\n${JSON.stringify({
          blocked: true,
          note: "script aborted before execution; prior tools.write/edit did not run",
        })}`;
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

    // Transactional staging: validate rewrite, net-gate, and PTY route on a copy before committing
    const stagedInput: Record<string, unknown> = { ...inputObj };
    const stagedMut =
      toolName === "bash" || toolName === "codemode"
        ? applyInPlaceMutation(stagedInput, activeKey, decision.rewrite, toolName)
        : ({ ok: true, committed: false } as const);
    if (!stagedMut.ok) {
      return {
        block: true,
        reason: JSON.stringify({ blocked: true, code: "HOOK_INTERNAL", reason: stagedMut.reason }),
      };
    }

    const finalVal =
      toolName === "bash" || toolName === "codemode"
        ? String(stagedInput[activeKey] ?? activeVal)
        : activeVal;

    if (toolName === "bash") {
      if (netGateOn && stagedMut.committed) {
        const netBlock = checkOfflineNetGate(finalVal, { localMirror: netLocalMirror });
        if (netBlock !== null) {
          return { block: true, reason: JSON.stringify(netBlock) };
        }
      }
      const route = checkBashShouldUsePty(finalVal);
      if (route !== null) {
        if (ctx.hasUI) ctx.ui.notify(`cm routed bash [${route.code}]`, "warning");
        return { block: true, reason: formatRouteJsonl(route) };
      }
    }

    // All validations succeeded: commit input & exemption state transactionally
    if (stagedMut.committed) {
      if (inputObj[activeKey] !== activeVal) {
        return {
          block: true,
          reason: JSON.stringify({
            blocked: true,
            code: "HOOK_INTERNAL",
            reason: "input mutated concurrently before commit",
          }),
        };
      }
      inputObj[activeKey] = finalVal;
    }
    if (
      toolName === "codemode" &&
      decision.exemptCodes !== undefined &&
      decision.exemptCodes.length > 0 &&
      typeof event.toolCallId === "string"
    ) {
      exemptions.remember(event.toolCallId, decision.exemptCodes);
    }
    if (toolName === "bash" && finalVal.length > 0) {
      router.rememberBashCall(event.toolCallId, finalVal);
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
