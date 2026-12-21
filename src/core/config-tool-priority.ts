export type ToolPriorityMode = "auto" | "static" | "off";
export type ToolPriorityHookGate = "soft" | "strict" | "off";
export type CustomToolIntent = "search" | "replace" | "structured-parse";

export interface CustomToolRule {
  readonly extensions: readonly string[];
  readonly intents?: readonly CustomToolIntent[];
  readonly tiers: readonly (readonly string[])[];
}

export interface ToolPriorityConfig {
  readonly mode: ToolPriorityMode;
  readonly hookGate: ToolPriorityHookGate;
  readonly astCode: boolean;
  readonly structuredData: boolean;
  readonly extraAstExtensions: readonly string[];
  readonly customRules: readonly CustomToolRule[];
}

export const DEFAULT_TOOL_PRIORITY_CONFIG: ToolPriorityConfig = {
  mode: "auto",
  hookGate: "soft",
  astCode: true,
  structuredData: true,
  extraAstExtensions: [],
  customRules: [],
};

const CUSTOM_INTENTS: readonly CustomToolIntent[] = ["search", "replace", "structured-parse"];
const TOOL_PRIORITY_MODES: readonly ToolPriorityMode[] = ["auto", "static", "off"];
const TOOL_PRIORITY_HOOK_GATES: readonly ToolPriorityHookGate[] = ["soft", "strict", "off"];

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function normalizeExtension(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.length === 0 || trimmed === "." || /[\s/*?]/.test(trimmed)) {
    return null;
  }
  return trimmed.startsWith(".") ? trimmed : `.${trimmed}`;
}

function parseExtensionsList(
  raw: unknown,
  field: string,
  requireNonEmpty: boolean,
):
  | { readonly ok: true; readonly value: readonly string[] }
  | { readonly ok: false; readonly error: string } {
  if (raw === undefined) {
    if (requireNonEmpty) {
      return { ok: false, error: `'${field}' must be a non-empty array of extensions` };
    }
    return { ok: true, value: [] };
  }
  if (!Array.isArray(raw)) {
    return { ok: false, error: `'${field}' must be an array of extensions` };
  }
  if (requireNonEmpty && raw.length === 0) {
    return { ok: false, error: `'${field}' must be a non-empty array of extensions` };
  }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      return { ok: false, error: `'${field}' entries must be strings` };
    }
    const norm = normalizeExtension(item);
    if (norm === null) {
      return { ok: false, error: `invalid file extension '${item}' in '${field}'` };
    }
    if (!out.includes(norm)) {
      out.push(norm);
    }
  }
  return { ok: true, value: out };
}

function parseCustomIntents(
  raw: unknown,
  field: string,
):
  | { readonly ok: true; readonly value: readonly CustomToolIntent[] | undefined }
  | { readonly ok: false; readonly error: string } {
  if (raw === undefined) {
    return { ok: true, value: undefined };
  }
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, error: `'${field}' must be a non-empty array of intents` };
  }
  const out: CustomToolIntent[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !(CUSTOM_INTENTS as readonly string[]).includes(item)) {
      return {
        ok: false,
        error: `'${field}' entries must be one of: ${CUSTOM_INTENTS.join(", ")}`,
      };
    }
    out.push(item as CustomToolIntent);
  }
  return { ok: true, value: out };
}

function parseTiers(
  raw: unknown,
  field: string,
):
  | { readonly ok: true; readonly value: readonly (readonly string[])[] }
  | { readonly ok: false; readonly error: string } {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, error: `'${field}' must be a non-empty array of tool tiers` };
  }
  const tiers: (readonly string[])[] = [];
  for (let i = 0; i < raw.length; i++) {
    const tierRaw = raw[i];
    if (!Array.isArray(tierRaw) || tierRaw.length === 0) {
      return { ok: false, error: `'${field}[${i}]' must be a non-empty array of tool names` };
    }
    const tier: string[] = [];
    for (const tool of tierRaw) {
      if (typeof tool !== "string" || tool.trim().length === 0) {
        return { ok: false, error: `'${field}[${i}]' entries must be non-empty strings` };
      }
      tier.push(tool.trim());
    }
    tiers.push(tier);
  }
  return { ok: true, value: tiers };
}

function parseCustomRules(
  raw: unknown,
):
  | { readonly ok: true; readonly value: readonly CustomToolRule[] }
  | { readonly ok: false; readonly error: string } {
  if (raw === undefined) {
    return { ok: true, value: [] };
  }
  if (!Array.isArray(raw)) {
    return { ok: false, error: `'toolPriority.customRules' must be an array` };
  }
  const rules: CustomToolRule[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    const prefix = `toolPriority.customRules[${i}]`;
    if (!isPlainObject(item)) {
      return { ok: false, error: `'${prefix}' must be an object` };
    }
    const exts = parseExtensionsList(item.extensions, `${prefix}.extensions`, true);
    if (!exts.ok) return exts;
    const intents = parseCustomIntents(item.intents, `${prefix}.intents`);
    if (!intents.ok) return intents;
    const tiers = parseTiers(item.tiers, `${prefix}.tiers`);
    if (!tiers.ok) return tiers;
    rules.push({
      extensions: exts.value,
      ...(intents.value !== undefined ? { intents: intents.value } : {}),
      tiers: tiers.value,
    });
  }
  return { ok: true, value: rules };
}

export function validateToolPrioritySection(
  raw: unknown,
):
  | { readonly ok: true; readonly value: ToolPriorityConfig }
  | { readonly ok: false; readonly error: string } {
  if (raw === undefined) {
    return { ok: true, value: DEFAULT_TOOL_PRIORITY_CONFIG };
  }
  if (!isPlainObject(raw)) {
    return { ok: false, error: `'toolPriority' must be an object` };
  }
  let mode: ToolPriorityMode = DEFAULT_TOOL_PRIORITY_CONFIG.mode;
  if (raw.mode !== undefined) {
    if (
      typeof raw.mode !== "string" ||
      !(TOOL_PRIORITY_MODES as readonly string[]).includes(raw.mode)
    ) {
      return {
        ok: false,
        error: `'toolPriority.mode' must be one of: ${TOOL_PRIORITY_MODES.join(", ")}`,
      };
    }
    mode = raw.mode as ToolPriorityMode;
  }
  let hookGate: ToolPriorityHookGate = DEFAULT_TOOL_PRIORITY_CONFIG.hookGate;
  if (raw.hookGate !== undefined) {
    if (
      typeof raw.hookGate !== "string" ||
      !(TOOL_PRIORITY_HOOK_GATES as readonly string[]).includes(raw.hookGate)
    ) {
      return {
        ok: false,
        error: `'toolPriority.hookGate' must be one of: ${TOOL_PRIORITY_HOOK_GATES.join(", ")}`,
      };
    }
    hookGate = raw.hookGate as ToolPriorityHookGate;
  }
  if (raw.astCode !== undefined && typeof raw.astCode !== "boolean") {
    return { ok: false, error: `'toolPriority.astCode' must be a boolean` };
  }
  if (raw.structuredData !== undefined && typeof raw.structuredData !== "boolean") {
    return { ok: false, error: `'toolPriority.structuredData' must be a boolean` };
  }
  const extraExt = parseExtensionsList(
    raw.extraAstExtensions,
    "toolPriority.extraAstExtensions",
    false,
  );
  if (!extraExt.ok) return extraExt;
  const customRules = parseCustomRules(raw.customRules);
  if (!customRules.ok) return customRules;

  return {
    ok: true,
    value: {
      mode,
      hookGate,
      astCode: raw.astCode ?? DEFAULT_TOOL_PRIORITY_CONFIG.astCode,
      structuredData: raw.structuredData ?? DEFAULT_TOOL_PRIORITY_CONFIG.structuredData,
      extraAstExtensions: extraExt.value,
      customRules: customRules.value,
    },
  };
}
