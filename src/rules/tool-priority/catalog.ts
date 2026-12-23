import type { CustomToolIntent, CustomToolRule, ToolPriorityConfig } from "../../core/config.ts";

export type ToolIntent = "search" | "replace" | "find-files" | "structured-parse";

export type FileCategory =
  "ast-code" | "json" | "jsonl" | "yaml" | "toml" | "xml" | "csv-tsv" | "parquet" | "general-text";

export interface TargetClassification {
  readonly category: FileCategory;
  readonly astLang?: string;
  readonly matchedExt?: string;
  readonly customRule?: CustomToolRule;
}

const AST_EXT_TO_LANG: Readonly<Record<string, string>> = {
  ".ts": "ts",
  ".mts": "ts",
  ".cts": "ts",
  ".tsx": "tsx",
  ".js": "js",
  ".mjs": "js",
  ".cjs": "js",
  ".jsx": "jsx",
  ".py": "py",
  ".pyi": "py",
  ".rs": "rs",
  ".go": "go",
  ".c": "c",
  ".h": "c",
  ".cpp": "cpp",
  ".cc": "cpp",
  ".cxx": "cpp",
  ".hpp": "cpp",
  ".hh": "cpp",
  ".hxx": "cpp",
  ".java": "java",
  ".kt": "kt",
  ".kts": "kt",
  ".cs": "cs",
  ".rb": "rb",
  ".php": "php",
  ".swift": "swift",
  ".scala": "scala",
  ".sc": "scala",
  ".lua": "lua",
  ".sh": "bash",
  ".bash": "bash",
  ".html": "html",
  ".htm": "html",
  ".css": "css",
  ".ex": "elixir",
  ".exs": "elixir",
  ".hs": "haskell",
  ".nix": "nix",
  ".dart": "dart",
  ".zig": "zig",
  ".sol": "solidity",
  ".hcl": "hcl",
  ".tf": "hcl",
};

const STRUCTURED_EXT_TO_CATEGORY: Readonly<Record<string, FileCategory>> = {
  ".json": "json",
  ".jsonl": "jsonl",
  ".ndjson": "jsonl",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".toml": "toml",
  ".xml": "xml",
  ".csv": "csv-tsv",
  ".tsv": "csv-tsv",
  ".parquet": "parquet",
};

const RG_TYPE_TO_EXT: Readonly<Record<string, string>> = {
  ts: ".ts",
  typescript: ".ts",
  tsx: ".tsx",
  js: ".js",
  javascript: ".js",
  jsx: ".jsx",
  py: ".py",
  python: ".py",
  rust: ".rs",
  rs: ".rs",
  go: ".go",
  c: ".c",
  cpp: ".cpp",
  java: ".java",
  kotlin: ".kt",
  kt: ".kt",
  csharp: ".cs",
  cs: ".cs",
  ruby: ".rb",
  rb: ".rb",
  php: ".php",
  swift: ".swift",
  scala: ".scala",
  lua: ".lua",
  sh: ".sh",
  bash: ".sh",
  html: ".html",
  css: ".css",
  elixir: ".ex",
  haskell: ".hs",
  nix: ".nix",
  dart: ".dart",
  zig: ".zig",
  tf: ".tf",
  terraform: ".tf",
  hcl: ".hcl",
  solidity: ".sol",
  json: ".json",
  jsonl: ".jsonl",
  yaml: ".yaml",
  toml: ".toml",
  xml: ".xml",
  csv: ".csv",
};

const GENERAL_MODERN_TOOLS = new Set(["rg", "fd", "fdfind", "sd"]);

export function isGeneralModernTool(tool: string): boolean {
  return GENERAL_MODERN_TOOLS.has(tool);
}

export function findCustomRuleForExt(
  ext: string,
  config: ToolPriorityConfig,
): CustomToolRule | undefined {
  for (const rule of config.customRules) {
    if (rule.extensions.includes(ext)) {
      return rule;
    }
  }
  return undefined;
}

