import { writeFileSync } from "node:fs";
import { appendFile } from "node:fs/promises";
import { CancelBarrier } from "../../interaction/ops/watch.ts";
import type { ResolvedProfile } from "../profiles.ts";
import type {
  LogResponse,
  ResolvedProfileName,
  SessionMode,
  SessionState,
  SessionSummary,
  StepExecOptions,
} from "../protocol.ts";

export function omitExpectStepOpts(opts: StepExecOptions): StepExecOptions {
  if (opts.expect === undefined) return opts;
  const { expect: _expect, ...rest } = opts;
  return rest;
}

export interface PtySessionOptions {
  readonly id: string;
  readonly profile: ResolvedProfile;
  readonly rawArgv: readonly string[];
  readonly cwd: string;
  readonly cols?: number;
  readonly rows?: number;
  readonly logDir: string;
}

const DEFAULT_TAIL_KEEP = 4096;
const DEFAULT_HIGH_WATER_BYTES = 4 * 1024 * 1024;
const COMPACT_DROP_THRESHOLD = 65536;

/** Bounded append-chunked stream buffer with virtual monotonic cursors. */
export class SlidingStreamBuffer {
  private head = "";
  private chunks: string[] = [];
  private baseOffset = 0;
  private totalLen = 0;

  /** Append a chunk and return the new monotonic virtual cursor. */
  append(chunk: string): number {
    if (chunk.length > 0) {
      this.chunks.push(chunk);
      this.totalLen += chunk.length;
    }
    return this.totalLen;
  }

  /** Return the current monotonic end cursor. */
  getCursor(): number {
    return this.totalLen;
  }

  /** Return current retained byte/char count in memory. */
  getBufferedLength(): number {
    return this.totalLen - this.baseOffset;
  }

  /** Materialize any queued chunks into `head` once per read. */
  private materialize(): string {
    if (this.chunks.length > 0) {
      this.head = this.head.length > 0 ? this.head + this.chunks.join("") : this.chunks.join("");
      this.chunks = [];
    }
    return this.head;
  }

  /** Slice buffered raw output from a virtual cursor. */
  sliceFrom(cursor: number): string {
    const clamped = Math.max(cursor, this.baseOffset);
    if (clamped >= this.totalLen) {
      return "";
    }
    const text = this.materialize();
    return text.slice(clamped - this.baseOffset);
  }

  /**
   * Drop already-consumed prefix while retaining `tailKeep` before `minActiveCursor`
   * and enforcing `highWaterBytes` as a hard upper bound on retained output.
   */
  compact(
    minActiveCursor: number,
    tailKeep = DEFAULT_TAIL_KEEP,
    highWaterBytes = DEFAULT_HIGH_WATER_BYTES,
  ): void {
    const buffered = this.totalLen - this.baseOffset;
    let keepFrom = Math.max(this.baseOffset, minActiveCursor - tailKeep);
    if (this.totalLen - keepFrom > highWaterBytes) {
      keepFrom = Math.max(keepFrom, this.totalLen - highWaterBytes);
    }
    const dropBytes = keepFrom - this.baseOffset;
    if (dropBytes <= 0) {
      return;
    }
    if (buffered <= highWaterBytes && dropBytes < COMPACT_DROP_THRESHOLD) {
      return;
    }
    const text = this.materialize();
    this.head = text.slice(dropBytes);
    this.baseOffset = keepFrom;
  }
}

/** Non-blocking serialized log appender backed by queued async writes. */
export class AsyncLogWriter {
  private readonly logPath: string;
  private queue: Promise<void> = Promise.resolve();
  private writeErrors = 0;

  constructor(logPath: string) {
    this.logPath = logPath;
  }

  /** Queue an append operation in FIFO order without blocking the event loop. */
  write(text: string): void {
    if (text.length === 0) return;
    this.queue = this.queue
      .then(() => appendFile(this.logPath, text, "utf8"))
      .catch(() => {
        this.writeErrors++;
      });
  }

  /** Wait for all previously queued log writes to hit disk. */
  flush(): Promise<void> {
    return this.queue;
  }

  getErrorCount(): number {
    return this.writeErrors;
  }
}

