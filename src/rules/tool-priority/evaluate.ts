import type { DiagnosticCode } from "../../core/codes.ts";
import type { ToolAvailability } from "../../core/config/tool-probe.ts";
import type { CmConfig } from "../../core/config.ts";
import { type Diagnostic, formatShellRepro } from "../../core/diagnostics/diagnostic.ts";
import type { InspectedCommand } from "../../frontends/shell/unwrap.ts";
import { getPriorityTiers, isGeneralModernTool, type TargetClassification } from "./catalog.ts";
import { extractExtFromPath, type ParsedToolCall, parseToolPriorityCall } from "./parse.ts";

export interface PriorityResolution {
  readonly code: DiagnosticCode;
  readonly optimalTool: string;
  readonly optimalTools: readonly string[];
  readonly effectiveTiers: readonly (readonly string[])[];
}

const DOMAIN_STRUCTURAL_TOOLS = new Set(["ast-grep", "jq", "yq", "xmllint", "duckdb", "mlr"]);

export function quoteShellArg(val: string): string {
  if (val.length > 0 && /^[a-zA-Z0-9_./:@+-]+$/.test(val)) {
    return val;
  }
  if (/^~[a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9_./:@+-]*)?$/.test(val)) {
    return val;
  }
  const tildeSlash = /^(~[a-zA-Z0-9_.-]*\/)(.+)$/.exec(val);
  if (tildeSlash !== null) {
    const prefix = tildeSlash[1] ?? "";
    const rest = tildeSlash[2] ?? "";
    return `${prefix}'${rest.replace(/'/g, "'\\''")}'`;
  }
  return `'${val.replace(/'/g, "'\\''")}'`;
}

export function resolveOptimalTier(
  tiers: readonly (readonly string[])[],
  invokedTool: string,
  availability: ToolAvailability,
  skipAstUpgrade: boolean,
  canFallbackToGeneralText = true,
): {
  readonly optimalTools: readonly string[];
  readonly effectiveTiers: readonly (readonly string[])[];
} | null {
  const effectiveTiers: (readonly string[])[] = [];
  for (const tier of tiers) {
    const filtered = skipAstUpgrade
      ? tier.filter((t) =>
          canFallbackToGeneralText ? !DOMAIN_STRUCTURAL_TOOLS.has(t) : t !== "ast-grep",
        )
      : tier;
    if (filtered.length > 0) {
      effectiveTiers.push(filtered);
    }
  }

  let invokedTierIdx = -1;
  for (let i = 0; i < effectiveTiers.length; i++) {
    if (effectiveTiers[i]?.includes(invokedTool)) {
      invokedTierIdx = i;
      break;
    }
  }
  if (invokedTierIdx <= 0) {
    return null;
  }

  for (let i = 0; i < invokedTierIdx; i++) {
    const tier = effectiveTiers[i] ?? [];
    const availableInTier = tier.filter((t) => availability.has(t));
    if (availableInTier.length > 0) {
      return {
        optimalTools: availableInTier,
        effectiveTiers,
      };
    }
  }

  return null;
}

function selectDiagnosticCode(
  optimalTools: readonly string[],
  classification: TargetClassification,
): DiagnosticCode {
  if (classification.customRule === undefined && optimalTools.every(isGeneralModernTool)) {
    return "W203";
  }
  return "W204";
}

