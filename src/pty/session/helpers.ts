import type { ScopeEpoch } from "../../interaction/base/scope.ts";
import { nextEvent, type WatchFsmState } from "../../interaction/ops/watch.ts";
import { renderScreenSlice } from "../cli/format.ts";
import { compressDebuggerOutput, type DebuggerSnapshot } from "../diff-debugger.ts";
import { type ResolvedProfile, resolveExpectRegex } from "../profiles.ts";
import type {
  ResolvedProfileName,
  ScreenResponse,
  SessionMode,
  SessionState,
  StepResponse,
} from "../protocol.ts";
import { collapseRepetitions, sanitizeStreamText, truncateLinesBudget } from "../sanitize.ts";
import { renderTuiFrame, type TuiDiffState } from "../tui-diff.ts";
import { extractTuiFrame } from "../tui-extract.ts";
import type { VtSnapshot } from "../vt100.ts";
import { compilePromptRegex } from "./io.ts";

export interface WaitDeltaOptions {
  readonly promptRegex: RegExp | null;
  readonly fallbackPromptRegex?: RegExp | null;
  readonly stripEcho?: string;
  readonly timeoutMs: number;
  readonly idleMs: number;
  readonly requireInitialByte: boolean;
  readonly maxCoalesceMs?: number;
  readonly isActionDriven?: boolean;
  readonly noOpSilenceMs?: number;
}

export interface WaitDeltaResult {
  readonly timedOut: boolean;
  readonly exited: boolean;
}

export interface StreamWaitSource {
  readonly getSlice: (startCursor: number) => string;
  readonly isEof: () => boolean;
  readonly getExitCode: () => number | null;
  readonly getMode: () => SessionMode;
  readonly getSyncEndCount: () => number;
  readonly hasGridContent?: () => boolean;
  readonly addWaiter: (fn: () => void) => void;
  readonly removeWaiter: (fn: () => void) => void;
}

export function isPromptMatched(
  slice: string,
  promptRegex: RegExp | null,
  stripEcho?: string,
): boolean {
  if (promptRegex === null) return false;
  const tail = slice.length > 4096 ? slice.slice(-4096) : slice;
  const clean =
    stripEcho !== undefined && slice.length <= 4096
      ? sanitizeStreamText(tail, { stripEcho })
      : sanitizeStreamText(tail);
  const re =
    promptRegex.global || promptRegex.sticky ? compilePromptRegex(promptRegex) : promptRegex;
  return re?.test(clean) === true;
}

