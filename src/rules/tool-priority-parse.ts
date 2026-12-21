import path from "node:path";
import type { ToolPriorityConfig } from "../core/config.ts";
import type { InspectedCommand } from "../frontends/shell/unwrap.ts";
import {
  classifyExtension,
  classifyRipgrepType,
  type TargetClassification,
} from "./tool-priority-catalog.ts";
import {
  extractInputRedirectTargets,
  hasInfoFlag,
  type ParsedToolCall,
  parseFindCommand,
  parseSdCommand,
  parseSedCommand,
  parseStructuredInspectCommand,
  shouldSkipAstForPattern,
} from "./tool-priority-parse-ops.ts";

export type { ParsedToolCall };

const GENERAL_TEXT: TargetClassification = { category: "general-text" };

const GREP_SHORT_VALUE_FLAGS = new Set(["e", "f", "m", "A", "B", "C", "d", "D"]);
const GREP_LONG_VALUE_FLAGS = new Set([
  "--regexp",
  "--file",
  "--max-count",
  "--after-context",
  "--before-context",
  "--context",
  "--include",
  "--exclude",
  "--exclude-from",
  "--exclude-dir",
  "--label",
  "--color",
  "--colour",
  "--directories",
  "--devices",
  "--binary-files",
]);

const RG_SHORT_VALUE_FLAGS = new Set([
  "e",
  "f",
  "m",
  "A",
  "B",
  "C",
  "g",
  "t",
  "T",
  "r",
  "M",
  "d",
  "j",
  "E",
]);
const RG_LONG_VALUE_FLAGS = new Set([
  "--regexp",
  "--file",
  "--max-count",
  "--after-context",
  "--before-context",
  "--context",
  "--glob",
  "--iglob",
  "--type",
  "--type-not",
  "--type-add",
  "--replace",
  "--max-columns",
  "--max-depth",
  "--threads",
  "--encoding",
  "--color",
  "--colors",
  "--context-separator",
  "--field-context-separator",
  "--field-match-separator",
  "--max-filesize",
  "--sort",
  "--sortr",
  "--pre",
  "--pre-glob",
  "--path-separator",
  "--hostname-bin",
  "--engine",
]);

export function extractExtFromPath(raw: string): string | null {
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed === "-" ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.endsWith("/") ||
    trimmed.endsWith("\\") ||
    trimmed.startsWith("/dev/") ||
    trimmed.includes("://")
  ) {
    return null;
  }
  const normalized = trimmed.replace(/\\/g, "/");
  const base = path.posix.basename(normalized);
  if (base.length === 0 || base === "." || base === "..") {
    return null;
  }
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx <= 0) {
    return null;
  }
  const ext = base.slice(dotIdx).toLowerCase();
  if (ext.length <= 1 || /[*?[\]{}]/.test(ext)) {
    return null;
  }
  return ext;
}

export function extractExtsFromGlob(glob: string): readonly string[] {
  const trimmed = glob.trim();
  if (trimmed.length === 0 || trimmed.startsWith("!")) {
    return [];
  }
  const braceMatch = /\{([^{}]+)\}$/.exec(trimmed);
  if (braceMatch !== null) {
    const inner = braceMatch[1] ?? "";
    const out: string[] = [];
    for (const part of inner.split(",")) {
      const clean = part.trim().toLowerCase();
      if (clean.length === 0 || /[*?[\]/\\]/.test(clean)) continue;
      out.push(clean.startsWith(".") ? clean : `.${clean}`);
    }
    return out;
  }
  const single = extractExtFromPath(trimmed);
  return single !== null ? [single] : [];
}

function sameClassification(a: TargetClassification, b: TargetClassification): boolean {
  return a.category === b.category && a.astLang === b.astLang && a.customRule === b.customRule;
}

function isRecognizedClassification(c: TargetClassification): boolean {
  return c.category !== "general-text" || c.customRule !== undefined;
}

function unifyClassifications(items: readonly TargetClassification[]): TargetClassification {
  if (items.length === 0) return GENERAL_TEXT;
  const first = items[0];
  if (first === undefined || !isRecognizedClassification(first)) {
    return GENERAL_TEXT;
  }
  for (let i = 1; i < items.length; i++) {
    const item = items[i];
    if (item === undefined || !sameClassification(first, item)) {
      return GENERAL_TEXT;
    }
  }
  return first;
}