export function classifyExtension(
  rawExt: string,
  config: ToolPriorityConfig,
): TargetClassification {
  const ext = rawExt.toLowerCase();
  const customRule = findCustomRuleForExt(ext, config);
  if (customRule !== undefined) {
    return { category: "general-text", matchedExt: ext, customRule };
  }
  const builtInLang = AST_EXT_TO_LANG[ext];
  if (builtInLang !== undefined) {
    return { category: "ast-code", astLang: builtInLang, matchedExt: ext };
  }
  if (config.extraAstExtensions.includes(ext)) {
    return { category: "ast-code", astLang: ext.slice(1), matchedExt: ext };
  }
  const structCat = STRUCTURED_EXT_TO_CATEGORY[ext];
  if (structCat !== undefined) {
    return { category: structCat, matchedExt: ext };
  }
  return { category: "general-text", matchedExt: ext };
}

export function classifyRipgrepType(
  rawType: string,
  config: ToolPriorityConfig,
): TargetClassification {
  const norm = rawType.trim().toLowerCase();
  const mappedExt = RG_TYPE_TO_EXT[norm];
  if (mappedExt !== undefined) {
    return classifyExtension(mappedExt, config);
  }
  const asExt = norm.startsWith(".") ? norm : `.${norm}`;
  if (
    findCustomRuleForExt(asExt, config) !== undefined ||
    config.extraAstExtensions.includes(asExt)
  ) {
    return classifyExtension(asExt, config);
  }
  return { category: "general-text" };
}

function isCustomIntentMatch(rule: CustomToolRule, intent: ToolIntent): boolean {
  if (intent === "find-files") return false;
  if (rule.intents === undefined) return true;
  return rule.intents.includes(intent as CustomToolIntent);
}

export function getPriorityTiers(
  intent: ToolIntent,
  classification: TargetClassification,
  config: ToolPriorityConfig,
): readonly (readonly string[])[] | null {
  if (
    classification.customRule !== undefined &&
    isCustomIntentMatch(classification.customRule, intent)
  ) {
    return classification.customRule.tiers;
  }

  const cat = classification.category;

  if (intent === "find-files") {
    return [["fd", "fdfind"], ["find"]];
  }

  if (intent === "search") {
    const legacy = ["grep", "egrep", "fgrep"];
    if (cat === "ast-code" && config.astCode) {
      return [["ast-grep"], ["rg"], legacy];
    }
    if (config.structuredData) {
      if (cat === "json") return [["jq"], ["rg"], legacy];
      if (cat === "jsonl") return [["jq", "duckdb", "mlr"], ["rg"], legacy];
      if (cat === "yaml" || cat === "toml") return [["yq"], ["rg"], legacy];
      if (cat === "xml") return [["yq", "xmllint"], ["rg"], legacy];
      if (cat === "csv-tsv") return [["duckdb", "mlr"], ["rg"], legacy];
      if (cat === "parquet") return [["duckdb"], ["rg"], legacy];
    }
    return [["rg"], legacy];
  }

  if (intent === "replace") {
    if (cat === "ast-code" && config.astCode) {
      return [["ast-grep"], ["sd"], ["sed"]];
    }
    if (config.structuredData) {
      if (cat === "json") return [["jq"], ["sd"], ["sed"]];
      if (cat === "yaml" || cat === "toml" || cat === "xml") return [["yq"], ["sd"], ["sed"]];
    }
    return [["sd"], ["sed"]];
  }

  // intent === "structured-parse" (awk/gawk/mawk/nawk/cut)
  if (!config.structuredData) {
    return null;
  }
  const parseLegacy = ["awk", "gawk", "mawk", "nawk", "cut"];
  if (cat === "json") return [["jq"], parseLegacy];
  if (cat === "jsonl") return [["jq", "duckdb", "mlr"], parseLegacy];
  if (cat === "yaml" || cat === "toml") return [["yq"], parseLegacy];
  if (cat === "xml") return [["yq", "xmllint"], parseLegacy];
  if (cat === "csv-tsv") return [["duckdb", "mlr"], parseLegacy];
  if (cat === "parquet") return [["duckdb"], parseLegacy];
  return null;
}
