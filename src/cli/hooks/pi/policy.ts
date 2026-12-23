import type { DiagnosticCode } from "../../../core/codes.ts";
import {
  createSetToolAvailability,
  type ToolAvailabilityOverride,
} from "../../../core/config/tool-probe.ts";
import { type CmConfig, DEFAULT_CONFIG, type ToolPriorityHookGate } from "../../../core/config.ts";

export type PiAutofixMode = "on" | "off";

export interface PiHookPolicy {
  readonly readonlyGlobs?: readonly string[];
  readonly tddmathcheck?: "off" | "auto";
  readonly readonlyExec?: string;
  readonly toolGate?: ToolPriorityHookGate;
  readonly forbidShell?: boolean;
  readonly autofix?: PiAutofixMode;
  readonly availableTools?: readonly string[];
  readonly exemptCodes?: readonly string[];
}

function isStringArray(v: unknown): v is readonly string[] {
  return Array.isArray(v) && v.every((x) => typeof x === "string");
}

export function validatePiHookPolicy(raw: unknown): {
  readonly ok: boolean;
  readonly policy?: PiHookPolicy;
  readonly reason?: string;
} {
  if (raw === undefined) return { ok: true };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, reason: "policy must be a plain object" };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.readonlyGlobs !== undefined && !isStringArray(obj.readonlyGlobs)) {
    return { ok: false, reason: "policy.readonlyGlobs must be string[]" };
  }
  if (obj.tddmathcheck !== undefined && obj.tddmathcheck !== "off" && obj.tddmathcheck !== "auto") {
    return { ok: false, reason: "policy.tddmathcheck must be 'off' | 'auto'" };
  }
  if (obj.readonlyExec !== undefined && typeof obj.readonlyExec !== "string") {
    return { ok: false, reason: "policy.readonlyExec must be a string" };
  }
  if (
    obj.toolGate !== undefined &&
    obj.toolGate !== "soft" &&
    obj.toolGate !== "strict" &&
    obj.toolGate !== "off"
  ) {
    return { ok: false, reason: "policy.toolGate must be 'soft' | 'strict' | 'off'" };
  }
  if (obj.forbidShell !== undefined && typeof obj.forbidShell !== "boolean") {
    return { ok: false, reason: "policy.forbidShell must be a boolean" };
  }
  if (obj.autofix !== undefined && obj.autofix !== "on" && obj.autofix !== "off") {
    return { ok: false, reason: "policy.autofix must be 'on' | 'off'" };
  }
  if (obj.availableTools !== undefined && !isStringArray(obj.availableTools)) {
    return { ok: false, reason: "policy.availableTools must be string[]" };
  }
  if (obj.exemptCodes !== undefined && !isStringArray(obj.exemptCodes)) {
    return { ok: false, reason: "policy.exemptCodes must be string[]" };
  }
  return { ok: true, policy: obj as PiHookPolicy };
}

export function normalizeGlobs(raw: readonly string[] | undefined): readonly string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((g) => (typeof g === "string" ? g.trim() : "")).filter((g) => g.length > 0);
}

export function normalizeToolGate(raw: unknown): ToolPriorityHookGate {
  if (raw === "strict" || raw === "off" || raw === "soft") {
    return raw;
  }
  return "soft";
}

export function resolvePolicyAvailableTools(
  policy: PiHookPolicy | undefined,
  fallback?: ToolAvailabilityOverride,
): ToolAvailabilityOverride | undefined {
  if (!Array.isArray(policy?.availableTools)) {
    return fallback;
  }
  const items = policy.availableTools
    .map((t) => (typeof t === "string" ? t.trim() : ""))
    .filter((t) => t.length > 0);
  return createSetToolAvailability(items);
}

export function buildPiConfig(
  policy: PiHookPolicy | undefined,
  globs: readonly string[],
): CmConfig {
  const toolGate = normalizeToolGate(policy?.toolGate);
  const tddMode = policy?.tddmathcheck === "auto" ? "auto" : "off";
  const softExemptOff: DiagnosticCode[] =
    toolGate === "soft" && Array.isArray(policy?.exemptCodes)
      ? policy.exemptCodes.filter((c): c is "W203" | "W204" => c === "W203" || c === "W204")
      : [];
  return {
    ...DEFAULT_CONFIG,
    readonly: globs,
    boundary: { contractEdit: "strict" },
    codemode: { forbidShell: policy?.forbidShell === true },
    tddmathcheck: tddMode,
    ...(softExemptOff.length > 0
      ? {
          diagnostics: {
            ...DEFAULT_CONFIG.diagnostics,
            off: [...DEFAULT_CONFIG.diagnostics.off, ...softExemptOff],
          },
        }
      : {}),
    toolPriority: {
      ...DEFAULT_CONFIG.toolPriority,
      hookGate: toolGate,
    },
  };
}
