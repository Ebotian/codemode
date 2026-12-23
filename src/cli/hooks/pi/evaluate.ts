import path from "node:path";
import {
  type AppliedFixRecord,
  autofixCodemodeScript,
  autofixShellCommand,
} from "../../../core/autofix/autofix.ts";
import type { BoundaryContext, ReadonlyCheckFn } from "../../../core/boundary.ts";
import type { ToolAvailabilityOverride } from "../../../core/config/tool-probe.ts";
import type { CmConfig } from "../../../core/config.ts";
import { evaluateCodemode, evaluateCommand, evaluatePathWrite } from "../../../core/engine.ts";
import { extractCodemodeAllowCodes } from "../../../core/pragma/codemode.ts";
import { buildHookCommandConfig, formatBlockedJsonl, pickExistingDir } from "../common.ts";
import {
  buildPiBoundary,
  type CachedReadonlyVerdict,
  type CachedTddEntry,
  runReadonlyExecAsync,
} from "./boundary.ts";
import {
  buildPiConfig,
  normalizeGlobs,
  type PiHookPolicy,
  resolvePolicyAvailableTools,
  validatePiHookPolicy,
} from "./policy.ts";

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

export interface PiHookEvalContext {
  readonly availableTools?: ToolAvailabilityOverride;
  readonly tddCache?: Map<string, CachedTddEntry>;
}

const GATED_TOOLS = new Set(["bash", "codemode", "write", "edit"]);
const BASH_KEYS = ["command", "cmd", "CommandLine"] as const;
const CODEMODE_KEYS = ["code", "script"] as const;
const PATH_KEYS = ["path", "filePath", "Path"] as const;

function makeInternalDeny(id: string | number | undefined, reason: string): PiHookDecision {
  const line = JSON.stringify({
    blocked: true,
    code: "HOOK_INTERNAL",
    reason: reason.slice(0, 240),
  });
  return id !== undefined
    ? { id, decision: "deny", reason: line }
    : { decision: "deny", reason: line };
}

