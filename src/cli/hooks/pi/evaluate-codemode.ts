import {
  type AppliedFixRecord,
  autofixCodemodeScript,
  R_MANUAL,
  R_SAFETY,
} from "../../../core/autofix/autofix.ts";
import type { BoundaryContext } from "../../../core/boundary.ts";
import type { ToolAvailabilityOverride } from "../../../core/config/tool-probe.ts";
import type { CmConfig } from "../../../core/config.ts";
import { evaluateCodemode } from "../../../core/engine.ts";
import { extractCodemodeAllowCodes } from "../../../core/pragma/codemode.ts";
import { formatBlockedJsonl } from "../common.ts";
import type { CachedReadonlyVerdict, CachedTddEntry } from "./boundary.ts";
import type { PiHookPolicy } from "./policy.ts";

export type { AppliedFixRecord, CachedReadonlyVerdict, CachedTddEntry, PiHookPolicy };

export interface PiHookPayload {
  readonly id?: string | number;
  readonly cwd?: string;
  readonly toolName: string;
  readonly input?: Record<string, unknown>;
  readonly parentToolCallId?: string;
  readonly policy?: PiHookPolicy;
}

export interface PiHookRewrite {
  readonly key: string;
  readonly value: string;
  readonly fixes: readonly AppliedFixRecord[];
}

export type PiHookDecision =
  | {
      readonly id?: string | number;
      readonly decision: "allow";
      readonly exemptCodes?: readonly ("W203" | "W204")[];
      readonly rewrite?: PiHookRewrite;
    }
  | { readonly id?: string | number; readonly decision: "deny"; readonly reason: string };

export const CODEMODE_KEYS = ["code", "script"] as const;

export function makeInternalDeny(id: string | number | undefined, reason: string): PiHookDecision {
  const line = JSON.stringify({
    blocked: true,
    code: "HOOK_INTERNAL",
    reason: reason.slice(0, 240),
  });
  return id !== undefined
    ? { id, decision: "deny", reason: line }
    : { decision: "deny", reason: line };
}

export function withId(
  id: string | number | undefined,
  res:
    | {
        readonly decision: "allow";
        readonly exemptCodes?: readonly ("W203" | "W204")[];
        readonly rewrite?: PiHookRewrite;
      }
    | { readonly decision: "deny"; readonly reason: string },
): PiHookDecision {
  return id !== undefined ? { id, ...res } : res;
}

export function extractSingleActiveKey(
  input: Record<string, unknown> | undefined,
  allowedKeys: readonly string[],
):
  | { readonly ok: true; readonly key: string; readonly value: string }
  | { readonly ok: false; readonly reason: string } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, reason: "gated tool input must be a plain object" };
  }
  const present = allowedKeys.filter((k) => input[k] !== undefined);
  if (present.length === 0) {
    return { ok: false, reason: `missing required input key (${allowedKeys.join("|")})` };
  }
  if (present.length > 1) {
    return { ok: false, reason: `conflicting input keys: ${present.join(", ")}` };
  }
  const key = present[0] ?? "";
  const val = input[key];
  if (typeof val !== "string" || val.trim().length === 0) {
    return { ok: false, reason: `input.${key} must be a non-empty string` };
  }
  return { ok: true, key, value: val };
}

export function evaluateCodemodeHookPayload(
  reqId: string | number | undefined,
  input: Record<string, unknown> | undefined,
  cwd: string,
  boundary: BoundaryContext,
  hasRoConstraint: boolean,
  hookConfig: CmConfig,
  availableTools?: ToolAvailabilityOverride,
  autofixMode: "on" | "off" = "off",
  cwdUncertain = false,
): PiHookDecision {
  const field = extractSingleActiveKey(input, CODEMODE_KEYS);
  if (!field.ok) return makeInternalDeny(reqId, field.reason);
  const code = field.value;
  const verdict = evaluateCodemode(
    {
      code,
      sourceName: "codemode.js",
      cwd,
      boundary,
      allowDynamicShell: true,
      checkStaticPathWrites: hasRoConstraint,
      ...(availableTools !== undefined ? { availableTools } : {}),
    },
    hookConfig,
  );
  if (autofixMode === "off") {
    if (verdict.ok) {
      const exemptCodes = extractCodemodeAllowCodes(
        code,
        hookConfig.toolPriority.hookGate !== "strict",
      );
      return withId(
        reqId,
        exemptCodes.length > 0 ? { decision: "allow", exemptCodes } : { decision: "allow" },
      );
    }
    return withId(reqId, {
      decision: "deny",
      reason: formatBlockedJsonl(verdict.diagnostics, "codemode", hookConfig),
    });
  }

  const hasVeto = verdict.diagnostics.some(
    (d) => d.severity === "error" && (R_SAFETY.has(d.code) || R_MANUAL.has(d.code)),
  );
  if (hasVeto) {
    return withId(reqId, {
      decision: "deny",
      reason: formatBlockedJsonl(verdict.diagnostics, "codemode", hookConfig),
    });
  }

  const fixed = autofixCodemodeScript(
    code,
    {
      cwd,
      ...(cwdUncertain ? { cwdUncertain: true } : {}),
      boundary,
      hookConfig,
      ...(availableTools !== undefined ? { availableTools } : {}),
    },
    hasRoConstraint,
    verdict,
  );
  if (fixed.ok) {
    const exemptCodes = extractCodemodeAllowCodes(
      fixed.rewritten,
      hookConfig.toolPriority.hookGate !== "strict",
    );
    return withId(reqId, {
      decision: "allow",
      ...(exemptCodes.length > 0 ? { exemptCodes } : {}),
      ...(fixed.changed
        ? { rewrite: { key: field.key, value: fixed.rewritten, fixes: fixed.fixes } }
        : {}),
    });
  }
  const rawDeny =
    fixed.diagnostics !== undefined && fixed.diagnostics.length > 0
      ? fixed.diagnostics
      : verdict.diagnostics;
  const denyDiags = rawDeny.filter((d) => d.severity === "error");
  if (denyDiags.length > 0) {
    return withId(reqId, {
      decision: "deny",
      reason: formatBlockedJsonl(denyDiags, "codemode", hookConfig),
    });
  }
  return makeInternalDeny(reqId, fixed.reason ?? "codemode autofix rejected");
}
