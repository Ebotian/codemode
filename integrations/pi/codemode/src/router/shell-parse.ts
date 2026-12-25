import path from "node:path";

export interface ParsedShellSegment {
  readonly raw: string;
  readonly tokens: string[];
  readonly hasFeed: boolean;
  readonly heredocBody?: string;
}

export function quotePosixArg(arg: string): string {
  if (arg.length > 0 && /^[A-Za-z0-9_./:@+-]+$/.test(arg)) {
    return arg;
  }
  if (/^~[A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_./:@+-]*)?$/.test(arg)) {
    return arg;
  }
  const tildeSlash = /^(~[A-Za-z0-9_.-]*\/)(.+)$/.exec(arg);
  if (tildeSlash !== null) {
    const prefix = tildeSlash[1] ?? "";
    const rest = tildeSlash[2] ?? "";
    return `${prefix}'${rest.replace(/'/g, "'\\''")}'`;
  }
  return `'${arg.replace(/'/g, "'\\''")}'`;
}

export function formatShellCommand(argv: readonly string[]): string {
  return argv.map(quotePosixArg).join(" ");
}

const CONTAINER_ENGINES = new Set(["docker", "podman", "nerdctl"]);
const CONTAINER_VALUE_FLAGS = new Set(
  "-u --user -w --workdir -e --env --env-file --detach-keys".split(" "),
);

export function unwrapContainerExec(argv: string[]): string[] {
  if (argv.length < 3) return argv;
  const bin = path.posix.basename(argv[0] ?? "");
  if (!CONTAINER_ENGINES.has(bin) || argv[1] !== "exec") {
    return argv;
  }
  let i = 2;
  while (i < argv.length) {
    const tok = argv[i] ?? "";
    if (!tok.startsWith("-")) {
      return i + 1 < argv.length ? argv.slice(i + 1) : argv;
    }
    if (CONTAINER_VALUE_FLAGS.has(tok)) {
      i += 2;
      continue;
    }
    i += 1;
  }
  return argv;
}

export function splitSimpleTokens(segment: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i] ?? "";
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur.length > 0) {
        out.push(cur);
        cur = "";
      }
      continue;
    }
    cur += ch;
  }
  if (cur.length > 0) out.push(cur);
  return out;
}

const TIMEOUT_VALUE_FLAGS = new Set(["-k", "-s", "--signal", "--kill-after"]);
const STDBUF_VALUE_FLAGS = new Set(["-i", "--input", "-o", "--output", "-e", "--error"]);

export function stripLeadingEnv(tokens: string[]): string[] {
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i] ?? "";
    if (t === "env" || t === "nohup" || t === "setsid") {
      i += 1;
      continue;
    }
    if (t === "nice") {
      i += 1;
      if (tokens[i] === "-n" && i + 1 < tokens.length) i += 2;
      continue;
    }
    if (t === "stdbuf") {
      i += 1;
      while (i < tokens.length && (tokens[i] ?? "").startsWith("-")) {
        const flag = tokens[i] ?? "";
        i += STDBUF_VALUE_FLAGS.has(flag) ? 2 : 1;
      }
      continue;
    }
    if (t === "timeout") {
      i += 1;
      while (i < tokens.length && (tokens[i] ?? "").startsWith("-")) {
        const flag = tokens[i] ?? "";
        i += TIMEOUT_VALUE_FLAGS.has(flag) ? 2 : 1;
      }
      if (i < tokens.length) i += 1;
      continue;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) {
      i += 1;
      continue;
    }
    break;
  }
  return tokens.slice(i);
}

export function hasBatchGdbFlags(tokens: readonly string[]): boolean {
  return tokens.some(
    (t) =>
      t === "-batch" ||
      t === "--batch" ||
      t === "--batch-silent" ||
      t === "-batch-silent" ||
      (t === "-nx" && tokens.includes("-batch")),
  );
}

