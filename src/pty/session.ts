import { appendFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  compressDebuggerOutput,
  type DebuggerSnapshot,
  EMPTY_DEBUGGER_SNAPSHOT,
} from "./diff-debugger.ts";
import type { ResolvedProfile } from "./profiles.ts";
import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  type LogResponse,
  type SessionMode,
  type SessionState,
  type SessionSummary,
  type StepResponse,
} from "./protocol.ts";
import {
  collapseRepetitions,
  detectAltScreen,
  sanitizeStreamText,
  truncateLinesBudget,
} from "./sanitize.ts";
import {
  renderReproScript,
  sliceLogLines,
  terminateProcessTree,
  type WaitDeltaOptions,
  type WaitDeltaResult,
  waitForStreamDelta,
} from "./session-helpers.ts";

export interface PtySessionOptions {
  readonly id: string;
  readonly profile: ResolvedProfile;
  readonly rawArgv: readonly string[];
  readonly cwd: string;
  readonly logDir: string;
}

export interface StepExecOptions {
  readonly expect?: string;
  readonly timeoutMs?: number;
  readonly idleMs?: number;
  readonly maxLines?: number;
  readonly maxBytes?: number;
  readonly full?: boolean;
}

export class PtySession {
  readonly id: string;
  readonly profile: ResolvedProfile;
  readonly rawArgv: readonly string[];
  readonly cwd: string;
  readonly logPath: string;
  readonly createdAt: string;

  private readonly terminal: Bun.Terminal;
  private readonly proc: Bun.Subprocess<"ignore", "pipe", "pipe"> | Bun.Subprocess;
  private readonly decoder = new TextDecoder("utf-8", { fatal: false });
  private readonly dataWaiters = new Set<() => void>();
  private readonly logLines: string[] = [];
  private readonly history: string[] = [];

  private rawStream = "";
  private readCursor = 0;
  private seq = 0;
  private state: SessionState = "running";
  private mode: SessionMode = "stream";
  private ptyEof = false;
  private exitCode: number | null = null;
  private lastActivityAt: string;
  private debuggerSnapshot: DebuggerSnapshot = EMPTY_DEBUGGER_SNAPSHOT;

  constructor(opts: PtySessionOptions) {
    this.id = opts.id;
    this.profile = opts.profile;
    this.rawArgv = opts.rawArgv;
    this.cwd = opts.cwd;
    this.logPath = path.join(opts.logDir, `${opts.id}.log`);
    this.createdAt = new Date().toISOString();
    this.lastActivityAt = this.createdAt;
    writeFileSync(this.logPath, "", "utf8");

    this.terminal = new Bun.Terminal({
      cols: 160,
      rows: 40,
      name: opts.profile.env.TERM ?? "xterm-256color",
      data: (_term, chunk) => {
        const text = this.decoder.decode(chunk, { stream: true });
        this.onChunk(text);
      },
      exit: () => {
        const tail = this.decoder.decode();
        if (tail.length > 0) {
          this.onChunk(tail);
        }
        this.ptyEof = true;
        this.notifyWaiters();
      },
    });

    this.proc = Bun.spawn([...opts.profile.argv], {
      terminal: this.terminal,
      cwd: opts.cwd,
      env: { ...process.env, ...opts.profile.env },
    });

    void this.proc.exited.then((code) => {
      this.exitCode = code;
      this.state = "exited";
      this.notifyWaiters();
    });
  }

  private onChunk(text: string): void {
    this.rawStream += text;
    this.lastActivityAt = new Date().toISOString();
    const alt = detectAltScreen(text);
    if (alt.entered) {
      this.mode = "alt-screen";
      this.state = "alt-screen";
    } else if (alt.exited) {
      this.mode = "stream";
      if (this.state === "alt-screen") {
        this.state = "ready";
      }
    }
    this.notifyWaiters();
  }

  private notifyWaiters(): void {
    for (const fn of this.dataWaiters) {
      fn();
    }
  }

  private waitDelta(startCursor: number, opts: WaitDeltaOptions): Promise<WaitDeltaResult> {
    return waitForStreamDelta(
      {
        getSlice: (cursor) => this.rawStream.slice(cursor),
        isEof: () => this.ptyEof,
        getExitCode: () => this.exitCode,
        getMode: () => this.mode,
        addWaiter: (fn) => this.dataWaiters.add(fn),
        removeWaiter: (fn) => this.dataWaiters.delete(fn),
      },
      startCursor,
      opts,
    );
  }