export function waitForStreamDelta(
  src: StreamWaitSource,
  startCursor: number,
  opts: WaitDeltaOptions,
): Promise<WaitDeltaResult> {
  return new Promise((resolve) => {
    let settled = false;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let coalesceTimer: ReturnType<typeof setTimeout> | null = null;
    let exitDrainTimer: ReturnType<typeof setTimeout> | null = null;
    let noOpTimer: ReturnType<typeof setTimeout> | null = null;
    const idleDelayMs = opts.idleMs;
    const timeoutDelayMs = opts.timeoutMs;
    const maxCoalesceMs = opts.maxCoalesceMs ?? 380;
    const actionAltSettleMs = 55;
    const openAltSettleMs = 90;
    const syncCoalesceMs = 35;
    const fallbackSettleMs = 40;
    const exitDrainMs = 15;
    const altSettleMs =
      opts.isActionDriven === true
        ? Math.min(idleDelayMs, actionAltSettleMs)
        : Math.min(idleDelayMs, openAltSettleMs);
    const compiledPrompt = compilePromptRegex(opts.promptRegex);
    const compiledFallback = compilePromptRegex(opts.fallbackPromptRegex ?? null);
    const initSyncCount = src.getSyncEndCount();

    const cleanup = (): void => {
      src.removeWaiter(onUpdate);
      clearTimeout(hardTimer);
      if (idleTimer !== null) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      if (coalesceTimer !== null) {
        clearTimeout(coalesceTimer);
        coalesceTimer = null;
      }
      if (exitDrainTimer !== null) {
        clearTimeout(exitDrainTimer);
        exitDrainTimer = null;
      }
      if (noOpTimer !== null) {
        clearTimeout(noOpTimer);
        noOpTimer = null;
      }
    };

    const finish = (timedOut: boolean): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ timedOut, exited: src.isEof() || src.getExitCode() !== null });
    };

    const armIdleTimer = (delay = idleDelayMs, timedOutOnFire = false): void => {
      if (idleTimer !== null) {
        clearTimeout(idleTimer);
      }
      idleTimer = setTimeout(() => {
        finish(timedOutOnFire);
      }, delay);
    };

    const armCoalesceCap = (): void => {
      if (coalesceTimer !== null) return;
      coalesceTimer = setTimeout(() => {
        finish(false);
      }, maxCoalesceMs);
    };

    const onUpdate = (): void => {
      if (settled) return;
      if (src.isEof()) {
        finish(false);
        return;
      }
      if (src.getExitCode() !== null) {
        if (exitDrainTimer === null) {
          exitDrainTimer = setTimeout(() => finish(false), exitDrainMs);
        }
        return;
      }
      const slice = src.getSlice(startCursor);
      if (src.getMode() === "alt-screen") {
        const hasContent = src.hasGridContent ? src.hasGridContent() : true;
        if (slice.length > 0 && hasContent) {
          if (noOpTimer !== null) {
            clearTimeout(noOpTimer);
            noOpTimer = null;
          }
          armCoalesceCap();
          const syncSettled = src.getSyncEndCount() > initSyncCount;
          armIdleTimer(syncSettled ? Math.min(altSettleMs, syncCoalesceMs) : altSettleMs);
        } else if (!opts.requireInitialByte && slice.length === 0) {
          armIdleTimer(altSettleMs);
        } else if (
          opts.isActionDriven === true &&
          hasContent &&
          slice.length === 0 &&
          opts.noOpSilenceMs !== undefined &&
          opts.noOpSilenceMs > 0 &&
          noOpTimer === null
        ) {
          noOpTimer = setTimeout(() => finish(false), Math.min(timeoutDelayMs, opts.noOpSilenceMs));
        }
        return;
      }
      if (compiledPrompt !== null && isPromptMatched(slice, compiledPrompt, opts.stripEcho)) {
        finish(false);
        return;
      }
      if (compiledFallback !== null && isPromptMatched(slice, compiledFallback, opts.stripEcho)) {
        armIdleTimer(Math.min(idleDelayMs, fallbackSettleMs), true);
        return;
      }
      if (compiledPrompt === null && (slice.length > 0 || !opts.requireInitialByte)) {
        armIdleTimer();
      }
    };

    const hardTimer = setTimeout(() => {
      finish(true);
    }, timeoutDelayMs);

    src.addWaiter(onUpdate);
    onUpdate();
  });
}

export function waitForProfileDelta(
  src: StreamWaitSource,
  startCursor: number,
  profile: ResolvedProfile,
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
  const effectiveExpect =
    opts.expect !== undefined && opts.expect.length > 0 ? opts.expect : undefined;
  const promptRegex =
    opts.promptOverride !== undefined
      ? opts.promptOverride
      : resolveExpectRegex(profile, effectiveExpect);
  const fallbackPromptRegex = effectiveExpect !== undefined ? profile.promptRegex : null;
  return waitForStreamDelta(src, startCursor, {
    promptRegex,
    fallbackPromptRegex,
    timeoutMs: opts.timeoutMs,
    idleMs: opts.idleMs,
    requireInitialByte: opts.requireInitialByte,
    ...(opts.stripEcho !== undefined ? { stripEcho: opts.stripEcho } : {}),
    ...(opts.isActionDriven !== undefined ? { isActionDriven: opts.isActionDriven } : {}),
    ...(opts.noOpSilenceMs !== undefined ? { noOpSilenceMs: opts.noOpSilenceMs } : {}),
  });
}

