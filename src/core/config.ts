import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  type DiagnosticCode,
  type DiagnosticGroup,
  getDiagnosticSpec,
  isDiagnosticCode,
  isDiagnosticGroup,
} from "./codes.ts";
import {
  type CustomToolIntent,
  type CustomToolRule,
  DEFAULT_TOOL_PRIORITY_CONFIG,
  type ToolPriorityConfig,
  type ToolPriorityHookGate,
  type ToolPriorityMode,
  validateToolPrioritySection,
} from "./config/tool-priority.ts";
import type { ResolvedSeverity } from "./diagnostics/diagnostic.ts";

export type {
  CustomToolIntent,
  CustomToolRule,
  ToolPriorityConfig,
  ToolPriorityHookGate,
  ToolPriorityMode,
};

export type DiagnosticSelector = DiagnosticCode | DiagnosticGroup;
export type PythonToolchainMode = "auto" | "uv" | "off";
export type JsToolchainMode = "auto" | "bun" | "off";
export type TddMathcheckMode = "auto" | "required" | "off";
export type ContractEditMode = "sidecar" | "strict";

export interface DiagnosticsConfig {
  readonly error: readonly DiagnosticSelector[];
  readonly warn: readonly DiagnosticSelector[];
  readonly off: readonly DiagnosticSelector[];
  readonly werror: boolean;
}

export interface ToolchainConfig {
  readonly python: PythonToolchainMode;
  readonly js: JsToolchainMode;
}

export interface CodemodeConfig {
  readonly forbidShell: boolean;
}

export interface BoundaryConfig {
  readonly contractEdit: ContractEditMode;
}

export interface CmConfig {
  readonly diagnostics: DiagnosticsConfig;
  readonly readonly: readonly string[];
  readonly boundary: BoundaryConfig;
  readonly toolchain: ToolchainConfig;
  readonly codemode: CodemodeConfig;
  readonly tddmathcheck: TddMathcheckMode;
  readonly maxFileLines: number;
  readonly toolPriority: ToolPriorityConfig;
}

export const DEFAULT_CONFIG: CmConfig = {
  diagnostics: {
    error: [],
    warn: [],
    off: [],
    werror: false,
  },
  readonly: [],
  boundary: {
    contractEdit: "sidecar",
  },
  toolchain: {
    python: "auto",
    js: "auto",
  },
  codemode: {
    forbidShell: false,
  },
  tddmathcheck: "auto",
  maxFileLines: 500,
  toolPriority: DEFAULT_TOOL_PRIORITY_CONFIG,
};

export type LoadConfigResult =
  | {
      readonly ok: true;
      readonly config: CmConfig;
      readonly configDir: string;
      readonly configPath: string | null;
    }
  | {
      readonly ok: false;
      readonly error: string;
      readonly configPath: string;
    };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseSelectors(
  raw: unknown,
  field: string,
):
  | { readonly ok: true; readonly value: readonly DiagnosticSelector[] }
  | { readonly ok: false; readonly error: string } {
  if (raw === undefined) {
    return { ok: true, value: [] };
  }
  if (!Array.isArray(raw)) {
    return { ok: false, error: `'${field}' must be an array of diagnostic codes or groups` };
  }
  const out: DiagnosticSelector[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || (!isDiagnosticCode(item) && !isDiagnosticGroup(item))) {
      return { ok: false, error: `invalid selector '${String(item)}' in '${field}'` };
    }
    out.push(item);
  }
  return { ok: true, value: out };
}

function parseStringArray(
  raw: unknown,
  field: string,
):
  | { readonly ok: true; readonly value: readonly string[] }
  | { readonly ok: false; readonly error: string } {
  if (raw === undefined) {
    return { ok: true, value: [] };
  }
  if (!Array.isArray(raw)) {
    return { ok: false, error: `'${field}' must be an array of strings` };
  }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || item.trim().length === 0) {
      return { ok: false, error: `'${field}' entries must be non-empty strings` };
    }
    out.push(item);
  }
  return { ok: true, value: out };
}

function parseEnum<T extends string>(
  raw: unknown,
  allowed: readonly T[],
  fallback: T,
  field: string,
): { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string } {
  if (raw === undefined) {
    return { ok: true, value: fallback };
  }
  if (typeof raw !== "string" || !(allowed as readonly string[]).includes(raw)) {
    return { ok: false, error: `'${field}' must be one of: ${allowed.join(", ")}` };
  }
  return { ok: true, value: raw as T };
}

function validateDiagnosticsSection(
  raw: unknown,
):
  | { readonly ok: true; readonly value: DiagnosticsConfig }
  | { readonly ok: false; readonly error: string } {
  if (raw === undefined) {
    return { ok: true, value: DEFAULT_CONFIG.diagnostics };
  }
  if (!isPlainObject(raw)) {
    return { ok: false, error: `'diagnostics' must be an object` };
  }
  const errSel = parseSelectors(raw.error, "diagnostics.error");
  if (!errSel.ok) return errSel;
  const warnSel = parseSelectors(raw.warn, "diagnostics.warn");
  if (!warnSel.ok) return warnSel;
  const offSel = parseSelectors(raw.off, "diagnostics.off");
  if (!offSel.ok) return offSel;
  if (raw.werror !== undefined && typeof raw.werror !== "boolean") {
    return { ok: false, error: `'diagnostics.werror' must be a boolean` };
  }
  return {
    ok: true,
    value: {
      error: errSel.value,
      warn: warnSel.value,
      off: offSel.value,
      werror: raw.werror ?? false,
    },
  };
}

