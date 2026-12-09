import { writeFileSync } from "node:fs";
import path from "node:path";
import { type DebuggerSnapshot, EMPTY_DEBUGGER_SNAPSHOT } from "./diff-debugger.ts";
import { encodeKeySequence } from "./keys.ts";
import type { ResolvedProfile } from "./profiles.ts";
import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  type LogResponse,
  type ScreenResponse,
  type SessionMode,
  type SessionState,
  type SessionSummary,
  type StepResponse,
} from "./protocol.ts";
import { detectAltScreen } from "./sanitize.ts";
import {
  buildScreenPayload,
  buildStreamStepResponse,
  executeStreamDeltaStep,
  executeTuiRenderStep,
  renderReproScript,
  sliceLogLines,
  terminateProcessTree,
  type WaitDeltaOptions,
  type WaitDeltaResult,
  waitForStreamDelta,
} from "./session-helpers.ts";
import { createTuiDiffState, type TuiDiffState } from "./tui-diff.ts";
import { Vt100Screen } from "./vt100.ts";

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
  readonly focusPane?: number;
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
  private readonly vt100 = new Vt100Screen(120, 36);

  private rawStream = "";
  private readCursor = 0;
  private seq = 0;
  private state: SessionState = "running";
  private mode: SessionMode = "stream";
  private ptyEof = false;
  private exitCode: number | null = null;
  private lastActivityAt: string;
  private debuggerSnapshot: DebuggerSnapshot = EMPTY_DEBUGGER_SNAPSHOT;
  private tuiState: TuiDiffState = createTuiDiffState();

  constructor(opts: PtySessionOptions) {
    this.id = opts.id;
    this.profile = opts.profile;
    this.rawArgv = opts.rawArgv;
    this.cwd = opts.cwd;
    this.logPath = path.join(opts.logDir, `${opts.id}.log`);
    this.createdAt = new Date().toISOString();
    this.lastActivityAt = this.createdAt;
    if (opts.profile.isTui === true) {
      this.mode = "alt-screen";
      this.state = "alt-screen";
    }
    writeFileSync(this.logPath, "", "utf8");

    this.terminal = new Bun.Terminal({
      cols: 120,
      rows: 36,
      name: opts.profile.env.TERM ?? "xterm-256color",
      data: (_term, chunk) => {
        this.onChunk(this.decoder.decode(chunk, { stream: true }));
      },
      exit: () => {
        const tail = this.decoder.decode();
        if (tail.length > 0) this.onChunk(tail);
        this.ptyEof = true;
        this.notifyWaiters();
      },
    });

    this.proc = Bun.spawn([...opts.profile.argv], {
      terminal: this.terminal,
      detached: true,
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
    this.vt100.write(text);
    this.lastActivityAt = new Date().toISOString();
    const alt = detectAltScreen(text);
    if (alt.entered || this.vt100.isTuiActive() || this.profile.isTui === true) {
      this.mode = "alt-screen";
      if (this.exitCode === null) this.state = "alt-screen";
    } else if (alt.exited) {
      this.mode = "stream";
      if (this.state === "alt-screen") this.state = "ready";
    }
    this.notifyWaiters();
  }

  private notifyWaiters(): void {
    for (const fn of this.dataWaiters) fn();
  }

  private waitDelta(startCursor: number, opts: WaitDeltaOptions): Promise<WaitDeltaResult> {
    return waitForStreamDelta(
      {
        getSlice: (cursor) => this.rawStream.slice(cursor),
        isEof: () => this.ptyEof,
        getExitCode: () => this.exitCode,
        getMode: () => this.mode,
        getSyncEndCount: () => this.vt100.getSyncEndCount(),
        hasGridContent: () => this.vt100.hasVisibleContent(),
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
    const res = executeStreamDeltaStep({
      id: this.id,
      profile: this.profile.name,
      seq: this.seq,
      mode: this.mode,
      diffDebugger: this.profile.diffDebugger,
      prevDebuggerSnapshot: this.debuggerSnapshot,
      exitCode: this.exitCode,
      ptyEof: this.ptyEof,
      rawSlice,
      timedOut,
      logLines: this.logLines,
      logPath: this.logPath,
      promptRegex: opts.promptRegex,
      full: opts.full,
      ...(opts.stripEcho !== undefined ? { stripEcho: opts.stripEcho } : {}),
      ...(opts.stripLinePatterns !== undefined
        ? { stripLinePatterns: opts.stripLinePatterns }
        : {}),
    });
    this.debuggerSnapshot = res.nextDebuggerSnapshot;
    this.state = res.nextState;
    return { lines: res.lines, startLineNumber: res.startLineNumber };
  }

  private finalizeStep(
    lines: readonly string[],
    startLineNumber: number,
    startedAtMs: number,
    timedOut: boolean,
    maxLines: number,
    maxBytes: number,
  ): StepResponse {
    this.seq++;
    return buildStreamStepResponse({
      id: this.id,
      profile: this.profile.name,
      seq: this.seq,
      state: this.state,
      mode: this.mode,
      exitCode: this.exitCode,
      lines,
      startLineNumber,
      totalLogLines: this.logLines.length,
      startedAtMs,
      timedOut,
      maxLines,
      maxBytes,
    });
  }

  private finishWaitStep(
    startedAtMs: number,
    slice: string,
    timedOut: boolean,
    promptRegex: RegExp | null,
    isActionDriven: boolean,
    opts: StepExecOptions,
    extra?: { readonly stripEcho?: string; readonly stripLinePatterns?: readonly RegExp[] },
  ): StepResponse {
    const maxLines = opts.maxLines ?? DEFAULT_MAX_LINES;
    const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
    if (this.mode === "alt-screen") {
      this.seq++;
      const res = executeTuiRenderStep({
        id: this.id,
        profile: this.profile.name,
        seq: this.seq,
        mode: this.mode,
        exitCode: this.exitCode,
        ptyEof: this.ptyEof,
        startedAtMs,
        timedOut,
        snap: this.vt100.snapshot(),
        prevTuiState: this.tuiState,
        logLines: this.logLines,
        logPath: this.logPath,
        isActionDriven,
        full: opts.full === true,
        ...(opts.focusPane !== undefined ? { focusPane: opts.focusPane } : {}),
        maxLines,
      });
      this.tuiState = res.nextTuiState;
      this.state = res.nextState;
      return res.step;
    }
    const delta = this.processAndLogDelta(slice, timedOut, {
      promptRegex,
      full: opts.full === true,
      ...(extra?.stripEcho !== undefined ? { stripEcho: extra.stripEcho } : {}),
      ...(extra?.stripLinePatterns !== undefined
        ? { stripLinePatterns: extra.stripLinePatterns }
        : {}),
    });
    return this.finalizeStep(
      delta.lines,
      delta.startLineNumber,
      startedAtMs,
      timedOut,
      maxLines,
      maxBytes,
    );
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
    const slice = this.rawStream.slice(0);
    this.readCursor = this.rawStream.length;
    return this.finishWaitStep(startedAt, slice, waitRes.timedOut, promptRegex, false, opts, {
      ...(this.profile.initStripPatterns !== undefined
        ? { stripLinePatterns: this.profile.initStripPatterns }
        : {}),
    });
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
    const slice = this.rawStream.slice(startCursor);
    this.readCursor = this.rawStream.length;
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
      if (this.mode === "alt-screen") {
        const startCursor = this.rawStream.length;
        this.history.push(singleCmd);
        this.terminal.write(`${singleCmd}\n`);
        const waitRes = await this.waitDelta(startCursor, {
          promptRegex: null,
          timeoutMs: opts.timeoutMs ?? this.profile.defaultSendTimeoutMs,
          idleMs: opts.idleMs ?? this.profile.idleSettleMs,
          requireInitialByte: true,
        });
        const slice = this.rawStream.slice(startCursor);
        this.readCursor = this.rawStream.length;
        return this.finishWaitStep(startedAt, slice, waitRes.timedOut, null, true, opts);
      }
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
      if (idx === 0) firstLineNum = res.startLineNumber;
      combinedLines.push(`>>> ${cmd}`);
      if (res.lines.length > 0) combinedLines.push(...res.lines);
      if (res.timedOut) {
        anyTimedOut = true;
        break;
      }
      if (this.state === "exited" || this.state === "alt-screen") break;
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
    const slice = this.rawStream.slice(startCursor);
    this.readCursor = this.rawStream.length;
    return this.finishWaitStep(startedAt, slice, false, promptRegex, false, opts);
  }

  async sendKeys(keys: readonly string[], opts: StepExecOptions = {}): Promise<StepResponse> {
    const startedAt = Date.now();
    const startCursor = this.rawStream.length;
    this.history.push(`# key ${keys.join(" ")}`);
    this.terminal.write(encodeKeySequence(keys, this.vt100.isAppCursorKeys()));
    const promptRegex = this.mode === "alt-screen" ? null : this.profile.promptRegex;
    const waitRes = await this.waitDelta(startCursor, {
      promptRegex,
      timeoutMs: opts.timeoutMs ?? this.profile.defaultSendTimeoutMs,
      idleMs: opts.idleMs ?? this.profile.idleSettleMs,
      requireInitialByte: true,
    });
    const slice = this.rawStream.slice(startCursor);
    this.readCursor = this.rawStream.length;
    return this.finishWaitStep(startedAt, slice, waitRes.timedOut, promptRegex, true, opts);
  }

  getScreen(
    opts: {
      readonly pane?: number;
      readonly startLine?: number;
      readonly endLine?: number;
      readonly full?: boolean;
      readonly rawGrid?: boolean;
    } = {},
  ): ScreenResponse {
    return buildScreenPayload(this.id, this.mode, this.vt100.snapshot(), opts);
  }

  resize(cols: number, rows: number): void {
    const c = Math.max(20, cols);
    const r = Math.max(10, rows);
    if (!this.terminal.closed) this.terminal.resize(c, r);
    this.vt100.resize(c, r);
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
    const slice = this.rawStream.slice(startCursor);
    this.readCursor = this.rawStream.length;
    return this.finishWaitStep(startedAt, slice, waitRes.timedOut, this.profile.promptRegex, true, {
      maxLines: DEFAULT_MAX_LINES,
      maxBytes: DEFAULT_MAX_BYTES,
    });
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
    if (!this.terminal.closed) this.terminal.close();
  }
}
