import type { ToolPriorityConfig } from "../../core/config.ts";
import type { InspectedCommand } from "../../frontends/shell/unwrap.ts";
import type { TargetClassification, ToolIntent } from "./catalog.ts";

export interface ParsedToolCall {
  readonly invokedTool: string;
  readonly intent: ToolIntent;
  readonly classification: TargetClassification;
  readonly skipAstUpgrade: boolean;
  readonly pattern?: string;
  readonly replacement?: string;
  readonly targets: readonly string[];
  readonly rgFlags?: readonly string[];
  readonly omitDefaultLineNumber?: boolean;
  readonly findNameGlob?: string;
  readonly findExcludeGlobs?: readonly string[];
  readonly findMaxDepth?: string;
  readonly findInsensitive?: boolean;
  readonly findType?: string;
  readonly findRoots?: readonly string[];
}

export type ClassifyTargetsFn = (
  targetPaths: readonly string[],
  positiveTypeFilters: readonly string[],
  positiveGlobFilters: readonly string[],
  config: ToolPriorityConfig,
) => TargetClassification;

const GREP_INFO_FLAGS = new Set(["--version", "-V", "--help"]);
const RG_SD_INFO_FLAGS = new Set(["--version", "-V", "--help", "-h", "--type-list"]);
const DEFAULT_INFO_FLAGS = new Set(["--version", "--help"]);

export function hasInfoFlag(toolName: string, args: readonly string[]): boolean {
  const allowed =
    toolName === "grep" || toolName === "egrep" || toolName === "fgrep"
      ? GREP_INFO_FLAGS
      : toolName === "rg" || toolName === "sd"
        ? RG_SD_INFO_FLAGS
        : DEFAULT_INFO_FLAGS;
  for (const a of args) {
    if (a === "--") break;
    if (allowed.has(a)) return true;
  }
  return false;
}
const GENERAL_TEXT: TargetClassification = { category: "general-text" };

const FIND_UNSUPPORTED_PREDICATES = new Set([
  "-perm",
  "-inum",
  "-links",
  "-uid",
  "-gid",
  "-user",
  "-group",
  "-newer",
  "-anewer",
  "-cnewer",
  "-mmin",
  "-amin",
  "-cmin",
  "-mtime",
  "-atime",
  "-ctime",
  "-printf",
  "-fprintf",
  "-fls",
  "-ls",
  "-delete",
  "-ok",
  "-okdir",
  "-exec",
  "-execdir",
  "-prune",
  "-o",
  "-or",
  "(",
  ")",
  "-size",
  "-empty",
  "-mindepth",
  "-path",
  "-ipath",
  "-wholename",
  "-iwholename",
  "-regex",
  "-iregex",
  "-samefile",
  "-lname",
  "-ilname",
  "-mount",
  "-xdev",
  "-fstype",
  "-regextype",
]);

export function isRegexOnlyPattern(pattern: string | undefined): boolean {
  if (!pattern) return false;
  if (/(?:^|[^|])\|(?:$|[^|])/.test(pattern)) return true;
  if (/\(\?/.test(pattern)) return true;
  if (pattern.startsWith("^") || /(?:^|[^\\])\$$/.test(pattern)) return true;
  if (/\[(?:\^[^\]]+|[^\]]*-[^\]]*)\]/.test(pattern)) return true;
  if (/\\(?:d|D|w|W|s|S|b|B)/.test(pattern)) return true;
  if (/\.[*+?]/.test(pattern)) return true;
  return false;
}

export function isNonAstFragment(pattern: string | undefined): boolean {
  if (!pattern) return false;
  const trimmed = pattern.trim();
  if (trimmed.length === 0) return true;
  if (trimmed.startsWith("#") || trimmed.startsWith("//") || trimmed.startsWith("/*")) {
    return true;
  }
  if (trimmed.includes("://")) return true;
  if (/[=:,;({[]$/.test(trimmed)) return true;
  if (/^[=:,;)}\]]/.test(trimmed)) return true;
  if (
    /^(?:def|class|fn|func|function|import|from|export|return|if|for|while|let|const|var)$/.test(
      trimmed,
    ) ||
    /^(?:async\s+)?(?:def|class|fn|func|function|struct|enum|trait|interface|type)\s+[A-Za-z_$][A-Za-z0-9_$]*$/.test(
      trimmed,
    )
  ) {
    return true;
  }
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "(") paren++;
    else if (ch === ")") paren--;
    else if (ch === "[") bracket++;
    else if (ch === "]") bracket--;
    else if (ch === "{") brace++;
    else if (ch === "}") brace--;
    if (paren < 0 || bracket < 0 || brace < 0) return true;
  }
  return paren !== 0 || bracket !== 0 || brace !== 0;
}

