import type { DiagnosticCode } from "../../../core/codes.ts";
import {
  createSetToolAvailability,
  type ToolAvailabilityOverride,
} from "../../../core/config/tool-probe.ts";
import { type CmConfig, DEFAULT_CONFIG, type ToolPriorityHookGate } from "../../../core/config.ts";

export interface PiHookPolicy {
  readonly readonlyGlobs?: readonly string[];
  readonly tddmathcheck?: "off" | "auto";
  readonly readonlyExec?: string;
  readonly toolGate?: ToolPriorityHookGate;
  readonly forbidShell?: boolean;
  readonly availableTools?: readonly string[];
  readonly exemptCodes?: readonly string[];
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