/** Precompile a prompt regex with global/sticky flags stripped. */
export function compilePromptRegex(promptRegex: RegExp | null): RegExp | null {
  if (promptRegex === null) return null;
  const flags = promptRegex.flags.replace(/[gy]/g, "");
  return new RegExp(promptRegex.source, flags);
}

/** Detect VT100 mode/cursor/grid activation sequences without regex control literals. */
export function hasVt100ActivationSeq(text: string): boolean {
  if (!text.includes("\x1b[")) return false;
  if (text.includes("\x1b[?25l") || text.includes("\x1b[?1h")) return true;
  let idx = text.indexOf("\x1b[");
  while (idx !== -1) {
    const sub = text.slice(idx + 2, idx + 14);
    let i = 0;
    while (i < sub.length && sub.charCodeAt(i) >= 48 && sub.charCodeAt(i) <= 57) i++;
    if (i > 0 && sub[i] === ";") {
      i++;
      const j = i;
      while (i < sub.length && sub.charCodeAt(i) >= 48 && sub.charCodeAt(i) <= 57) i++;
      if (i > j && (sub[i] === "H" || sub[i] === "f")) return true;
    }
    idx = text.indexOf("\x1b[", idx + 2);
  }
  return false;
}

export function parseBatchCommands(command: string): readonly string[] {
  return command
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.length > 0);
}

export interface BatchStepResult {
  readonly lines: readonly string[];
  readonly startLineNumber: number;
  readonly timedOut: boolean;
}

export async function runBatchedCommands(
  batchCmds: readonly string[],
  initialLineNumber: number,
  execOne: (cmd: string, isLast: boolean) => Promise<BatchStepResult>,
  shouldStop: () => boolean,
): Promise<BatchStepResult> {
  const combinedLines: string[] = [];
  let firstLineNum = initialLineNumber;
  let anyTimedOut = false;
  for (let idx = 0; idx < batchCmds.length; idx++) {
    const cmd = batchCmds[idx] ?? "";
    const res = await execOne(cmd, idx === batchCmds.length - 1);
    if (idx === 0) firstLineNum = res.startLineNumber;
    combinedLines.push(`>>> ${cmd}`);
    if (res.lines.length > 0) combinedLines.push(...res.lines);
    if (res.timedOut) {
      anyTimedOut = true;
      break;
    }
    if (shouldStop()) break;
  }
  return { lines: combinedLines, startLineNumber: firstLineNum, timedOut: anyTimedOut };
}

export function validateRegexPattern(pattern: string | undefined, label: string): string | null {
  if (pattern === undefined) return null;
  try {
    new RegExp(pattern, "m");
    return null;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return `invalid ${label} regex: ${msg}`;
  }
}

export async function terminateProcessTree(
  proc: Bun.Subprocess<"ignore", "pipe", "pipe"> | Bun.Subprocess,
  logWarn: (msg: string) => void,
): Promise<void> {
  if (proc.exitCode !== null) return;
  const signalTree = (sig: "SIGTERM" | "SIGKILL"): void => {
    if (proc.pid <= 1 || proc.pid === process.pid) return;
    try {
      process.kill(-proc.pid, sig);
    } catch (err) {
      try {
        process.kill(proc.pid, sig);
      } catch (innerErr) {
        const e1 = err instanceof Error ? err.message : String(err);
        const e2 = innerErr instanceof Error ? innerErr.message : String(innerErr);
        logWarn(`[${sig.toLowerCase()}-warn] ${e1}; ${e2}`);
      }
    }
  };
  signalTree("SIGTERM");
  const termWaitMs = 400;
  await Promise.race([
    proc.exited,
    new Promise<void>((resolve) => setTimeout(resolve, termWaitMs)),
  ]);
  if (proc.exitCode === null) {
    signalTree("SIGKILL");
  }
}