export function executeTuiRenderStep(params: {
  readonly id: string;
  readonly profile: ResolvedProfileName;
  readonly seq: number;
  readonly mode: SessionMode;
  readonly exitCode: number | null;
  readonly ptyEof: boolean;
  readonly startedAtMs: number;
  readonly timedOut: boolean;
  readonly snap: VtSnapshot;
  readonly prevTuiState: TuiDiffState;
  readonly logLines: string[];
  readonly writeLog: (text: string) => void;
  readonly isActionDriven: boolean;
  readonly full: boolean;
  readonly focusPane?: number;
  readonly maxLines: number;
}): {
  readonly step: StepResponse;
  readonly nextTuiState: TuiDiffState;
  readonly nextState: SessionState;
} {
  if (params.exitCode !== null || params.ptyEof) {
    return {
      nextTuiState: params.prevTuiState,
      nextState: "exited",
      step: {
        id: params.id,
        profile: params.profile,
        seq: params.seq,
        state: "exited",
        mode: params.mode,
        elapsedMs: Date.now() - params.startedAtMs,
        deltaLines: 0,
        totalLines: params.logLines.length,
        truncated: false,
        omittedLines: 0,
        timedOut: params.timedOut,
        exitCode: params.exitCode,
        logCommand: null,
        output: "",
      },
    };
  }

  const frame = extractTuiFrame(params.snap);
  const rendered = renderTuiFrame(frame, params.prevTuiState, {
    sessionId: params.id,
    isActionDriven: params.isActionDriven,
    full: params.full,
    ...(params.focusPane !== undefined ? { focusPane: params.focusPane } : {}),
    maxLines: params.maxLines,
  });
  const outLines = rendered.text.length === 0 ? [] : rendered.text.split("\n");
  if (outLines.length > 0) {
    params.logLines.push(...outLines);
    params.writeLog(`${outLines.join("\n")}\n`);
  }
  const nextState: SessionState = params.timedOut ? "running" : "alt-screen";
  return {
    nextTuiState: rendered.next,
    nextState,
    step: {
      id: params.id,
      profile: params.profile,
      seq: params.seq,
      state: nextState,
      mode: params.mode,
      elapsedMs: Date.now() - params.startedAtMs,
      deltaLines: outLines.length,
      totalLines: params.logLines.length,
      truncated: rendered.truncated,
      omittedLines: rendered.omittedLines,
      timedOut: params.timedOut,
      exitCode: params.exitCode,
      logCommand: rendered.logCommand,
      output: rendered.text,
    },
  };
}

export function executeStreamDeltaStep(params: {
  readonly id: string;
  readonly profile: ResolvedProfileName;
  readonly seq: number;
  readonly mode: SessionMode;
  readonly diffDebugger: boolean;
  readonly prevDebuggerSnapshot: DebuggerSnapshot;
  readonly exitCode: number | null;
  readonly ptyEof: boolean;
  readonly rawSlice: string;
  readonly timedOut: boolean;
  readonly logLines: string[];
  readonly writeLog: (text: string) => void;
  readonly stripEcho?: string;
  readonly promptRegex: RegExp | null;
  readonly full: boolean;
  readonly prevState?: SessionState;
  readonly stripLinePatterns?: readonly RegExp[];
}): {
  readonly lines: readonly string[];
  readonly startLineNumber: number;
  readonly nextDebuggerSnapshot: DebuggerSnapshot;
  readonly nextState: SessionState;
} {
  const clean = sanitizeStreamText(params.rawSlice, {
    ...(params.stripEcho !== undefined ? { stripEcho: params.stripEcho } : {}),
    promptRegex: params.promptRegex,
    ...(params.stripLinePatterns !== undefined
      ? { stripLinePatterns: params.stripLinePatterns }
      : {}),
  });

  let processed = clean;
  let nextSnapshot = params.prevDebuggerSnapshot;
  if (params.diffDebugger && !params.full && clean.length > 0) {
    const compressed = compressDebuggerOutput(clean, params.prevDebuggerSnapshot);
    processed = compressed.text;
    nextSnapshot = compressed.next;
  }

  const rawLines = processed.length === 0 ? [] : processed.split("\n");
  const collapsed = collapseRepetitions(rawLines);
  const startLineNumber = params.logLines.length + 1;
  if (collapsed.length > 0) {
    params.logLines.push(...collapsed);
    params.writeLog(`${collapsed.join("\n")}\n`);
  }

  const promptReady = isPromptMatched(params.rawSlice, params.promptRegex, params.stripEcho);
  let nextState: SessionState;
  if (params.exitCode !== null || params.ptyEof) {
    nextState = "exited";
  } else if (params.mode === "alt-screen") {
    nextState = "alt-screen";
  } else if (promptReady) {
    nextState = "ready";
  } else if (params.timedOut || params.promptRegex !== null) {
    nextState = params.prevState === "ready" && params.rawSlice.length === 0 ? "ready" : "running";
  } else {
    nextState = "ready";
  }

  return {
    lines: collapsed,
    startLineNumber,
    nextDebuggerSnapshot: nextSnapshot,
    nextState,
  };
}