export function parseConfigObject(
  raw: unknown,
):
  | { readonly ok: true; readonly config: CmConfig }
  | { readonly ok: false; readonly error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: "config root must be a JSON object" };
  }
  const diag = validateDiagnosticsSection(raw.diagnostics);
  if (!diag.ok) return diag;

  const ro = parseStringArray(raw.readonly, "readonly");
  if (!ro.ok) return ro;

  let boundary = DEFAULT_CONFIG.boundary;
  if (raw.boundary !== undefined) {
    if (!isPlainObject(raw.boundary)) {
      return { ok: false, error: `'boundary' must be an object` };
    }
    const ce = parseEnum(
      raw.boundary.contractEdit,
      ["sidecar", "strict"],
      "sidecar",
      "boundary.contractEdit",
    );
    if (!ce.ok) return ce;
    boundary = { contractEdit: ce.value };
  }

  let toolchain = DEFAULT_CONFIG.toolchain;
  if (raw.toolchain !== undefined) {
    if (!isPlainObject(raw.toolchain)) {
      return { ok: false, error: `'toolchain' must be an object` };
    }
    const py = parseEnum(raw.toolchain.python, ["auto", "uv", "off"], "auto", "toolchain.python");
    if (!py.ok) return py;
    const js = parseEnum(raw.toolchain.js, ["auto", "bun", "off"], "auto", "toolchain.js");
    if (!js.ok) return js;
    toolchain = { python: py.value, js: js.value };
  }

  let codemode = DEFAULT_CONFIG.codemode;
  if (raw.codemode !== undefined) {
    if (!isPlainObject(raw.codemode)) {
      return { ok: false, error: `'codemode' must be an object` };
    }
    if (raw.codemode.forbidShell !== undefined && typeof raw.codemode.forbidShell !== "boolean") {
      return { ok: false, error: `'codemode.forbidShell' must be a boolean` };
    }
    codemode = { forbidShell: raw.codemode.forbidShell ?? false };
  }

  const tmc = parseEnum(raw.tddmathcheck, ["auto", "required", "off"], "auto", "tddmathcheck");
  if (!tmc.ok) return tmc;

  let maxFileLines = DEFAULT_CONFIG.maxFileLines;
  if (raw.maxFileLines !== undefined) {
    if (
      typeof raw.maxFileLines !== "number" ||
      !Number.isInteger(raw.maxFileLines) ||
      raw.maxFileLines < 1
    ) {
      return { ok: false, error: `'maxFileLines' must be a positive integer` };
    }
    maxFileLines = raw.maxFileLines;
  }

  const toolPriority = validateToolPrioritySection(raw.toolPriority);
  if (!toolPriority.ok) return toolPriority;

  return {
    ok: true,
    config: {
      diagnostics: diag.value,
      readonly: ro.value,
      boundary,
      toolchain,
      codemode,
      tddmathcheck: tmc.value,
      maxFileLines,
      toolPriority: toolPriority.value,
    },
  };
}

export function findConfigFile(startDir: string): string | null {
  let current = path.resolve(startDir);
  while (true) {
    const candidate = path.join(current, "cm.config.json");
    if (existsSync(candidate)) {
      return candidate;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

export function loadConfig(startDir: string): LoadConfigResult {
  const absStart = path.resolve(startDir);
  const envConfigRaw = process.env.CM_CONFIG?.trim();
  const discoveredPath = findConfigFile(absStart);
  const configPath =
    discoveredPath !== null
      ? discoveredPath
      : envConfigRaw !== undefined && envConfigRaw.length > 0
        ? path.resolve(absStart, envConfigRaw)
        : null;
  if (configPath === null) {
    return {
      ok: true,
      config: DEFAULT_CONFIG,
      configDir: absStart,
      configPath: null,
    };
  }
  let text: string;
  try {
    text = readFileSync(configPath, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `failed to read config: ${msg}`, configPath };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `invalid JSON in cm.config.json: ${msg}`, configPath };
  }
  const validated = parseConfigObject(parsed);
  if (!validated.ok) {
    return { ok: false, error: validated.error, configPath };
  }
  return {
    ok: true,
    config: validated.config,
    configDir: path.dirname(configPath),
    configPath,
  };
}

export function resolveEffectiveSeverity(
  code: DiagnosticCode,
  config: CmConfig,
  strictFlag: boolean,
): ResolvedSeverity | "off" {
  const spec = getDiagnosticSpec(code);
  if (spec.defaultSeverity === "hard-error") {
    return "error";
  }
  const diag = config.diagnostics;
  let base: ResolvedSeverity | "off" = spec.defaultSeverity === "warn" ? "warn" : "error";

  // Group overrides apply first; specific code overrides take precedence.
  if (diag.off.includes(spec.group)) {
    base = "off";
  } else if (diag.warn.includes(spec.group)) {
    base = "warn";
  } else if (diag.error.includes(spec.group)) {
    base = "error";
  }

  if (diag.off.includes(code)) {
    base = "off";
  } else if (diag.warn.includes(code)) {
    base = "warn";
  } else if (diag.error.includes(code)) {
    base = "error";
  }

  if (base === "warn" && (diag.werror || strictFlag)) {
    return "error";
  }
  return base;
}
