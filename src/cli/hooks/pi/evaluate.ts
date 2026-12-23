import path from "node:path";
import type { BoundaryContext, ReadonlyCheckFn } from "../../../core/boundary.ts";
import type { ToolAvailabilityOverride } from "../../../core/config/tool-probe.ts";
import type { CmConfig } from "../../../core/config.ts";
import { evaluateCodemode, evaluateCommand, evaluatePathWrite } from "../../../core/engine.ts";
import { extractCodemodeAllowCodes } from "../../../core/pragma/codemode.ts";
import {
  buildHookCommandConfig,
  formatBlockedJsonl,
  pickExistingDir,
  readStringField,
} from "../common.ts";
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
} from "./policy.ts";

export type { CachedReadonlyVerdict, CachedTddEntry, PiHookPolicy };

export interface PiHookPayload {
  readonly id?: string | number;
  readonly cwd?: string;
  readonly toolName?: string;
  readonly input?: Record<string, unknown>;
  readonly parentToolCallId?: string;
  readonly policy?: PiHookPolicy;
}

export type PiHookDecision =
  | {
      readonly id?: string | number;
      readonly decision: "allow";
      readonly exemptCodes?: readonly ("W203" | "W204")[];
    }
  | { readonly id?: string | number; readonly decision: "deny"; readonly reason: string };

export interface PiHookEvalContext {
  readonly availableTools?: ToolAvailabilityOverride;
  readonly tddCache?: Map<string, CachedTddEntry>;
}

function withId(
  id: string | number | undefined,
  res:
    | { readonly decision: "allow"; readonly exemptCodes?: readonly ("W203" | "W204")[] }
    | { readonly decision: "deny"; readonly reason: string },
): PiHookDecision {
  return id !== undefined ? { id, ...res } : res;
}

function parsePiHookPayload(rawStdin: string): PiHookPayload | null {
  if (rawStdin.trim().length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(rawStdin);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    return parsed as PiHookPayload;
  } catch (err) {
    // Fail open if hook receives malformed JSON
    void err;
    return null;
  }
}

function evaluateBashHookPayload(
  reqId: string | number | undefined,
  input: Record<string, unknown> | undefined,
  cwd: string,
  boundary: BoundaryContext,
  hookConfig: CmConfig,
  availableTools?: ToolAvailabilityOverride,
): PiHookDecision {
  const cmd = readStringField(input, ["command", "cmd", "CommandLine"]);
  if (cmd.trim().length === 0) {
    return withId(reqId, { decision: "allow" });
  }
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
  return withId(reqId, {
    decision: "deny",
    reason: formatBlockedJsonl(verdict.diagnostics, "command", hookConfig),
  });
}

function evaluateCodemodeHookPayload(
  reqId: string | number | undefined,
  input: Record<string, unknown> | undefined,
  cwd: string,
  boundary: BoundaryContext,
  hasRoConstraint: boolean,
  hookConfig: CmConfig,
  availableTools?: ToolAvailabilityOverride,
): PiHookDecision {
  const code = readStringField(input, ["code", "script"]);
  if (code.trim().length === 0) {
    return withId(reqId, { decision: "allow" });
  }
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
  const reqId =
    typeof payload.id === "string" || typeof payload.id === "number" ? payload.id : undefined;
  const toolName = payload.toolName;
  if (
    toolName !== "bash" &&
    toolName !== "write" &&
    toolName !== "edit" &&
    toolName !== "codemode"
  ) {
    return withId(reqId, { decision: "allow" });
  }

  const input = payload.input;
  const cwd = pickExistingDir([payload.cwd]);
  const globs = normalizeGlobs(payload.policy?.readonlyGlobs);
  const config = buildPiConfig(payload.policy, globs);
  const { boundary, hasRoConstraint } = buildPiBoundary(
    cwd,
    payload.policy,
    globs,
    ctx?.tddCache,
    roCheckOverride,
  );

  if (toolName === "write" || toolName === "edit") {
    if (!hasRoConstraint) {
      return withId(reqId, { decision: "allow" });
    }
    const rawTarget = readStringField(input, ["path", "filePath", "Path"]);
    if (rawTarget.trim().length === 0) {
      return withId(reqId, { decision: "allow" });
    }
    const absTarget = path.resolve(cwd, rawTarget);
    const verdict = evaluatePathWrite(
      { filePath: absTarget, cwd, boundary, mode: "strict" },
      config,
    );
    if (verdict.ok) {
      return withId(reqId, { decision: "allow" });
    }
    return withId(reqId, {
      decision: "deny",
      reason: formatBlockedJsonl(verdict.diagnostics, "path", config),
    });
  }

  const hookConfig = buildHookCommandConfig(config);
  const availableTools = resolvePolicyAvailableTools(payload.policy, ctx?.availableTools);

  if (toolName === "bash") {
    return evaluateBashHookPayload(reqId, input, cwd, boundary, hookConfig, availableTools);
  }
  return evaluateCodemodeHookPayload(
    reqId,
    input,
    cwd,
    boundary,
    hasRoConstraint,
    hookConfig,
    availableTools,
  );
}

export function evaluatePiHookInput(rawStdin: string, ctx?: PiHookEvalContext): PiHookDecision {
  const payload = parsePiHookPayload(rawStdin);
  if (payload === null) return { decision: "allow" };
  return evaluateParsedPiPayload(payload, ctx);
}

export async function evaluatePiHookInputAsync(
  rawStdin: string,
  ctx?: PiHookEvalContext,
): Promise<PiHookDecision> {
  const payload = parsePiHookPayload(rawStdin);
  if (payload === null) return { decision: "allow" };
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
  if (pendingTargets.size === 0) {
    return pass1;
  }
  const cwd = pickExistingDir([payload.cwd]);
  await Promise.all(
    [...pendingTargets].map((target) => runReadonlyExecAsync(execCmd, cwd, target, roCache)),
  );
  const cacheOnlyCheck: ReadonlyCheckFn = (absTarget) =>
    roCache.get(absTarget) ?? { blocked: false };
  return evaluateParsedPiPayload(payload, ctx, cacheOnlyCheck);
}