export function deriveWatchStateForStep(params: {
  readonly jobId: string;
  readonly state: WatchFsmState;
  readonly timedOut: boolean;
  readonly exited: boolean;
  readonly exitCode: number | null;
  readonly scope: ScopeEpoch;
  readonly nowUtc: string;
}): { readonly nextState: WatchFsmState; readonly statusHint: string } {
  const event = params.exited
    ? params.exitCode === 0
      ? "EXIT_OK"
      : params.exitCode !== null
        ? "EXIT_ERR"
        : "EOF"
    : params.timedOut
      ? "SILENCE_TIMEOUT"
      : "PROGRESS_BYTES";
  const tr = nextEvent(
    {
      jobId: params.jobId,
      batchId: params.jobId,
      state: params.state,
      eventSeq: 1,
      activeScope: params.scope,
      expectedScope: {
        scopeId: params.scope.scopeId,
        actor: params.scope.actor,
        cwd: params.scope.cwd,
        epoch: params.scope.epoch,
      },
      nowUtc: params.nowUtc,
    },
    event,
  );
  return { nextState: tr.nextState, statusHint: tr.statusHint };
}

export function buildStreamStepResponse(params: {
  readonly id: string;
  readonly profile: ResolvedProfileName;
  readonly seq: number;
  readonly state: SessionState;
  readonly mode: SessionMode;
  readonly exitCode: number | null;
  readonly lines: readonly string[];
  readonly startLineNumber: number;
  readonly totalLogLines: number;
  readonly startedAtMs: number;
  readonly timedOut: boolean;
  readonly maxLines: number;
  readonly maxBytes: number;
}): StepResponse {
  const budgeted = truncateLinesBudget(
    params.lines,
    params.maxLines,
    params.maxBytes,
    params.id,
    params.startLineNumber,
  );
  return {
    id: params.id,
    profile: params.profile,
    seq: params.seq,
    state: params.state,
    mode: params.mode,
    elapsedMs: Date.now() - params.startedAtMs,
    deltaLines: params.lines.length,
    totalLines: params.totalLogLines,
    truncated: budgeted.truncated,
    omittedLines: budgeted.omittedLines,
    timedOut: params.timedOut,
    exitCode: params.exitCode,
    logCommand: budgeted.logCommand,
    output: budgeted.lines.join("\n"),
  };
}

export function buildScreenPayload(
  id: string,
  mode: SessionMode,
  snap: VtSnapshot,
  opts: {
    readonly pane?: number;
    readonly startLine?: number;
    readonly endLine?: number;
    readonly full?: boolean;
    readonly rawGrid?: boolean;
  },
): ScreenResponse {
  const frame = extractTuiFrame(snap);
  return {
    id,
    cols: snap.cols,
    rows: snap.rows,
    mode,
    panes: frame.panes.length,
    output: renderScreenSlice(frame, opts),
  };
}