interface HeredocSpec {
  readonly delim: string;
  readonly stripTabs: boolean;
}

interface PendingHeredoc extends HeredocSpec {
  readonly segIndex: number;
}

function tryReadHeredocDelim(
  command: string,
  ltIndex: number,
): { readonly spec: HeredocSpec; readonly nextIndex: number } | null {
  if (command[ltIndex] !== "<" || command[ltIndex + 1] !== "<") return null;
  if (command[ltIndex + 2] === "<") return null;
  let pos = ltIndex + 2;
  let stripTabs = false;
  if (command[pos] === "-") {
    stripTabs = true;
    pos += 1;
  }
  while (pos < command.length && (command[pos] === " " || command[pos] === "\t")) {
    pos += 1;
  }
  let delimQuote: '"' | "'" | null = null;
  const first = command[pos];
  if (first === '"' || first === "'") {
    delimQuote = first;
    pos += 1;
  }
  const start = pos;
  while (pos < command.length && /[A-Za-z0-9_]/.test(command[pos] ?? "")) {
    pos += 1;
  }
  const delim = command.slice(start, pos);
  if (delim.length === 0) return null;
  if (delimQuote !== null) {
    if (command[pos] !== delimQuote) return null;
    pos += 1;
  }
  return { spec: { delim, stripTabs }, nextIndex: pos };
}

function readHeredocBodies(
  command: string,
  startIndex: number,
  heredocs: readonly PendingHeredoc[],
): { readonly nextIndex: number; readonly bySeg: ReadonlyMap<number, string> } {
  let pos = startIndex;
  const bySeg = new Map<number, string>();
  for (const hd of heredocs) {
    const bodyLines: string[] = [];
    while (pos < command.length) {
      const nl = command.indexOf("\n", pos);
      const lineEnd = nl === -1 ? command.length : nl;
      const lineRaw = command.slice(pos, lineEnd).replace(/\r$/, "");
      const candidate = hd.stripTabs ? lineRaw.replace(/^\t+/, "") : lineRaw;
      pos = nl === -1 ? command.length : nl + 1;
      if (candidate === hd.delim) {
        break;
      }
      bodyLines.push(lineRaw);
    }
    const body = bodyLines.join("\n");
    if (body.length > 0) {
      const prev = bySeg.get(hd.segIndex);
      bySeg.set(hd.segIndex, prev === undefined ? body : `${prev}\n${body}`);
    }
  }
  return { nextIndex: pos, bySeg };
}

function attachHeredocBodies(
  segments: ParsedShellSegment[],
  bySeg: ReadonlyMap<number, string>,
): void {
  for (const [idx, body] of bySeg) {
    const seg = segments[idx];
    if (seg !== undefined) {
      segments[idx] = {
        ...seg,
        heredocBody: seg.heredocBody !== undefined ? `${seg.heredocBody}\n${body}` : body,
      };
    }
  }
}