export function classifyTargetSignals(
  targetPaths: readonly string[],
  positiveTypeFilters: readonly string[],
  positiveGlobFilters: readonly string[],
  config: ToolPriorityConfig,
): TargetClassification {
  const hasExplicitFilters = positiveTypeFilters.length > 0 || positiveGlobFilters.length > 0;
  if (hasExplicitFilters) {
    const filterClasses: TargetClassification[] = [];
    for (const t of positiveTypeFilters) {
      filterClasses.push(classifyRipgrepType(t, config));
    }
    for (const g of positiveGlobFilters) {
      const exts = extractExtsFromGlob(g);
      if (exts.length === 0) {
        return GENERAL_TEXT;
      }
      for (const ext of exts) {
        filterClasses.push(classifyExtension(ext, config));
      }
    }
    return unifyClassifications(filterClasses);
  }

  if (targetPaths.length === 0) {
    return GENERAL_TEXT;
  }

  const targetClasses: TargetClassification[] = [];
  for (const target of targetPaths) {
    const ext = extractExtFromPath(target);
    if (ext === null) {
      return GENERAL_TEXT;
    }
    targetClasses.push(classifyExtension(ext, config));
  }
  return unifyClassifications(targetClasses);
}

function parseSearchCommand(
  cmd: InspectedCommand,
  args: readonly string[],
  config: ToolPriorityConfig,
): ParsedToolCall | null {
  const name = cmd.commandName;
  const isRg = name === "rg";
  if (hasInfoFlag(args)) return null;
  if (isRg && args.includes("--files")) return null;

  const shortVal = isRg ? RG_SHORT_VALUE_FLAGS : GREP_SHORT_VALUE_FLAGS;
  const longVal = isRg ? RG_LONG_VALUE_FLAGS : GREP_LONG_VALUE_FLAGS;
  const positiveTypes: string[] = [];
  const positiveGlobs: string[] = [];
  const explicitPatterns: string[] = [];
  const positional: string[] = [];
  const rgFlags: string[] = [];
  let hasExplicitPatternFlag = false;
  let hasLineNumberFlag = false;
  let suppressDefaultLineNumber = false;
  let skipAstUpgrade = name === "fgrep";
  let seenDoubleDash = false;

  const pushRgFlag = (flag: string): void => {
    if (!rgFlags.includes(flag)) {
      rgFlags.push(flag);
    }
  };
  if (name === "fgrep") {
    pushRgFlag("-F");
  }

  const recordLongFlag = (flag: string, val: string | undefined): void => {
    if (flag === "--regexp" || flag === "--file") hasExplicitPatternFlag = true;
    if (flag === "--regexp" && val !== undefined) explicitPatterns.push(val);
    if (!isRg) {
      if (flag === "--line-number") hasLineNumberFlag = true;
      else if (flag === "--invert-match") {
        pushRgFlag("-v");
        suppressDefaultLineNumber = true;
      } else if (flag === "--fixed-strings") pushRgFlag("-F");
      else if (flag === "--ignore-case") pushRgFlag("-i");
      else if (flag === "--word-regexp") pushRgFlag("-w");
      else if (flag === "--line-regexp") pushRgFlag("-x");
      else if (flag === "--count") {
        pushRgFlag("-c");
        suppressDefaultLineNumber = true;
      } else if (flag === "--files-with-matches") {
        pushRgFlag("-l");
        suppressDefaultLineNumber = true;
      } else if (flag === "--files-without-match") {
        pushRgFlag("--files-without-match");
        suppressDefaultLineNumber = true;
      } else if (flag === "--only-matching") {
        pushRgFlag("-o");
        suppressDefaultLineNumber = true;
      } else if (flag === "--quiet" || flag === "--silent") {
        pushRgFlag("-q");
        suppressDefaultLineNumber = true;
      } else if (flag === "--perl-regexp") pushRgFlag("-P");
      else if (flag === "--after-context" && val !== undefined) rgFlags.push("-A", val);
      else if (flag === "--before-context" && val !== undefined) rgFlags.push("-B", val);
      else if (flag === "--context" && val !== undefined) rgFlags.push("-C", val);
      else if (flag === "--max-count" && val !== undefined) rgFlags.push("-m", val);
    }
    if (
      flag === "--fixed-strings" ||
      flag === "--invert-match" ||
      flag === "--count" ||
      flag === "--count-matches" ||
      flag === "--files-with-matches" ||
      flag === "--files-without-match" ||
      flag === "--word-regexp" ||
      flag === "--line-regexp" ||
      flag === "--perl-regexp" ||
      flag === "--pcre2" ||
      flag === "--ignore-case" ||
      flag === "--only-matching" ||
      flag === "--quiet" ||
      flag === "--silent" ||
      flag === "--multiline" ||
      flag === "--stats" ||
      flag === "--vimgrep" ||
      flag === "--passthru" ||
      flag === "--after-context" ||
      flag === "--before-context" ||
      flag === "--context"
    ) {
      skipAstUpgrade = true;
    }
    if (val === undefined) return;
    if (flag === "--type" && isRg) positiveTypes.push(val);
    if ((flag === "--glob" || flag === "--iglob") && isRg && !val.startsWith("!")) {
      positiveGlobs.push(val);
    }
    if (flag === "--include" && !isRg && !val.startsWith("!")) {
      positiveGlobs.push(val);
    }
  };

  const recordShortChar = (ch: string, val: string | undefined): void => {
    if (ch === "e" || ch === "f") hasExplicitPatternFlag = true;
    if (ch === "e" && val !== undefined) explicitPatterns.push(val);
    if (!isRg) {
      if (ch === "n") hasLineNumberFlag = true;
      else if (ch === "v") {
        pushRgFlag("-v");
        suppressDefaultLineNumber = true;
      } else if (ch === "F") pushRgFlag("-F");
      else if (ch === "i") pushRgFlag("-i");
      else if (ch === "w") pushRgFlag("-w");
      else if (ch === "x") pushRgFlag("-x");
      else if (ch === "c") {
        pushRgFlag("-c");
        suppressDefaultLineNumber = true;
      } else if (ch === "l") {
        pushRgFlag("-l");
        suppressDefaultLineNumber = true;
      } else if (ch === "L") {
        pushRgFlag("--files-without-match");
        suppressDefaultLineNumber = true;
      } else if (ch === "o") {
        pushRgFlag("-o");
        suppressDefaultLineNumber = true;
      } else if (ch === "q") {
        pushRgFlag("-q");
        suppressDefaultLineNumber = true;
      } else if (ch === "P") pushRgFlag("-P");
      else if ((ch === "A" || ch === "B" || ch === "C" || ch === "m") && val !== undefined) {
        rgFlags.push(`-${ch}`, val);
      }
    }
    if (
      ch === "F" ||
      ch === "v" ||
      ch === "c" ||
      ch === "l" ||
      ch === "L" ||
      ch === "w" ||
      ch === "x" ||
      ch === "q" ||
      ch === "P" ||
      ch === "i" ||
      ch === "o" ||
      ch === "U" ||
      ch === "A" ||
      ch === "B" ||
      ch === "C"
    ) {
      skipAstUpgrade = true;
    }
    if (ch === "t" && isRg && val !== undefined) positiveTypes.push(val);
    if (ch === "g" && isRg && val !== undefined && !val.startsWith("!")) {
      positiveGlobs.push(val);
    }
  };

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
    if (a.startsWith("--")) {
      const eqIdx = a.indexOf("=");
      if (eqIdx > 0) {
        recordLongFlag(a.slice(0, eqIdx), a.slice(eqIdx + 1));
      } else if (longVal.has(a)) {
        const val = args[i + 1];
        recordLongFlag(a, val);
        if (val !== undefined) i++;
      } else {
        recordLongFlag(a, undefined);
      }
      continue;
    }
    if (a.startsWith("-") && a.length > 1) {
      for (let j = 1; j < a.length; j++) {
        const ch = a[j] ?? "";
        if (shortVal.has(ch)) {
          const rest = a.slice(j + 1);
          if (rest.length > 0) {
            recordShortChar(ch, rest);
          } else {
            const nextVal = args[i + 1];
            recordShortChar(ch, nextVal);
            if (nextVal !== undefined) i++;
          }
          break;
        }
        recordShortChar(ch, undefined);
      }
      continue;
    }
    positional.push(a);
  }

  const pattern = hasExplicitPatternFlag ? undefined : positional[0];
  if (shouldSkipAstForPattern(pattern) || explicitPatterns.some(shouldSkipAstForPattern)) {
    skipAstUpgrade = true;
  }
  const pathPositionals = hasExplicitPatternFlag ? positional : positional.slice(1);
  const targets = [...pathPositionals, ...extractInputRedirectTargets(cmd)];
  const classification = classifyTargetSignals(targets, positiveTypes, positiveGlobs, config);

  const omitDefaultLineNumber = suppressDefaultLineNumber && !hasLineNumberFlag;

  return {
    invokedTool: name,
    intent: "search",
    classification,
    skipAstUpgrade,
    ...(pattern !== undefined ? { pattern } : {}),
    ...(rgFlags.length > 0 ? { rgFlags } : {}),
    ...(omitDefaultLineNumber ? { omitDefaultLineNumber: true } : {}),
    targets,
  };
}

export function parseToolPriorityCall(
  cmd: InspectedCommand,
  config: ToolPriorityConfig,
): ParsedToolCall | null {
  const name = cmd.commandName;
  const args = cmd.args.map((w) => w.value);

  if (name === "grep" || name === "egrep" || name === "fgrep" || name === "rg") {
    return parseSearchCommand(cmd, args, config);
  }
  if (name === "sed") {
    return parseSedCommand(cmd, args, config, classifyTargetSignals);
  }
  if (name === "sd") {
    return parseSdCommand(cmd, args, config, classifyTargetSignals);
  }
  if (name === "find") {
    return parseFindCommand(args);
  }
  if (name === "awk" || name === "gawk" || name === "mawk" || name === "nawk" || name === "cut") {
    return parseStructuredInspectCommand(cmd, args, config, classifyTargetSignals);
  }
  return null;
}
