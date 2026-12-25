import path from "node:path";
import { encodeKeySequence } from "../keys.ts";
import type { ResolvedProfile } from "../profiles.ts";
import {
  clampStepTimeoutMs,
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  type LogResponse,
  type ScreenResponse,
  type SessionMode,
  type SessionSummary,
  type StepExecOptions,
  type StepResponse,
} from "../protocol.ts";
import { detectAltScreen } from "../sanitize.ts";
import { Vt100Screen } from "../vt100.ts";
import { buildScreenPayload, type WaitDeltaResult, waitForProfileDelta } from "./helpers.ts";
import {
  AsyncLogWriter,
  buildSessionSummary,
  compilePromptRegex,
  hasVt100ActivationSeq,
  omitExpectStepOpts,
  type PtySessionOptions,
  parseBatchCommands,
  renderReproScript,
  runBatchedCommands,
  SlidingStreamBuffer,
  sliceLogLines,
  spawnPtyProcess,
  terminateProcessTree,
} from "./io.ts";
import {
  createSessionStepMutable,
  finalizeStreamStep,
  finishSessionWaitStep,
  hasNonEmptyExpect,
  resolveReadWaitOpts,
  resolveStepTimeoutMs,
  runStreamDeltaAndMutate,
  type SessionStepEnv,
  shouldUseNoOpSilence,
} from "./steps.ts";

export type { PtySessionOptions, StepExecOptions };

export class PtySession {
  readonly id: string;
  readonly profile: ResolvedProfile;
  readonly rawArgv: readonly string[];
  readonly cwd: string;
  readonly logPath: string;
  readonly createdAt: string;

  private readonly terminal: Bun.Terminal;
  private readonly proc: Bun.Subprocess<"ignore", "pipe", "pipe"> | Bun.Subprocess;
  private readonly dataWaiters = new Set<() => void>();
  private readonly activeWaitCursors = new Set<number>();
  private readonly logLines: string[] = [];
  private readonly history: string[] = [];
  private readonly streamBuf = new SlidingStreamBuffer();
  private readonly logWriter: AsyncLogWriter;
  private readonly writeLogChunk = (text: string): void => {
    this.logWriter.write(text);
  };
  private readonly compiledPrompt: RegExp | null;
  private vt100: Vt100Screen | null = null;
  private cols = 120;
  private rows = 36;

  private readCursor = 0;
  private mode: SessionMode = "stream";
  private ptyEof = false;
  private exitCode: number | null = null;
  private lastActivityAt: string;
  private readonly mutable = createSessionStepMutable();

  constructor(opts: PtySessionOptions) {
    this.id = opts.id;
    this.profile = opts.profile;
    this.rawArgv = opts.rawArgv;
    this.cwd = opts.cwd;
    this.cols = Math.max(20, opts.cols ?? 120);
    this.rows = Math.max(10, opts.rows ?? 36);
    this.logPath = path.join(opts.logDir, `${opts.id}.log`);
    this.logWriter = new AsyncLogWriter(this.logPath);
    this.compiledPrompt = compilePromptRegex(opts.profile.promptRegex);
    this.createdAt = new Date().toISOString();
    this.lastActivityAt = this.createdAt;
    if (opts.profile.isTui === true) {
      this.mode = "alt-screen";
      this.mutable.state = "alt-screen";
      this.vt100 = new Vt100Screen(this.cols, this.rows);
    }
    const child = spawnPtyProcess({
      argv: opts.profile.argv,
      cwd: opts.cwd,
      cols: this.cols,
      rows: this.rows,
      env: opts.profile.env,
      logPath: this.logPath,
      onChunk: (text) => this.onChunk(text),
      onEof: () => {
        this.ptyEof = true;
        this.notifyWaiters();
      },
      onExited: (code) => {
        this.exitCode = code;
        this.mutable.state = "exited";
        this.notifyWaiters();
      },
    });
    this.terminal = child.terminal;
    this.proc = child.proc;
  }

