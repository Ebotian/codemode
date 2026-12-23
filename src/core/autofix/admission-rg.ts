import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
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
const SCAN_CHUNK_SIZE = 65536;
const PLAIN_NON_F_PAT_RE = /^[A-Za-z0-9_ /:=-]+$/;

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

function joinRawOsPath(cwd: string, rel: string): string {
  if (path.isAbsolute(rel)) return rel;
  const trimmed = cwd.replace(/\/+$/, "");
  return `${trimmed.length > 0 ? trimmed : "/"}/${rel}`;
}

function scanRegularFileForRg(
  cwd: string,
  rel: string,
  textMode: boolean,
  ignoreCase: boolean,
): string | null {
  const osPath = joinRawOsPath(cwd, rel);
  let realCwd: string;
  let realTarget: string;
  try {
    realCwd = realpathSync.native(cwd);
    realTarget = realpathSync.native(osPath);
  } catch (err) {
    void err;
    return "target file realpath failed";
  }
  const expectedTarget = path.resolve(realCwd, rel);
  if (realTarget !== expectedTarget) {
    return "target path resolves differently via OS symlink/parent traversal";
  }
  let fd: number;
  try {
    fd = openSync(osPath, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (err) {
    void err;
    return "target file open failed or is symlink";
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return "target is not a regular file";
    if (st.size > MAX_GREP_SCAN_BYTES) return "target exceeds 16 MiB scan limit";
    const chunk = new Uint8Array(Math.min(Math.max(st.size, 1), SCAN_CHUNK_SIZE));
    const chunkBuf = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    const decoder = textMode ? null : new TextDecoder("utf-8", { fatal: true });
    let totalRead = 0;
    while (true) {
      let got: number;
      try {
        got = readSync(fd, chunk, 0, chunk.length, null);
      } catch (err) {
        void err;
        return "target file read failed";
      }
      if (got === 0) break;
      totalRead += got;
      if (totalRead > MAX_GREP_SCAN_BYTES) return "target exceeds 16 MiB scan limit";
      if (!textMode) {
        if (chunkBuf.subarray(0, got).indexOf(0) !== -1) {
          return "target contains NUL byte without -a";
        }
        try {
          decoder?.decode(chunk.subarray(0, got), { stream: true });
        } catch (err) {
          void err;
          return "target is not valid UTF-8 without -a";
        }
      }
      if (ignoreCase && !isAscii7BitBytes(chunk.subarray(0, got))) {
        return "target contains non-ASCII byte under -i";
      }
    }
    if (totalRead !== st.size) {
      return "target file size changed or short read during scan";
    }
    if (!textMode) {
      try {
        decoder?.decode();
      } catch (err) {
        void err;
        return "target is not valid UTF-8 without -a";
      }
    }
    return null;
  } finally {
    closeSync(fd);
  }
}

export function checkStaticAdmissibleRg(
  raw: string,
  env: NodeJS.ProcessEnv = process.env,
): {
  readonly ok: boolean;
  readonly flags?: ParsedGrepFlags;
  readonly startOffset?: number;
  readonly endOffset?: number;
  readonly trailingComment?: string;
  readonly reason?: string;
} {
  if ((env.GREP_OPTIONS ?? "").length > 0) return { ok: false, reason: "GREP_OPTIONS set" };
  const parsed = parseShell(raw, "w203-grep");
  const globalErr = checkGlobalPreconditions(raw, parsed.issues.length, parsed.root);
  if (globalErr !== null) return { ok: false, reason: globalErr };

  const scan = scanClosedSingleLineSimpleCommand(raw);
  if (!scan.ok) return { ok: false, reason: scan.reason ?? "closed scan failed" };
  const w0 = scan.tokens[0];
  if (w0 === undefined || w0.form !== "A" || w0.raw !== "grep") {
    return { ok: false, reason: "command head is not bare 'grep'" };
  }

  const flags = parseGrepArgs(scan.tokens.map((t) => t.value));
  if (!flags.ok) return { ok: false, reason: flags.reason ?? "grep flags inadmissible" };
  if (flags.ignoreCase) {
    if (!isAscii7BitString(flags.pattern)) {
      return { ok: false, reason: "non-ASCII pattern under -i" };
    }
    if (!isSafePosixIgnoreCaseLocale(env)) {
      return { ok: false, reason: "unsafe or Turkic locale under -i" };
    }
  }
  return {
    ok: true,
    flags,
    startOffset: scan.startOffset,
    endOffset: scan.endOffset,
    trailingComment: scan.trailingComment,
  };
}

export function runSynthesizeAdmissibleRg(
  raw: string,
  opts: W203AdmitOptions,
): W203AdmissionResult {
  const env = opts.env ?? process.env;
  if (opts.cwdUncertain) return { admissible: false, reason: "cwd uncertain" };
  const statRes = checkStaticAdmissibleRg(raw, env);
  if (
    !statRes.ok ||
    statRes.flags === undefined ||
    statRes.startOffset === undefined ||
    statRes.endOffset === undefined
  ) {
    return { admissible: false, reason: statRes.reason ?? "grep statically inadmissible" };
  }
  const { flags } = statRes;
  for (const rel of flags.files) {
    const err = scanRegularFileForRg(opts.cwd, rel, flags.textMode, flags.ignoreCase);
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
    startOffset: statRes.startOffset,
    endOffset: statRes.endOffset,
    replacement,
    expectedArgv: argv,
    trailingComment: statRes.trailingComment ?? "",
  };
}