  private processAndLogDelta(
    rawSlice: string,
    timedOut: boolean,
    opts: {
      readonly stripEcho?: string;
      readonly promptRegex: RegExp | null;
      readonly full: boolean;
      readonly stripLinePatterns?: readonly RegExp[];
    },
  ): { readonly lines: readonly string[]; readonly startLineNumber: number } {
    const clean = sanitizeStreamText(rawSlice, {
      ...(opts.stripEcho !== undefined ? { stripEcho: opts.stripEcho } : {}),
      promptRegex: opts.promptRegex,
      ...(opts.stripLinePatterns !== undefined
        ? { stripLinePatterns: opts.stripLinePatterns }
        : {}),
    });

    let processed = clean;
    if (this.profile.diffDebugger && !opts.full && clean.length > 0) {
      const compressed = compressDebuggerOutput(clean, this.debuggerSnapshot);
      processed = compressed.text;
      this.debuggerSnapshot = compressed.next;
    }

    const rawLines = processed.length === 0 ? [] : processed.split("\n");
    const collapsed = collapseRepetitions(rawLines);
    const startLineNumber = this.logLines.length + 1;
    if (collapsed.length > 0) {
      this.logLines.push(...collapsed);
      appendFileSync(this.logPath, `${collapsed.join("\n")}\n`, "utf8");
    }

    if (this.exitCode !== null || this.ptyEof) {
      this.state = "exited";
    } else if (this.mode === "alt-screen") {
      this.state = "alt-screen";
    } else if (timedOut) {
      this.state = "running";
    } else {
      this.state = "ready";
    }
    return { lines: collapsed, startLineNumber };
  }

  private finalizeStep(
    lines: readonly string[],
    startLineNumber: number,
    startedAtMs: number,
    timedOut: boolean,
    maxLines: number,
    maxBytes: number,
  ): StepResponse {
    const budgeted = truncateLinesBudget(lines, maxLines, maxBytes, this.id, startLineNumber);
    this.seq++;
    return {
      id: this.id,
      profile: this.profile.name,
      seq: this.seq,
      state: this.state,
      mode: this.mode,
      elapsedMs: Date.now() - startedAtMs,
      deltaLines: lines.length,
      totalLines: this.logLines.length,
      truncated: budgeted.truncated,
      omittedLines: budgeted.omittedLines,
      timedOut,
      exitCode: this.exitCode,
      logCommand: budgeted.logCommand,
      output: budgeted.lines.join("\n"),
    };
  }

  async waitReady(opts: StepExecOptions = {}): Promise<StepResponse> {
    const startedAt = Date.now();
    const promptRegex =
      opts.expect !== undefined ? new RegExp(opts.expect, "m") : this.profile.promptRegex;
    const waitRes = await this.waitDelta(0, {
      promptRegex,
      timeoutMs: opts.timeoutMs ?? this.profile.defaultOpenTimeoutMs,
      idleMs: opts.idleMs ?? this.profile.idleSettleMs,
      requireInitialByte: true,
    });
    const endCursor = this.rawStream.length;
    const slice = this.rawStream.slice(0, endCursor);
    this.readCursor = endCursor;
    const delta = this.processAndLogDelta(slice, waitRes.timedOut, {
      promptRegex,
      full: opts.full === true,
      ...(this.profile.initStripPatterns !== undefined
        ? { stripLinePatterns: this.profile.initStripPatterns }
        : {}),
    });
    return this.finalizeStep(
      delta.lines,
      delta.startLineNumber,
      startedAt,
      waitRes.timedOut,
      opts.maxLines ?? DEFAULT_MAX_LINES,
      opts.maxBytes ?? DEFAULT_MAX_BYTES,
    );
  }

  private async runSingleCommand(
    cleanCmd: string,
    opts: StepExecOptions,
  ): Promise<{
    readonly lines: readonly string[];
    readonly startLineNumber: number;
    readonly timedOut: boolean;
  }> {
    const startCursor = this.rawStream.length;
    this.history.push(cleanCmd);
    this.state = "running";
    const promptRegex =
      opts.expect !== undefined ? new RegExp(opts.expect, "m") : this.profile.promptRegex;

    this.terminal.write(`${cleanCmd}\n`);
    const waitRes = await this.waitDelta(startCursor, {
      promptRegex,
      timeoutMs: opts.timeoutMs ?? this.profile.defaultSendTimeoutMs,
      idleMs: opts.idleMs ?? this.profile.idleSettleMs,
      requireInitialByte: true,
    });
    const endCursor = this.rawStream.length;
    const slice = this.rawStream.slice(startCursor, endCursor);
    this.readCursor = endCursor;
    const delta = this.processAndLogDelta(slice, waitRes.timedOut, {
      stripEcho: cleanCmd,
      promptRegex,
      full: opts.full === true,
    });
    return { ...delta, timedOut: waitRes.timedOut };
  }

