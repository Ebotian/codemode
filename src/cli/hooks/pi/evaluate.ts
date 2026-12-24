import path from "node:path";
import { type AppliedFixRecord, autofixShellCommand } from "../../../core/autofix/autofix.ts";
import type { BoundaryContext, ReadonlyCheckFn } from "../../../core/boundary.ts";
import type { ToolAvailabilityOverride } from "../../../core/config/tool-probe.ts";
import type { CmConfig } from "../../../core/config.ts";
import { evaluateCodemode, evaluateCommand, evaluatePathWrite } from "../../../core/engine.ts";
import { invokeTree } from "../../../interaction/host/script.ts";
import { buildHookCommandConfig, formatBlockedJsonl, resolveHookCwd } from "../common.ts";
import {
  buildPiBoundary,
  type CachedReadonlyVerdict,
  type CachedTddEntry,
  runReadonlyExecAsync,
} from "./boundary.ts";
import {
  CODEMODE_KEYS,
  evaluateCodemodeHookPayload,
  extractSingleActiveKey,
  makeInternalDeny,
  type PiHookDecision,
  type PiHookPayload,
  type PiHookRewrite,
  withId,
} from "./evaluate-codemode.ts";
import {
  buildPiConfig,
  normalizeGlobs,
  type PiHookPolicy,
  resolvePolicyAvailableTools,
  validatePiHookPolicy,
} from "./policy.ts";

export {
  type AppliedFixRecord,
  type CachedReadonlyVerdict,
  type CachedTddEntry,
  evaluateCodemodeHookPayload,
  type PiHookDecision,
  type PiHookPayload,
  type PiHookPolicy,
  type PiHookRewrite,
};

export interface PiHookEvalContext {
  readonly availableTools?: ToolAvailabilityOverride;
  readonly tddCache?: Map<string, CachedTddEntry>;
}

const GATED_TOOLS = new Set(["bash", "codemode", "write", "edit"]);
const BASH_KEYS = ["command", "cmd", "CommandLine"] as const;
const PATH_KEYS = ["path", "filePath", "Path"] as const;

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
  cwdUncertain = false,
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
    const fixed = autofixShellCommand(
      cmd,
      {
        cwd,
        ...(cwdUncertain ? { cwdUncertain: true } : {}),
        boundary,
        hookConfig,
        ...(availableTools !== undefined ? { availableTools } : {}),
      },
      0,
      verdict,
    );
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

function checkScriptBypass(cwd: string, parentCallId: string | undefined): void {
  invokeTree(
    {
      certificate: null,
      runtime: {
        hostVersion: "pi-hook",
        modelId: "uncertified",
        quant: "none",
        templateSha256: "none",
        kvCacheType: "none",
        probeRev: 1,
        domainId: "pi-script",
        nowUtc: "20261224T000000Z",
      },
      domains: [],
      kTotal: 1,
    },
    {
      parentCallId: parentCallId ?? "root",
      childCallId: "codemode",
      action: "exec",
      input: {},
      vetoCodes: [],
      activeScope: {
        scopeId: "pi-script",
        actor: "pi",
        cwd,
        epoch: 0,
        permissions: new Set(["read", "exec"]),
        expiresAtUtc: "20261231T000000Z",
      },
      nowUtc: "20261224T000000Z",
      rawLines: [],
      childErrorConsumedByParent: false,
      budgetBytes: 0,
    },
  );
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
  const { cwd, cwdUncertain } = resolveHookCwd(payload.cwd);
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
    if (cwdUncertain && !path.isAbsolute(field.value)) {
      return makeInternalDeny(reqId, "explicit cwd does not exist");
    }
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
      cwdUncertain,
    );
  }
  checkScriptBypass(cwd, payload.parentToolCallId);
  return evaluateCodemodeHookPayload(
    reqId,
    input,
    cwd,
    boundary,
    hasRoConstraint,
    hookConfig,
    availableTools,
    autofixMode,
    cwdUncertain,
  );
}

export function evaluatePiCallDiagnostics(
  payload: PiHookPayload,
  ctx?: PiHookEvalContext,
): { readonly ok: boolean; readonly codes: readonly string[] } {
  const { cwd } = resolveHookCwd(payload.cwd);
  const globs = normalizeGlobs(payload.policy?.readonlyGlobs);
  const config = buildHookCommandConfig(buildPiConfig(payload.policy, globs));
  const { boundary } = buildPiBoundary(cwd, payload.policy, globs, ctx?.tddCache);
  const availableTools = resolvePolicyAvailableTools(payload.policy, ctx?.availableTools);
  const input = payload.input;
  if (payload.toolName === "bash") {
    const field = extractSingleActiveKey(input, BASH_KEYS);
    if (!field.ok) return { ok: false, codes: ["HOOK_INTERNAL"] };
    const v = evaluateCommand(
      { command: field.value, cwd, boundary, ...(availableTools ? { availableTools } : {}) },
      config,
    );
    const codes = [
      ...new Set(v.diagnostics.filter((d) => d.severity === "error").map((d) => d.code)),
    ].sort();
    return { ok: v.ok, codes };
  }
  if (payload.toolName === "codemode") {
    const field = extractSingleActiveKey(input, CODEMODE_KEYS);
    if (!field.ok) return { ok: false, codes: ["HOOK_INTERNAL"] };
    const v = evaluateCodemode(
      {
        code: field.value,
        sourceName: "codemode.js",
        cwd,
        boundary,
        allowDynamicShell: true,
        checkStaticPathWrites: false,
        ...(availableTools ? { availableTools } : {}),
      },
      config,
    );
    const codes = [
      ...new Set(v.diagnostics.filter((d) => d.severity === "error").map((d) => d.code)),
    ].sort();
    return { ok: v.ok, codes };
  }
  return { ok: true, codes: [] };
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
  const { cwd, cwdUncertain } = resolveHookCwd(payload.cwd);
  if (cwdUncertain) {
    return makeInternalDeny(payload.id, "explicit cwd does not exist for readonlyExec");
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
  await Promise.all(
    [...pendingTargets].map((target) => runReadonlyExecAsync(execCmd, cwd, target, roCache)),
  );
  const cacheOnlyCheck: ReadonlyCheckFn = (absTarget) =>
    roCache.get(absTarget) ?? { blocked: true, reason: "readonlyExec cache miss (fail-closed)" };
  return evaluateParsedPiPayload(payload, ctx, cacheOnlyCheck);
}
