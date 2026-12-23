import { closeSync, openSync, readSync, statSync } from "node:fs";
import path from "node:path";
import { parseShell } from "../../frontends/shell/parser.ts";
import {
  checkGlobalPreconditions,
  isAscii7BitBytes,
  isAscii7BitString,
  isSafePosixIgnoreCaseLocale,
  isVirtualPath,
  quoteLiteralShellArg,
  scanClosedSingleLineSimpleCommand,
} from "./admission-lex.ts";

export const MAX_GREP_SCAN_BYTES = 16 * 1024 * 1024;
const PLAIN_NON_F_PAT_RE = /^[A-Za-z0-9_ /:=-]+$/;
const FATAL_UTF8 = new TextDecoder("utf-8", { fatal: true });

export interface W203AdmitOptions {
  readonly cwd: string;
  readonly cwdUncertain?: boolean;
  readonly env?: NodeJS.ProcessEnv;
}

export interface W203AdmissionResult {
  readonly admissible: boolean;
  readonly family?: "sed" | "grep";
  readonly startOffset?: number;
  readonly endOffset?: number;
  readonly replacement?: string;
  readonly expectedArgv?: readonly string[];
  readonly trailingComment?: string;
  readonly reason?: string;
}

interface ParsedGrepFlags {
  readonly ok: boolean;
  readonly matcher: "F" | "E" | "G" | null;
  readonly ignoreCase: boolean;
  readonly invert: boolean;
  readonly lineRegexp: boolean;
  readonly lineNumber: boolean | null;
  readonly withFilename: boolean | null;
  readonly mode: "q" | "l" | "o" | null;
  readonly textMode: boolean;
  readonly pattern: string;
  readonly files: readonly string[];
  readonly reason?: string;
}

function parseGrepArgs(tokens: readonly string[]): ParsedGrepFlags {
  let matcher: "F" | "E" | "G" | null = null;
  let ignoreCase = false;
  let invert = false;
  let lineRegexp = false;
  let lineNumber: boolean | null = null;
  let withFilename: boolean | null = null;
  let mode: "q" | "l" | "o" | null = null;
  let textMode = false;
  let explicitPattern: string | null = null;
  let seenDoubleDash = false;
  let i = 1;

  const fail = (reason: string): ParsedGrepFlags => ({
    ok: false,
    matcher: null,
    ignoreCase: false,
    invert: false,
    lineRegexp: false,
    lineNumber: null,
    withFilename: null,
    mode: null,
    textMode: false,
    pattern: "",
    files: [],
    reason,
  });

  const applyShortFlag = (ch: string): string | null => {
    if (ch === "F" || ch === "E" || ch === "G") {
      if (matcher !== null && matcher !== ch) return `conflicting matchers -${matcher}/-${ch}`;
      matcher = ch;
      return null;
    }
    if (ch === "i") {
      ignoreCase = true;
      return null;
    }
    if (ch === "v") {
      invert = true;
      return null;
    }
    if (ch === "x") {
      lineRegexp = true;
      return null;
    }
    if (ch === "n") {
      lineNumber = true;
      return null;
    }
    if (ch === "H") {
      withFilename = true;
      return null;
    }
    if (ch === "h") {
      withFilename = false;
      return null;
    }
    if (ch === "a") {
      textMode = true;
      return null;
    }
    if (ch === "q" || ch === "l" || ch === "o") {
      if (mode !== null && mode !== ch) return `conflicting output modes -${mode}/-${ch}`;
      mode = ch;
      return null;
    }
    return `unsupported grep flag -${ch}`;
  };

  while (i < tokens.length) {
    const t = tokens[i] ?? "";
    if (t === "--") {
      seenDoubleDash = true;
      i++;
      break;
    }
    if (t === "-e" || t === "--regexp") {
      if (explicitPattern !== null) return fail("multiple -e patterns unsupported");
      const next = tokens[i + 1];
      if (next === undefined) return fail("missing argument for -e");
      explicitPattern = next;
      i += 2;
      continue;
    }
    if (t === "--fixed-strings") {
      const err = applyShortFlag("F");
      if (err !== null) return fail(err);
      i++;
      continue;
    }
    if (t === "--extended-regexp") {
      const err = applyShortFlag("E");
      if (err !== null) return fail(err);
      i++;
      continue;
    }
    if (t === "--basic-regexp") {
      const err = applyShortFlag("G");
      if (err !== null) return fail(err);
      i++;
      continue;
    }
    if (t === "--ignore-case") {
      ignoreCase = true;
      i++;
      continue;
    }
    if (t === "--invert-match") {
      invert = true;
      i++;
      continue;
    }
    if (t === "--line-regexp") {
      lineRegexp = true;
      i++;
      continue;
    }
    if (t === "--line-number") {
      lineNumber = true;
      i++;
      continue;
    }
    if (t === "--with-filename") {
      withFilename = true;
      i++;
      continue;
    }
    if (t === "--no-filename") {
      withFilename = false;
      i++;
      continue;
    }
    if (t === "--files-with-matches") {
      const err = applyShortFlag("l");
      if (err !== null) return fail(err);
      i++;
      continue;
    }
    if (t === "--quiet" || t === "--silent") {
      const err = applyShortFlag("q");
      if (err !== null) return fail(err);
      i++;
      continue;
    }
    if (t === "--only-matching") {
      const err = applyShortFlag("o");
      if (err !== null) return fail(err);
      i++;
      continue;
    }
    if (t === "--text") {
      textMode = true;
      i++;
      continue;
    }
    if (t.startsWith("--")) {
      return fail(`unsupported grep long flag ${t}`);
    }
    if (t.startsWith("-") && t.length > 1) {
      for (let j = 1; j < t.length; j++) {
        const err = applyShortFlag(t[j] ?? "");
        if (err !== null) return fail(err);
      }
      i++;
      continue;
    }
    break;
  }

  let pattern = explicitPattern;
  if (pattern === null) {
    if (i >= tokens.length) return fail("missing grep pattern");
    const first = tokens[i] ?? "";
    if (!seenDoubleDash && first.startsWith("-")) return fail("pattern starts with dash");
    pattern = first;
    i++;
  }
  const files = tokens.slice(i);
  if (files.length < 1) return fail("stdin grep deferred");
  for (const f of files) {
    if (f === "-" || f.startsWith("-") || isVirtualPath(f)) {
      return fail(`unsupported grep target file: ${f}`);
    }
  }
  if (mode === "o" && invert) return fail("conflicting -o and -v");
  if (pattern.length === 0 || pattern.includes("\n") || pattern.includes("\0")) {
    return fail("empty or multiline pattern");
  }
  if (matcher !== "F" && !PLAIN_NON_F_PAT_RE.test(pattern)) {
    return fail("non-fixed pattern contains regex metacharacters");
  }
  return {
    ok: true,
    matcher,
    ignoreCase,
    invert,
    lineRegexp,
    lineNumber,
    withFilename,
    mode,
    textMode,
    pattern,
    files,
  };
}