export function splitTopLevelShellSegments(command: string): ParsedShellSegment[] {
  const segments: ParsedShellSegment[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  let escaped = false;
  let segHasFeed = false;
  let pendingHeredocs: PendingHeredoc[] = [];

  const flush = (nextHasFeed: boolean): void => {
    const raw = cur.trim();
    if (raw.length > 0 && !raw.startsWith("#")) {
      const tokens = stripLeadingEnv(splitSimpleTokens(raw));
      if (tokens.length > 0) {
        segments.push({ raw, tokens, hasFeed: segHasFeed });
      }
    }
    cur = "";
    segHasFeed = nextHasFeed;
  };

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i] ?? "";
    const next = command[i + 1] ?? "";

    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      cur += ch;
      escaped = true;
      continue;
    }
    if (quote !== null) {
      if (ch === quote) quote = null;
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === "#" && (cur.length === 0 || /\s$/.test(cur))) {
      while (i < command.length && command[i] !== "\n") {
        i += 1;
      }
      if (i >= command.length) break;
      flush(false);
      if (pendingHeredocs.length > 0) {
        const res = readHeredocBodies(command, i + 1, pendingHeredocs);
        attachHeredocBodies(segments, res.bySeg);
        i = res.nextIndex - 1;
        pendingHeredocs = [];
      }
      continue;
    }
    if (ch === "<") {
      segHasFeed = true;
      const hd = tryReadHeredocDelim(command, i);
      if (hd !== null) {
        pendingHeredocs.push({ ...hd.spec, segIndex: segments.length });
        cur += command.slice(i, hd.nextIndex);
        i = hd.nextIndex - 1;
        continue;
      }
      cur += ch;
      continue;
    }
    if (ch === "\n") {
      flush(false);
      if (pendingHeredocs.length > 0) {
        const res = readHeredocBodies(command, i + 1, pendingHeredocs);
        attachHeredocBodies(segments, res.bySeg);
        i = res.nextIndex - 1;
        pendingHeredocs = [];
      }
      continue;
    }
    if (ch === ";") {
      flush(false);
      continue;
    }
    if (ch === "&" && next === "&") {
      flush(false);
      i += 1;
      continue;
    }
    if (ch === "|") {
      if (next === "|") {
        flush(false);
        i += 1;
      } else {
        flush(true);
      }
      continue;
    }
    cur += ch;
  }
  flush(false);
  return segments;
}

const PYTHON_VALUE_FLAGS = new Set(["-W", "-X", "--check-hash-based-pycs"]);

export function hasPythonInteractiveFlag(tokens: readonly string[]): boolean {
  for (let i = 1; i < tokens.length; i += 1) {
    const tok = tokens[i] ?? "";
    if (PYTHON_VALUE_FLAGS.has(tok)) {
      i += 1;
      continue;
    }
    if (
      tok.startsWith("-W") ||
      tok.startsWith("-X") ||
      tok.startsWith("--check-hash-based-pycs=")
    ) {
      continue;
    }
    if (tok === "-c" || tok === "-m" || tok === "--" || tok === "-") {
      return false;
    }
    if (tok.startsWith("-")) {
      if (tok === "-i") return true;
      if (/^-[A-Za-z]+$/.test(tok) && tok.includes("i")) return true;
      continue;
    }
    return false;
  }
  return false;
}

export function hasPythonPdbModule(tokens: readonly string[]): boolean {
  for (let i = 1; i < tokens.length; i += 1) {
    const tok = tokens[i] ?? "";
    if (PYTHON_VALUE_FLAGS.has(tok)) {
      i += 1;
      continue;
    }
    if (
      tok.startsWith("-W") ||
      tok.startsWith("-X") ||
      tok.startsWith("--check-hash-based-pycs=")
    ) {
      continue;
    }
    if (tok === "-m") {
      return tokens[i + 1] === "pdb";
    }
    if (tok === "-c" || tok === "--" || tok === "-") {
      return false;
    }
    if (tok.startsWith("-")) {
      continue;
    }
    return false;
  }
  return false;
}

const INFO_FLAGS = new Set(["--version", "-V", "-v", "--help", "-h"]);

export function hasInfoOrBatchTuiFlag(lowerCmd: string, tokens: readonly string[]): boolean {
  const args = tokens.slice(1);
  if (args.some((t) => INFO_FLAGS.has(t))) {
    return true;
  }
  if (lowerCmd === "tracexec") {
    return tokens[1] !== "tui";
  }
  if (lowerCmd === "vim" || lowerCmd === "nvim") {
    return (
      args.includes("--headless") ||
      args.includes("-es") ||
      args.includes("-Es") ||
      (args.includes("-e") && args.includes("-s"))
    );
  }
  if (lowerCmd === "ncdu") {
    return args.includes("-o");
  }
  if (lowerCmd === "glances") {
    return args.some((t) => t === "--stdout" || t.startsWith("--stdout"));
  }
  return false;
}