  private ensureVt100(): Vt100Screen {
    if (this.vt100 === null) {
      this.vt100 = new Vt100Screen(this.cols, this.rows);
      const retained = this.streamBuf.sliceFrom(0);
      if (retained.length > 0) {
        this.vt100.write(retained);
      }
    }
    return this.vt100;
  }

  private consumeSlice(startCursor: number): string {
    const slice = this.streamBuf.sliceFrom(startCursor);
    this.readCursor = this.streamBuf.getCursor();
    let minCursor = this.readCursor;
    for (const c of this.activeWaitCursors) {
      if (c < minCursor) minCursor = c;
    }
    this.streamBuf.compact(minCursor);
    return slice;
  }

  private onChunk(text: string): void {
    this.streamBuf.append(text);
    this.lastActivityAt = new Date().toISOString();
    const alt = detectAltScreen(text);
    if (this.vt100 !== null) {
      this.vt100.write(text);
    } else if (alt.entered || hasVt100ActivationSeq(text)) {
      this.ensureVt100();
    }
    if (alt.entered || this.vt100?.isTuiActive() === true || this.profile.isTui === true) {
      this.mode = "alt-screen";
      if (this.exitCode === null) this.mutable.state = "alt-screen";
    } else if (alt.exited) {
      this.mode = "stream";
      if (this.mutable.state === "alt-screen") this.mutable.state = "ready";
    }
    this.notifyWaiters();
  }

  private notifyWaiters(): void {
    for (const fn of this.dataWaiters) fn();
  }

  private async waitDelta(
    startCursor: number,
    opts: {
      readonly expect?: string;
      readonly promptOverride?: RegExp | null;
      readonly stripEcho?: string;
      readonly timeoutMs: number;
      readonly idleMs: number;
      readonly requireInitialByte: boolean;
      readonly isActionDriven?: boolean;
      readonly noOpSilenceMs?: number;
    },
  ): Promise<WaitDeltaResult> {
    this.activeWaitCursors.add(startCursor);
    try {
      return await waitForProfileDelta(
        {
          getSlice: (cursor) => this.streamBuf.sliceFrom(cursor),
          isEof: () => this.ptyEof,
          getExitCode: () => this.exitCode,
          getMode: () => this.mode,
          getSyncEndCount: () => this.vt100?.getSyncEndCount() ?? 0,
          hasGridContent: () => this.vt100?.hasVisibleContent() ?? true,
          addWaiter: (fn) => this.dataWaiters.add(fn),
          removeWaiter: (fn) => this.dataWaiters.delete(fn),
        },
        startCursor,
        this.profile,
        opts,
      );
    } finally {
      this.activeWaitCursors.delete(startCursor);
    }
  }

  private stepEnv(): SessionStepEnv {
    return {
      id: this.id,
      profile: this.profile.name,
      mode: this.mode,
      diffDebugger: this.profile.diffDebugger,
      exitCode: this.exitCode,
      ptyEof: this.ptyEof,
      logLines: this.logLines,
      writeLog: this.writeLogChunk,
      promptRegex: this.compiledPrompt,
      mutable: this.mutable,
    };
  }

  private finishWaitStep(
    startedAtMs: number,
    slice: string,
    timedOut: boolean,
    isActionDriven: boolean,
    opts: StepExecOptions,
    extra?: { readonly stripLinePatterns?: readonly RegExp[] },
  ): StepResponse {
    return finishSessionWaitStep(this.stepEnv(), {
      startedAtMs,
      slice,
      timedOut,
      isActionDriven,
      opts,
      getSnap: () => this.ensureVt100().snapshot(),
      ...(extra?.stripLinePatterns !== undefined
        ? { stripLinePatterns: extra.stripLinePatterns }
        : {}),
    });
  }

  isExited(): boolean {
    return this.exitCode !== null || this.ptyEof;
  }

  getExitCode(): number | null {
    return this.exitCode;
  }