function withId(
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

function extractSingleActiveKey(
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

export function parsePiHookPayload(
  rawStdin: string,
):
  | { readonly ok: true; readonly payload: PiHookPayload }
  | { readonly ok: false; readonly id?: string | number; readonly reason: string } {
  if (rawStdin.trim().length === 0) {
    return { ok: false, reason: "empty hook payload" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawStdin);
  } catch (err) {
    void err;
    return { ok: false, reason: "malformed JSON payload" };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: "payload must be a JSON object" };
  }
  const obj = parsed as Record<string, unknown>;
  let id: string | number | undefined;
  if (obj.id !== undefined) {
    if (typeof obj.id !== "string" && typeof obj.id !== "number") {
      return { ok: false, reason: "payload.id must be string or number" };
    }
    if (typeof obj.id === "number" && !Number.isFinite(obj.id)) {
      return { ok: false, reason: "payload.id must be finite" };
    }
    id = obj.id;
  }
  if (typeof obj.toolName !== "string" || obj.toolName.trim().length === 0) {
    return {
      ok: false,
      ...(id !== undefined ? { id } : {}),
      reason: "missing or invalid toolName",
    };
  }
  if (obj.cwd !== undefined && typeof obj.cwd !== "string") {
    return {
      ok: false,
      ...(id !== undefined ? { id } : {}),
      reason: "payload.cwd must be a string",
    };
  }
  if (obj.parentToolCallId !== undefined && typeof obj.parentToolCallId !== "string") {
    return {
      ok: false,
      ...(id !== undefined ? { id } : {}),
      reason: "parentToolCallId must be a string",
    };
  }
  const pol = validatePiHookPolicy(obj.policy);
  if (!pol.ok) {
    return {
      ok: false,
      ...(id !== undefined ? { id } : {}),
      reason: pol.reason ?? "invalid policy",
    };
  }
  if (GATED_TOOLS.has(obj.toolName)) {
    if (typeof obj.input !== "object" || obj.input === null || Array.isArray(obj.input)) {
      return {
        ok: false,
        ...(id !== undefined ? { id } : {}),
        reason: "gated tool requires object input",
      };
    }
  }
  return {
    ok: true,
    payload: {
      ...(id !== undefined ? { id } : {}),
      ...(typeof obj.cwd === "string" ? { cwd: obj.cwd } : {}),
      toolName: obj.toolName,
      ...(typeof obj.input === "object" && obj.input !== null && !Array.isArray(obj.input)
        ? { input: obj.input as Record<string, unknown> }
        : {}),
      ...(typeof obj.parentToolCallId === "string"
        ? { parentToolCallId: obj.parentToolCallId }
        : {}),
      ...(pol.policy !== undefined ? { policy: pol.policy } : {}),
    },
  };
}

export function evaluateBashHookPayload(
  reqId: string | number | undefined,
  input: Record<string, unknown> | undefined,
  cwd: string,
  boundary: BoundaryContext,
  hookConfig: CmConfig,
  availableTools?: ToolAvailabilityOverride,
  autofixMode: "on" | "off" = "off",
): PiHookDecision {
  const field = extractSingleActiveKey(input, BASH_KEYS);
  if (!field.ok) return makeInternalDeny(reqId, field.reason);
  const cmd = field.value;
  const verdict = evaluateCommand(
    {
      command: cmd,
      cwd,
      boundary,
      ...(availableTools !== undefined ? { availableTools } : {}),
    },
    hookConfig,
  );
  if (verdict.ok) {
    return withId(reqId, { decision: "allow" });
  }
  if (autofixMode === "on") {
    const fixed = autofixShellCommand(cmd, {
      cwd,
      boundary,
      hookConfig,
      ...(availableTools !== undefined ? { availableTools } : {}),
    });
    if (fixed.ok && fixed.changed) {
      return withId(reqId, {
        decision: "allow",
        rewrite: { key: field.key, value: fixed.rewritten, fixes: fixed.fixes },
      });
    }
  }
  return withId(reqId, {
    decision: "deny",
    reason: formatBlockedJsonl(verdict.diagnostics, "command", hookConfig),
  });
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
  if (autofixMode === "on") {
    const fixed = autofixCodemodeScript(
      code,
      {
        cwd,
        boundary,
        hookConfig,
        ...(availableTools !== undefined ? { availableTools } : {}),
      },
      hasRoConstraint,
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
  }
  return withId(reqId, {
    decision: "deny",
    reason: formatBlockedJsonl(verdict.diagnostics, "codemode", hookConfig),
  });
}

export function evaluateParsedPiPayload(
  payload: PiHookPayload,
  ctx?: PiHookEvalContext,
  roCheckOverride?: ReadonlyCheckFn,
): PiHookDecision {
  const reqId = payload.id;
  const toolName = payload.toolName;
  if (!GATED_TOOLS.has(toolName)) {
    return withId(reqId, { decision: "allow" });
  }
  const input = payload.input;
  const cwd = pickExistingDir([payload.cwd]);
  const globs = normalizeGlobs(payload.policy?.readonlyGlobs);
  const config = buildPiConfig(payload.policy, globs);
  const autofixMode: "on" | "off" = payload.policy?.autofix === "on" ? "on" : "off";
  const { boundary, hasRoConstraint } = buildPiBoundary(
    cwd,
    payload.policy,
    globs,
    ctx?.tddCache,
    roCheckOverride,
  );

  if (toolName === "write" || toolName === "edit") {
    const field = extractSingleActiveKey(input, PATH_KEYS);
    if (!field.ok) return makeInternalDeny(reqId, field.reason);
    if (!hasRoConstraint) return withId(reqId, { decision: "allow" });
    const absTarget = path.resolve(cwd, field.value);
    const verdict = evaluatePathWrite(
      { filePath: absTarget, cwd, boundary, mode: "strict" },
      config,
    );
    if (verdict.ok) return withId(reqId, { decision: "allow" });
    return withId(reqId, {
      decision: "deny",
      reason: formatBlockedJsonl(verdict.diagnostics, "path", config),
    });
  }

  const hookConfig = buildHookCommandConfig(config);
  const availableTools = resolvePolicyAvailableTools(payload.policy, ctx?.availableTools);
  if (toolName === "bash") {
    return evaluateBashHookPayload(
      reqId,
      input,
      cwd,
      boundary,
      hookConfig,
      availableTools,
      autofixMode,
    );
  }
  return evaluateCodemodeHookPayload(
    reqId,
    input,
    cwd,
    boundary,
    hasRoConstraint,
    hookConfig,
    availableTools,
    autofixMode,
  );
}

export function evaluatePiHookInput(rawStdin: string, ctx?: PiHookEvalContext): PiHookDecision {
  const parsed = parsePiHookPayload(rawStdin);
  if (!parsed.ok) return makeInternalDeny(parsed.id, parsed.reason);
  return evaluateParsedPiPayload(parsed.payload, ctx);
}

export async function evaluatePiHookInputAsync(
  rawStdin: string,
  ctx?: PiHookEvalContext,
): Promise<PiHookDecision> {
  const parsed = parsePiHookPayload(rawStdin);
  if (!parsed.ok) return makeInternalDeny(parsed.id, parsed.reason);
  const payload = parsed.payload;
  const execCmd =
    typeof payload.policy?.readonlyExec === "string" ? payload.policy.readonlyExec.trim() : "";
  if (execCmd.length === 0) {
    return evaluateParsedPiPayload(payload, ctx);
  }
  const roCache = new Map<string, CachedReadonlyVerdict>();
  const pendingTargets = new Set<string>();
  const recordingCheck: ReadonlyCheckFn = (absTarget) => {
    const cached = roCache.get(absTarget);
    if (cached !== undefined) return cached;
    pendingTargets.add(absTarget);
    return { blocked: false };
  };
  const pass1 = evaluateParsedPiPayload(payload, ctx, recordingCheck);
  if (pendingTargets.size === 0) return pass1;
  const cwd = pickExistingDir([payload.cwd]);
  await Promise.all(
    [...pendingTargets].map((target) => runReadonlyExecAsync(execCmd, cwd, target, roCache)),
  );
  // Fail-closed: any cache miss on re-check denies instead of allowing
  const cacheOnlyCheck: ReadonlyCheckFn = (absTarget) =>
    roCache.get(absTarget) ?? { blocked: true, reason: "readonlyExec cache miss (fail-closed)" };
  return evaluateParsedPiPayload(payload, ctx, cacheOnlyCheck);
}