export function sliceLogLines(
  id: string,
  logLines: readonly string[],
  opts: {
    readonly startLine?: number;
    readonly endLine?: number;
    readonly tail?: number;
  },
): LogResponse {
  const total = logLines.length;
  if (total === 0) {
    return { id, totalLines: 0, startLine: 0, endLine: 0, output: "" };
  }
  let start = opts.startLine ?? 1;
  let end = opts.endLine ?? total;
  if (opts.tail !== undefined) {
    const tailCount = Math.max(1, opts.tail);
    start = Math.max(1, total - tailCount + 1);
    end = total;
  }
  start = Math.max(1, Math.min(start, total));
  end = Math.max(start, Math.min(end, total));
  return {
    id,
    totalLines: total,
    startLine: start,
    endLine: end,
    output: logLines.slice(start - 1, end).join("\n"),
  };
}

export function renderReproScript(
  id: string,
  profile: ResolvedProfileName,
  cwd: string,
  rawArgv: readonly string[],
  history: readonly string[],
): string {
  const shellQuote = (s: string): string => `'${s.replace(/'/g, "'\\''")}'`;
  const cmdLine = rawArgv.map(shellQuote).join(" ");
  const lines: string[] = [
    "#!/usr/bin/env bash",
    `# cm-pty repro for session '${id}' (profile=${profile})`,
    `cd ${shellQuote(cwd)} || exit 1`,
    `SESS=$(cm-pty open --profile ${profile} --bare --id ${shellQuote(id)} -- ${cmdLine})`,
  ];
  for (const cmd of history) {
    if (cmd.startsWith("# key ")) {
      const keyTokens = cmd
        .slice(6)
        .split(" ")
        .filter((t) => t.length > 0)
        .map(shellQuote)
        .join(" ");
      lines.push(`cm-pty key ${shellQuote(id)} ${keyTokens}`);
    } else {
      lines.push(`cm-pty send ${shellQuote(id)} ${shellQuote(cmd)}`);
    }
  }
  lines.push(`cm-pty close ${shellQuote(id)}`);
  return lines.join("\n");
}

export function spawnPtyProcess(opts: {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly cols?: number;
  readonly rows?: number;
  readonly env: Readonly<Record<string, string>>;
  readonly logPath: string;
  readonly onChunk: (text: string) => void;
  readonly onEof: () => void;
  readonly onExited: (code: number) => void;
}): {
  readonly terminal: Bun.Terminal;
  readonly proc: Bun.Subprocess<"ignore", "pipe", "pipe"> | Bun.Subprocess;
} {
  writeFileSync(opts.logPath, "", "utf8");
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const cols = Math.max(20, opts.cols ?? 120);
  const rows = Math.max(10, opts.rows ?? 36);
  const terminal = new Bun.Terminal({
    cols,
    rows,
    name: opts.env.TERM ?? "xterm-256color",
    data: (_term, chunk) => {
      opts.onChunk(decoder.decode(chunk, { stream: true }));
    },
    exit: () => {
      const tail = decoder.decode();
      if (tail.length > 0) opts.onChunk(tail);
      opts.onEof();
    },
  });
  const proc = Bun.spawn([...opts.argv], {
    terminal,
    detached: true,
    cwd: opts.cwd,
    env: { ...process.env, ...opts.env },
  });
  void proc.exited.then((code) => {
    opts.onExited(code);
  });
  return { terminal, proc };
}

export class SessionCancelFence {
  private readonly barrier = new CancelBarrier();

  cancelBatch(batchId: string): void {
    this.barrier.cancel(batchId);
  }

  canCommitHandle(batchId: string, handleId: string): boolean {
    return this.barrier.tryCommitSibling(batchId, handleId);
  }
}

export function buildSessionSummary(params: {
  readonly id: string;
  readonly profile: ResolvedProfileName;
  readonly state: SessionState;
  readonly mode: SessionMode;
  readonly seq: number;
  readonly pid: number;
  readonly cwd: string;
  readonly rawArgv: readonly string[];
  readonly logPath: string;
  readonly totalLines: number;
  readonly exitCode: number | null;
  readonly createdAt: string;
  readonly lastActivityAt: string;
}): SessionSummary {
  return {
    id: params.id,
    profile: params.profile,
    state: params.state,
    mode: params.mode,
    seq: params.seq,
    pid: params.pid,
    cwd: params.cwd,
    command: params.rawArgv,
    logPath: params.logPath,
    totalLines: params.totalLines,
    exitCode: params.exitCode,
    createdAt: params.createdAt,
    lastActivityAt: params.lastActivityAt,
  };
}