  private async awaitAndFinish(
    startedAt: number,
    startCursor: number,
    waitOpts: {
      readonly expect?: string;
      readonly promptOverride?: RegExp | null;
      readonly timeoutMs: number;
      readonly idleMs: number;
      readonly requireInitialByte: boolean;
      readonly isActionDriven?: boolean;
      readonly noOpSilenceMs?: number;
    },
    stepOpts: StepExecOptions,
    isActionDriven: boolean,
    extra?: { readonly stripLinePatterns?: readonly RegExp[] },
  ): Promise<StepResponse> {
    const waitRes = await this.waitDelta(startCursor, waitOpts);
    return this.finishWaitStep(
      startedAt,
      this.consumeSlice(startCursor),
      waitRes.timedOut,
      isActionDriven,
      stepOpts,
      extra,
    );
  }

  async waitReady(opts: StepExecOptions = {}): Promise<StepResponse> {
    const startedAt = Date.now();
    const stripOpts =
      this.profile.initStripPatterns !== undefined
        ? { stripLinePatterns: this.profile.initStripPatterns }
        : undefined;
    return this.awaitAndFinish(
      startedAt,
      0,
      {
        ...(opts.expect !== undefined ? { expect: opts.expect } : {}),
        timeoutMs: resolveStepTimeoutMs(opts.timeoutMs, this.profile.defaultOpenTimeoutMs),
        idleMs: opts.idleMs ?? this.profile.idleSettleMs,
        requireInitialByte: true,
      },
      opts,
      false,
      stripOpts,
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
    const startCursor = this.streamBuf.getCursor();
    this.history.push(cleanCmd);
    this.mutable.state = "running";
    this.terminal.write(`${cleanCmd}\n`);
    const waitRes = await this.waitDelta(startCursor, {
      ...(opts.expect !== undefined ? { expect: opts.expect } : {}),
      stripEcho: cleanCmd,
      timeoutMs: resolveStepTimeoutMs(opts.timeoutMs, this.profile.defaultSendTimeoutMs),
      idleMs: opts.idleMs ?? this.profile.idleSettleMs,
      requireInitialByte: true,
    });
    const slice = this.consumeSlice(startCursor);
    const delta = runStreamDeltaAndMutate(this.stepEnv(), slice, waitRes.timedOut, {
      stripEcho: cleanCmd,
      full: opts.full === true,
    });
    return { ...delta, timedOut: waitRes.timedOut };
  }

  async send(command: string, opts: StepExecOptions = {}): Promise<StepResponse> {
    const startedAt = Date.now();
    const maxLines = opts.maxLines ?? DEFAULT_MAX_LINES;
    const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
    const batchCmds = parseBatchCommands(command);

    if (batchCmds.length <= 1) {
      const singleCmd = batchCmds[0] ?? command.replace(/\r?\n$/, "");
      if (this.mode === "alt-screen") {
        const startCursor = this.streamBuf.getCursor();
        this.history.push(singleCmd);
        this.terminal.write(`${singleCmd}\n`);
        return this.awaitAndFinish(
          startedAt,
          startCursor,
          {
            promptOverride: null,
            timeoutMs: resolveStepTimeoutMs(opts.timeoutMs, this.profile.defaultSendTimeoutMs),
            idleMs: opts.idleMs ?? this.profile.idleSettleMs,
            requireInitialByte: true,
            isActionDriven: true,
            ...(shouldUseNoOpSilence(opts.timeoutMs) ? { noOpSilenceMs: 280 } : {}),
          },
          opts,
          true,
        );
      }
      const res = await this.runSingleCommand(singleCmd, opts);
      return finalizeStreamStep(
        this.stepEnv(),
        res.lines,
        res.startLineNumber,
        startedAt,
        res.timedOut,
        maxLines,
        maxBytes,
      );
    }

    const batchIntermediateOpts = omitExpectStepOpts(opts);
    const batch = await runBatchedCommands(
      batchCmds,
      this.logLines.length + 1,
      (cmd, isLast) => this.runSingleCommand(cmd, isLast ? opts : batchIntermediateOpts),
      () => this.mutable.state === "exited" || this.mutable.state === "alt-screen",
    );
    return finalizeStreamStep(
      this.stepEnv(),
      batch.lines,
      batch.startLineNumber,
      startedAt,
      batch.timedOut,
      maxLines,
      maxBytes,
    );
  }

  async read(opts: StepExecOptions = {}): Promise<StepResponse> {
    const startedAt = Date.now();
    const startCursor = this.readCursor;
    const { waitMs, idleMs } = resolveReadWaitOpts(opts, this.profile.idleSettleMs);
    const alreadyAtPrompt =
      this.mode === "stream" &&
      this.mutable.state === "ready" &&
      this.compiledPrompt !== null &&
      !hasNonEmptyExpect(opts.expect);
    let timedOut = false;
    if (
      !alreadyAtPrompt &&
      this.streamBuf.getCursor() === startCursor &&
      !this.ptyEof &&
      this.exitCode === null
    ) {
      const waitRes = await this.waitDelta(startCursor, {
        ...(opts.expect !== undefined ? { expect: opts.expect } : {}),
        timeoutMs: waitMs,
        idleMs,
        requireInitialByte: false,
      });
      timedOut = waitRes.timedOut;
    }
    return this.finishWaitStep(startedAt, this.consumeSlice(startCursor), timedOut, false, opts);
  }

  async sendKeys(keys: readonly string[], opts: StepExecOptions = {}): Promise<StepResponse> {
    const startedAt = Date.now();
    const startCursor = this.streamBuf.getCursor();
    this.history.push(`# key ${keys.join(" ")}`);
    if (this.mode === "stream") this.mutable.state = "running";
    this.terminal.write(encodeKeySequence(keys, this.vt100?.isAppCursorKeys() ?? false));
    const promptRegex = this.mode === "alt-screen" ? null : this.compiledPrompt;
    return this.awaitAndFinish(
      startedAt,
      startCursor,
      {
        promptOverride: promptRegex,
        timeoutMs: resolveStepTimeoutMs(opts.timeoutMs, this.profile.defaultSendTimeoutMs),
        idleMs: opts.idleMs ?? this.profile.idleSettleMs,
        requireInitialByte: true,
        isActionDriven: true,
        ...(this.mode === "alt-screen" && shouldUseNoOpSilence(opts.timeoutMs)
          ? { noOpSilenceMs: 280 }
          : {}),
      },
      opts,
      true,
    );
  }

  getScreen(opts: Parameters<typeof buildScreenPayload>[3] = {}): ScreenResponse {
    return buildScreenPayload(this.id, this.mode, this.ensureVt100().snapshot(), opts);
  }

  resize(cols: number, rows: number): void {
    const c = Math.max(20, cols);
    const r = Math.max(10, rows);
    this.cols = c;
    this.rows = r;
    if (!this.terminal.closed) this.terminal.resize(c, r);
    this.vt100?.resize(c, r);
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
    return this.awaitAndFinish(
      startedAt,
      startCursor,
      {
        timeoutMs: clampStepTimeoutMs(opts.timeoutMs, 4000),
        idleMs: opts.idleMs ?? this.profile.idleSettleMs,
        requireInitialByte: false,
      },
      { maxLines: DEFAULT_MAX_LINES, maxBytes: DEFAULT_MAX_BYTES },
      true,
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
    return buildSessionSummary({
      id: this.id,
      profile: this.profile.name,
      state: this.mutable.state,
      mode: this.mode,
      seq: this.mutable.seq,
      pid: this.proc.pid,
      cwd: this.cwd,
      rawArgv: this.rawArgv,
      logPath: this.logPath,
      totalLines: this.logLines.length,
      exitCode: this.exitCode,
      createdAt: this.createdAt,
      lastActivityAt: this.lastActivityAt,
    });
  }

  async close(): Promise<void> {
    if (this.exitCode === null) {
      await terminateProcessTree(this.proc, (msg) => this.logLines.push(msg));
    }
    if (!this.terminal.closed) this.terminal.close();
    await this.logWriter.flush();
  }
}