function scanRegularFileForRg(
  absPath: string,
  textMode: boolean,
  ignoreCase: boolean,
): string | null {
  let st: ReturnType<typeof statSync>;
  try {
    st = statSync(absPath);
  } catch (err) {
    void err;
    return "target file stat failed";
  }
  if (!st.isFile()) return "target is not a regular file";
  if (st.size > MAX_GREP_SCAN_BYTES) return "target exceeds 16 MiB scan limit";
  const fd = openSync(absPath, "r");
  try {
    const buf = new Uint8Array(st.size);
    let offset = 0;
    while (offset < st.size) {
      const got = readSync(fd, buf, offset, st.size - offset, offset);
      if (got <= 0) break;
      offset += got;
    }
    const slice = offset === st.size ? buf : buf.subarray(0, offset);
    if (!textMode) {
      if (slice.includes(0)) return "target contains NUL byte without -a";
      try {
        FATAL_UTF8.decode(slice);
      } catch (err) {
        void err;
        return "target is not valid UTF-8 without -a";
      }
    }
    if (ignoreCase && !isAscii7BitBytes(slice)) {
      return "target contains non-ASCII byte under -i";
    }
    return null;
  } finally {
    closeSync(fd);
  }
}

export function runSynthesizeAdmissibleRg(
  raw: string,
  opts: W203AdmitOptions,
): W203AdmissionResult {
  const env = opts.env ?? process.env;
  if (opts.cwdUncertain) return { admissible: false, reason: "cwd uncertain" };
  if ((env.GREP_OPTIONS ?? "").length > 0) return { admissible: false, reason: "GREP_OPTIONS set" };
  const parsed = parseShell(raw, "w203-grep");
  const globalErr = checkGlobalPreconditions(raw, parsed.issues.length, parsed.root);
  if (globalErr !== null) return { admissible: false, reason: globalErr };

  const scan = scanClosedSingleLineSimpleCommand(raw);
  if (!scan.ok) return { admissible: false, reason: scan.reason ?? "closed scan failed" };
  const w0 = scan.tokens[0];
  if (w0 === undefined || w0.form !== "A" || w0.raw !== "grep") {
    return { admissible: false, reason: "command head is not bare 'grep'" };
  }

  const flags = parseGrepArgs(scan.tokens.map((t) => t.value));
  if (!flags.ok) return { admissible: false, reason: flags.reason ?? "grep flags inadmissible" };
  if (flags.ignoreCase) {
    if (!isAscii7BitString(flags.pattern)) {
      return { admissible: false, reason: "non-ASCII pattern under -i" };
    }
    if (!isSafePosixIgnoreCaseLocale(env)) {
      return { admissible: false, reason: "unsafe or Turkic locale under -i" };
    }
  }
  for (const rel of flags.files) {
    const abs = path.resolve(opts.cwd, rel);
    const err = scanRegularFileForRg(abs, flags.textMode, flags.ignoreCase);
    if (err !== null) return { admissible: false, reason: err };
  }

  const argv: string[] = ["rg", "--no-config", "--encoding=none", "--color=never", "--no-heading"];
  if (flags.files.length > 1) argv.push("-j1");
  if (flags.mode !== "q" && flags.mode !== "l") {
    argv.push(flags.lineNumber === true ? "-n" : "-N");
    const wantHeader = flags.withFilename !== null ? flags.withFilename : flags.files.length > 1;
    argv.push(wantHeader ? "-H" : "-I");
  }
  if (flags.textMode) argv.push("-a");
  argv.push("-F");
  if (flags.ignoreCase) argv.push("-i");
  if (flags.invert) argv.push("-v");
  if (flags.lineRegexp) argv.push("-x");
  if (flags.mode === "q") argv.push("-q");
  else if (flags.mode === "l") argv.push("-l");
  else if (flags.mode === "o") argv.push("-o");
  argv.push("--", flags.pattern, ...flags.files);

  const replacement = argv.map(quoteLiteralShellArg).join(" ");
  return {
    admissible: true,
    family: "grep",
    startOffset: scan.startOffset,
    endOffset: scan.endOffset,
    replacement,
    expectedArgv: argv,
    trailingComment: scan.trailingComment,
  };
}