export function shouldSkipAstForPattern(pattern: string | undefined): boolean {
  return isRegexOnlyPattern(pattern) || isNonAstFragment(pattern);
}

export function extractInputRedirectTargets(cmd: InspectedCommand): readonly string[] {
  const out: string[] = [];
  for (const r of cmd.redirects) {
    if (r.op !== "<") continue;
    const val = r.target.value;
    if (val.length === 0 || val === "/dev/null") continue;
    out.push(val);
  }
  return out;
}

function extractSimpleSubstitution(
  expr: string,
): { readonly from: string; readonly to: string } | null {
  const m = /(?:^|[;:\s\d$,!])s([^\s\w])((?:\\.|(?!\1).)*)\1((?:\\.|(?!\1).)*)\1[a-zA-Z0-9]*$/.exec(
    expr.trim(),
  );
  if (m === null) return null;
  const from = m[2] ?? "";
  const to = m[3] ?? "";
  if (from.length === 0) return null;
  return { from, to };
}

function hasSubstitutionScript(expr: string): boolean {
  return /(?:^|[;:\s\d$,!])s([^\s\w])/.test(expr.trim());
}

export function parseSedCommand(
  cmd: InspectedCommand,
  args: readonly string[],
  config: ToolPriorityConfig,
  classifyTargets: ClassifyTargetsFn,
): ParsedToolCall | null {
  if (hasInfoFlag("sed", args)) return null;
  const expressions: string[] = [];
  const positional: string[] = [];
  let hasScriptFile = false;
  let seenDoubleDash = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (seenDoubleDash) {
      positional.push(a);
      continue;
    }
    if (a === "--") {
      seenDoubleDash = true;
      continue;
    }
    if (a === "-f" || a === "--file" || a.startsWith("--file=")) {
      hasScriptFile = true;
      if (a === "-f" || a === "--file") i++;
      continue;
    }
    if (a === "-e" || a === "--expression") {
      const expr = args[i + 1];
      if (expr !== undefined) {
        expressions.push(expr);
        i++;
      }
      continue;
    }
    if (a.startsWith("--expression=")) {
      expressions.push(a.slice("--expression=".length));
      continue;
    }
    if (a === "-i" || a === "--in-place" || a.startsWith("--in-place=")) {
      continue;
    }
    if (a.startsWith("-") && a.length > 1) {
      if (!a.startsWith("--") && a.includes("f")) {
        hasScriptFile = true;
        i++;
      }
      continue;
    }
    positional.push(a);
  }

  if (hasScriptFile) return null;

  let targetPositionals: readonly string[];
  if (expressions.length === 0) {
    const first = positional[0];
    if (first === undefined) return null;
    expressions.push(first);
    targetPositionals = positional.slice(1);
  } else {
    targetPositionals = positional;
  }

  if (!expressions.some(hasSubstitutionScript)) {
    return null;
  }

  const sub = expressions.length === 1 ? extractSimpleSubstitution(expressions[0] ?? "") : null;
  const hasMultiSub =
    expressions.length > 1 ||
    expressions.some((e) =>
      /(?:^|;)\s*s([^\s\w])(?:\\.|(?!\1).)*\1(?:\\.|(?!\1).)*\1[a-zA-Z0-9]*\s*;/.test(e),
    );
  const skipAstUpgrade =
    hasMultiSub ||
    (sub !== null && (shouldSkipAstForPattern(sub.from) || shouldSkipAstForPattern(sub.to)));
  const targets = [...targetPositionals, ...extractInputRedirectTargets(cmd)];
  const classification = classifyTargets(targets, [], [], config);

  return {
    invokedTool: "sed",
    intent: "replace",
    classification,
    skipAstUpgrade,
    ...(sub !== null ? { pattern: sub.from, replacement: sub.to } : {}),
    targets,
  };
}

export function parseSdCommand(
  cmd: InspectedCommand,
  args: readonly string[],
  config: ToolPriorityConfig,
  classifyTargets: ClassifyTargetsFn,
): ParsedToolCall | null {
  if (hasInfoFlag("sd", args)) return null;
  const positional: string[] = [];
  let seenDoubleDash = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (seenDoubleDash) {
      positional.push(a);
      continue;
    }
    if (a === "--") {
      seenDoubleDash = true;
      continue;
    }
    if (a === "-f" || a === "--flags" || a === "-n" || a === "--max-replacements") {
      i++;
      continue;
    }
    if (a.startsWith("--flags=") || a.startsWith("--max-replacements=")) {
      continue;
    }
    if (a.startsWith("-") && a.length > 1) {
      continue;
    }
    positional.push(a);
  }

  const pattern = positional[0];
  const replacement = positional[1];
  const targets = [...positional.slice(2), ...extractInputRedirectTargets(cmd)];
  const classification = classifyTargets(targets, [], [], config);

  return {
    invokedTool: "sd",
    intent: "replace",
    classification,
    skipAstUpgrade: shouldSkipAstForPattern(pattern) || shouldSkipAstForPattern(replacement),
    ...(pattern !== undefined ? { pattern } : {}),
    ...(replacement !== undefined ? { replacement } : {}),
    targets,
  };
}