  async send(command: string, opts: StepExecOptions = {}): Promise<StepResponse> {
    const startedAt = Date.now();
    const maxLines = opts.maxLines ?? DEFAULT_MAX_LINES;
    const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
    const batchCmds = command
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter((l) => l.length > 0);

    if (batchCmds.length <= 1) {
      const singleCmd = batchCmds[0] ?? command.replace(/\r?\n$/, "");
      const res = await this.runSingleCommand(singleCmd, opts);
      return this.finalizeStep(
        res.lines,
        res.startLineNumber,
        startedAt,
        res.timedOut,
        maxLines,
        maxBytes,
      );
    }

    const combinedLines: string[] = [];
    let firstLineNum = this.logLines.length + 1;
    let anyTimedOut = false;
    for (let idx = 0; idx < batchCmds.length; idx++) {
      const cmd = batchCmds[idx] ?? "";
      const res = await this.runSingleCommand(cmd, opts);
      if (idx === 0) {
        firstLineNum = res.startLineNumber;
      }
      combinedLines.push(`>>> ${cmd}`);
      if (res.lines.length > 0) {
        combinedLines.push(...res.lines);
      }
      if (res.timedOut) {
        anyTimedOut = true;
        break;
      }
      if (this.state === "exited" || this.state === "alt-screen") {
        break;
      }
    }
    return this.finalizeStep(
      combinedLines,
      firstLineNum,
      startedAt,
      anyTimedOut,
      maxLines,
      maxBytes,
    );
  }

  async read(opts: StepExecOptions = {}): Promise<StepResponse> {
    const startedAt = Date.now();
    const startCursor = this.readCursor;
    const promptRegex =
      opts.expect !== undefined ? new RegExp(opts.expect, "m") : this.profile.promptRegex;
    const waitMs = opts.timeoutMs ?? 300;
    const idleMs = opts.idleMs ?? Math.min(this.profile.idleSettleMs, waitMs);

    if (this.rawStream.length === startCursor && !this.ptyEof && this.exitCode === null) {
      await this.waitDelta(startCursor, {
        promptRegex,
        timeoutMs: waitMs,
        idleMs,
        requireInitialByte: false,
      });
    }
    const endCursor = this.rawStream.length;
    const slice = this.rawStream.slice(startCursor, endCursor);
    this.readCursor = endCursor;
    const delta = this.processAndLogDelta(slice, false, {
      promptRegex,
      full: opts.full === true,
    });
    return this.finalizeStep(
      delta.lines,
      delta.startLineNumber,
      startedAt,
      false,
      opts.maxLines ?? DEFAULT_MAX_LINES,
      opts.maxBytes ?? DEFAULT_MAX_BYTES,
    );
  }

  async interrupt(
    opts: { readonly timeoutMs?: number; readonly idleMs?: number } = {},
  ): Promise<StepResponse> {
    const startedAt = Date.now();
    const startCursor = this.readCursor;
    try {
      this.proc.kill("SIGINT");
    } catch (err) {
      this.logLines.push(`[interrupt-warn] ${err instanceof Error ? err.message : String(err)}`);
    }
    const waitRes = await this.waitDelta(startCursor, {
      promptRegex: this.profile.promptRegex,
      timeoutMs: opts.timeoutMs ?? 4000,
      idleMs: opts.idleMs ?? this.profile.idleSettleMs,
      requireInitialByte: false,
    });
    const endCursor = this.rawStream.length;
    const slice = this.rawStream.slice(startCursor, endCursor);
    this.readCursor = endCursor;
    const delta = this.processAndLogDelta(slice, waitRes.timedOut, {
      promptRegex: this.profile.promptRegex,
      full: false,
    });
    return this.finalizeStep(
      delta.lines,
      delta.startLineNumber,
      startedAt,
      waitRes.timedOut,
      DEFAULT_MAX_LINES,
      DEFAULT_MAX_BYTES,
    );
  }

  readLog(opts: {
    readonly startLine?: number;
    readonly endLine?: number;
    readonly tail?: number;
  }): LogResponse {
    return sliceLogLines(this.id, this.logLines, opts);
  }

  renderRepro(): string {
    return renderReproScript(this.id, this.profile.name, this.cwd, this.rawArgv, this.history);
  }

  summary(): SessionSummary {
    return {
      id: this.id,
      profile: this.profile.name,
      state: this.state,
      mode: this.mode,
      seq: this.seq,
      pid: this.proc.pid,
      cwd: this.cwd,
      command: this.rawArgv,
      logPath: this.logPath,
      totalLines: this.logLines.length,
      exitCode: this.exitCode,
      createdAt: this.createdAt,
      lastActivityAt: this.lastActivityAt,
    };
  }

  async close(): Promise<void> {
    if (this.exitCode === null) {
      await terminateProcessTree(this.proc, (msg) => this.logLines.push(msg));
    }
    if (!this.terminal.closed) {
      this.terminal.close();
    }
  }
}