function buildFixCommand(bestTool: string, parsed: ParsedToolCall): string {
  const targetStr = parsed.targets.length > 0 ? parsed.targets.map(quoteShellArg).join(" ") : "";

  if (bestTool === "ast-grep") {
    const pat = quoteShellArg(parsed.pattern ?? "<pattern>");
    const targetOrDot = targetStr.length > 0 ? targetStr : ".";
    if (parsed.intent === "replace") {
      const rep = quoteShellArg(parsed.replacement ?? "<replacement>");
      return `ast-grep run -p ${pat} -r ${rep} -U ${targetOrDot}`;
    }
    const needsExplicitLang =
      parsed.classification.astLang !== undefined &&
      (parsed.targets.length === 0 || parsed.targets.some((t) => extractExtFromPath(t) === null));
    const langFlag =
      needsExplicitLang && parsed.classification.astLang !== undefined
        ? ` -l ${parsed.classification.astLang}`
        : "";
    return `ast-grep run${langFlag} -p ${pat} ${targetOrDot}`;
  }

  if (bestTool === "rg") {
    const pat = quoteShellArg(parsed.pattern ?? "<pattern>");
    const parts: string[] = ["rg"];
    if (!parsed.omitDefaultLineNumber) {
      parts.push("-n");
    }
    if (parsed.rgFlags !== undefined) {
      for (const f of parsed.rgFlags) {
        parts.push(f);
      }
    }
    parts.push(pat);
    if (targetStr.length > 0) {
      parts.push(targetStr);
    }
    return parts.join(" ");
  }

  if (bestTool === "sd") {
    const pat = quoteShellArg(parsed.pattern ?? "<find>");
    const rep = quoteShellArg(parsed.replacement ?? "<replace>");
    return targetStr.length > 0 ? `sd ${pat} ${rep} ${targetStr}` : `sd ${pat} ${rep}`;
  }

  if (bestTool === "fd" || bestTool === "fdfind") {
    const parts: string[] = [bestTool];
    const hasRoots = parsed.findRoots !== undefined && parsed.findRoots.length > 0;
    const hasExcludes = parsed.findExcludeGlobs !== undefined && parsed.findExcludeGlobs.length > 0;
    if (parsed.findNameGlob !== undefined) {
      parts.push("-g", quoteShellArg(parsed.findNameGlob));
      if (parsed.findInsensitive) parts.push("-i");
    } else if (hasRoots || hasExcludes) {
      parts.push("-g", "'*'");
      if (parsed.findInsensitive) parts.push("-i");
    }
    if (parsed.findExcludeGlobs !== undefined) {
      for (const ex of parsed.findExcludeGlobs) {
        parts.push("-E", quoteShellArg(ex));
      }
    }
    if (parsed.findMaxDepth !== undefined) {
      parts.push("-d", quoteShellArg(parsed.findMaxDepth));
    }
    if (parsed.findType !== undefined) {
      parts.push("-t", quoteShellArg(parsed.findType));
    }
    if (parsed.findRoots !== undefined && hasRoots) {
      for (const r of parsed.findRoots) {
        parts.push(quoteShellArg(r));
      }
    }
    return parts.length > 1 ? parts.join(" ") : `${bestTool} ...`;
  }

  if (bestTool === "jq") {
    return targetStr.length > 0 ? `jq '<query>' ${targetStr}` : `jq '<query>'`;
  }

  if (bestTool === "yq") {
    return targetStr.length > 0 ? `yq '<query>' ${targetStr}` : `yq '<query>'`;
  }

  if (bestTool === "duckdb") {
    const first = parsed.targets[0] ?? "data.parquet";
    const escaped = first.replace(/'/g, "''");
    return `duckdb -c "SELECT * FROM '${escaped}' LIMIT 20"`;
  }

  if (bestTool === "mlr") {
    const fmtFlag = parsed.classification.category === "jsonl" ? "--jsonl" : "--csv";
    return targetStr.length > 0 ? `mlr ${fmtFlag} head -n 20 ${targetStr}` : `mlr ${fmtFlag} cat`;
  }

  if (bestTool === "xmllint") {
    return targetStr.length > 0
      ? `xmllint --xpath '<xpath>' ${targetStr}`
      : `xmllint --xpath '<xpath>' -`;
  }

  return targetStr.length > 0 ? `${bestTool} ... ${targetStr}` : `${bestTool} ...`;
}

function formatPriorityNote(
  parsed: ParsedToolCall,
  effectiveTiers: readonly (readonly string[])[],
  availability: ToolAvailability,
): string {
  const tierLabels = effectiveTiers.map((t) => t.join("/")).join(" > ");
  const availableList: string[] = [];
  for (const tier of effectiveTiers) {
    for (const tool of tier) {
      if (availability.has(tool) && !availableList.includes(tool)) {
        availableList.push(tool);
      }
    }
  }
  const targetLabel = parsed.classification.matchedExt ?? parsed.classification.category;
  return `priority[${parsed.intent}:${targetLabel}]: ${tierLabels} (available: ${availableList.join(", ") || "none"})`;
}

export function evaluateToolPriority(
  cmd: InspectedCommand,
  config: CmConfig,
  availability: ToolAvailability,
  fullCommand: string,
  coInvokedTools?: ReadonlySet<string>,
): Diagnostic | null {
  if (config.toolPriority.mode === "off") {
    return null;
  }

  const parsed = parseToolPriorityCall(cmd, config.toolPriority);
  if (parsed === null) {
    return null;
  }

  const tiers = getPriorityTiers(parsed.intent, parsed.classification, config.toolPriority);
  if (tiers === null) {
    return null;
  }

  const canFallbackToGeneralText =
    parsed.classification.customRule === undefined && parsed.classification.category !== "parquet";

  const resolved = resolveOptimalTier(
    tiers,
    parsed.invokedTool,
    availability,
    parsed.skipAstUpgrade,
    canFallbackToGeneralText,
  );
  if (resolved === null) {
    return null;
  }

  if (
    canFallbackToGeneralText &&
    coInvokedTools !== undefined &&
    isGeneralModernTool(parsed.invokedTool) &&
    resolved.optimalTools.some((t) => coInvokedTools.has(t))
  ) {
    return null;
  }

  const bestTool = resolved.optimalTools[0];
  if (bestTool === undefined) {
    return null;
  }

  const code = selectDiagnosticCode(resolved.optimalTools, parsed.classification);
  const argVals = cmd.args.map((w) => w.value);
  const snippet = `${cmd.commandName} ${argVals.join(" ")}`.trim();
  const targetHint =
    parsed.classification.category === "general-text"
      ? ""
      : ` for ${parsed.classification.matchedExt ?? parsed.classification.category}`;

  return {
    code,
    severity: "warn",
    span: cmd.span,
    message: `prefer '${bestTool}' over '${parsed.invokedTool}'${targetHint}`,
    snippet,
    notes: [formatPriorityNote(parsed, resolved.effectiveTiers, availability)],
    fix: buildFixCommand(bestTool, parsed),
    repro: formatShellRepro(fullCommand),
  };
}