export function parseFindCommand(args: readonly string[]): ParsedToolCall | null {
  if (hasInfoFlag("find", args)) return null;
  for (const a of args) {
    if (FIND_UNSUPPORTED_PREDICATES.has(a)) {
      return null;
    }
  }

  const roots: string[] = [];
  const findExcludeGlobs: string[] = [];
  let seenPredicate = false;
  let negated = false;
  let findNameGlob: string | undefined;
  let findMaxDepth: string | undefined;
  let findInsensitive = false;
  let findType: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (!seenPredicate && !a.startsWith("-") && a !== "(" && a !== "!") {
      roots.push(a);
      continue;
    }
    seenPredicate = true;
    if (a === "-not" || a === "!") {
      negated = !negated;
      continue;
    }
    if (a === "-a" || a === "-and" || a === "-print") {
      if (negated) return null;
      continue;
    }
    if (a === "-name" || a === "-iname") {
      const val = args[i + 1];
      if (val === undefined) return null;
      if (negated) {
        findExcludeGlobs.push(val);
        if (a === "-iname") findInsensitive = true;
      } else {
        if (findNameGlob !== undefined) return null;
        findNameGlob = val;
        if (a === "-iname") findInsensitive = true;
      }
      negated = false;
      i++;
      continue;
    }
    if (a === "-type") {
      const val = args[i + 1];
      if (val === undefined || negated) return null;
      findType = val;
      i++;
      continue;
    }
    if (a === "-maxdepth") {
      const val = args[i + 1];
      if (val === undefined || negated || !/^\d+$/.test(val) || val === "0") {
        return null;
      }
      findMaxDepth = val;
      i++;
      continue;
    }
    return null;
  }

  if (negated) return null;

  return {
    invokedTool: "find",
    intent: "find-files",
    classification: GENERAL_TEXT,
    skipAstUpgrade: false,
    targets: roots,
    ...(findNameGlob !== undefined ? { findNameGlob } : {}),
    ...(findInsensitive ? { findInsensitive: true } : {}),
    ...(findExcludeGlobs.length > 0 ? { findExcludeGlobs } : {}),
    ...(findMaxDepth !== undefined ? { findMaxDepth } : {}),
    ...(findType !== undefined ? { findType } : {}),
    findRoots: roots,
  };
}

export function parseStructuredInspectCommand(
  cmd: InspectedCommand,
  args: readonly string[],
  config: ToolPriorityConfig,
  classifyTargets: ClassifyTargetsFn,
): ParsedToolCall | null {
  if (hasInfoFlag(cmd.commandName, args)) return null;
  const name = cmd.commandName;
  const isCut = name === "cut";
  const valueFlags = isCut
    ? new Set(["-b", "-c", "-f", "-d", "--bytes", "--characters", "--fields", "--delimiter"])
    : new Set(["-F", "-v", "-f", "--field-separator", "--assign", "--file"]);

  const positional: string[] = [];
  let seenDoubleDash = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (seenDoubleDash) {
      positional.push(a);
      continue;
    }
    if (a === "--") {
      seenDoubleDash = true;
      continue;
    }
    if (valueFlags.has(a)) {
      i++;
      continue;
    }
    if (a.startsWith("-") && a.length > 1) {
      if (!isCut && a.startsWith("-F") && a.length > 2) continue;
      if (!isCut && a.startsWith("-v") && a.length > 2) continue;
      if (isCut && /^-[bcfd].+/.test(a)) continue;
      continue;
    }
    positional.push(a);
  }

  const hasAwkProgFile = !isCut && args.some((a) => a === "-f" || a === "--file");
  const filePositionals = isCut || hasAwkProgFile ? positional : positional.slice(1);
  const targets = [...filePositionals, ...extractInputRedirectTargets(cmd)];
  const classification = classifyTargets(targets, [], [], config);

  if (
    classification.customRule === undefined &&
    (classification.category === "general-text" || classification.category === "ast-code")
  ) {
    return null;
  }

  return {
    invokedTool: name,
    intent: "structured-parse",
    classification,
    skipAstUpgrade: false,
    targets,
  };
}
