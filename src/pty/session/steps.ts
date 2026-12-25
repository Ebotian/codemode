import { type DebuggerSnapshot, EMPTY_DEBUGGER_SNAPSHOT } from "../diff-debugger.ts";
import {
  clampStepTimeoutMs,
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  DEFAULT_STEP_TIMEOUT_MS,
  type ResolvedProfileName,
  type SessionMode,
  type SessionState,
  type StepExecOptions,
  type StepResponse,
} from "../protocol.ts";
import { createTuiDiffState, type TuiDiffState } from "../tui-diff.ts";
import type { VtSnapshot } from "../vt100.ts";
import {
  buildStreamStepResponse,
  executeStreamDeltaStep,
  executeTuiRenderStep,
} from "./helpers.ts";

export function resolveStepTimeoutMs(requested: number | undefined, fallbackMs: number): number {
  return clampStepTimeoutMs(requested, Math.min(fallbackMs, DEFAULT_STEP_TIMEOUT_MS));
}

export function hasNonEmptyExpect(expect?: string): boolean {
  return expect !== undefined && expect.length > 0;
}

export function resolveReadWaitOpts(
  opts: StepExecOptions,
  idleSettleMs: number,
): { readonly waitMs: number; readonly idleMs: number } {
  const waitMs = clampStepTimeoutMs(
    opts.timeoutMs,
    hasNonEmptyExpect(opts.expect) ? DEFAULT_STEP_TIMEOUT_MS : 300,
  );
  return { waitMs, idleMs: opts.idleMs ?? Math.min(idleSettleMs, waitMs) };
}

export function shouldUseNoOpSilence(timeoutMs: number | undefined): boolean {
  return timeoutMs === undefined || timeoutMs === DEFAULT_STEP_TIMEOUT_MS;
}

export interface SessionStepMutable {
  seq: number;
  state: SessionState;
  debuggerSnapshot: DebuggerSnapshot;
  tuiState: TuiDiffState;
}

export function createSessionStepMutable(): SessionStepMutable {
  return {
    seq: 0,
    state: "running",
    debuggerSnapshot: EMPTY_DEBUGGER_SNAPSHOT,
    tuiState: createTuiDiffState(),
  };
}

export interface SessionStepEnv {
  readonly id: string;
  readonly profile: ResolvedProfileName;
  readonly mode: SessionMode;
  readonly diffDebugger: boolean;
  readonly exitCode: number | null;
  readonly ptyEof: boolean;
  readonly logLines: string[];
  readonly writeLog: (text: string) => void;
  readonly promptRegex: RegExp | null;
  readonly mutable: SessionStepMutable;
}

export function runStreamDeltaAndMutate(
  env: SessionStepEnv,
  rawSlice: string,
  timedOut: boolean,
  opts: {
    readonly stripEcho?: string;
    readonly full: boolean;
    readonly stripLinePatterns?: readonly RegExp[];
  },
): { readonly lines: readonly string[]; readonly startLineNumber: number } {
  const res = executeStreamDeltaStep({
    id: env.id,
    profile: env.profile,
    seq: env.mutable.seq,
    mode: env.mode,
    diffDebugger: env.diffDebugger,
    prevDebuggerSnapshot: env.mutable.debuggerSnapshot,
    exitCode: env.exitCode,
    ptyEof: env.ptyEof,
    rawSlice,
    timedOut,
    logLines: env.logLines,
    writeLog: env.writeLog,
    promptRegex: env.promptRegex,
    prevState: env.mutable.state,
    full: opts.full,
    ...(opts.stripEcho !== undefined ? { stripEcho: opts.stripEcho } : {}),
    ...(opts.stripLinePatterns !== undefined ? { stripLinePatterns: opts.stripLinePatterns } : {}),
  });
  env.mutable.debuggerSnapshot = res.nextDebuggerSnapshot;
  env.mutable.state = res.nextState;
  return { lines: res.lines, startLineNumber: res.startLineNumber };
}

export function finalizeStreamStep(
  env: SessionStepEnv,
  lines: readonly string[],
  startLineNumber: number,
  startedAtMs: number,
  timedOut: boolean,
  maxLines: number,
  maxBytes: number,
): StepResponse {
  env.mutable.seq++;
  return buildStreamStepResponse({
    id: env.id,
    profile: env.profile,
    seq: env.mutable.seq,
    state: env.mutable.state,
    mode: env.mode,
    exitCode: env.exitCode,
    lines,
    startLineNumber,
    totalLogLines: env.logLines.length,
    startedAtMs,
    timedOut,
    maxLines,
    maxBytes,
  });
}

export function finishSessionWaitStep(
  env: SessionStepEnv,
  params: {
    readonly startedAtMs: number;
    readonly slice: string;
    readonly timedOut: boolean;
    readonly isActionDriven: boolean;
    readonly opts: StepExecOptions;
    readonly getSnap: () => VtSnapshot;
    readonly stripLinePatterns?: readonly RegExp[];
  },
): StepResponse {
  const maxLines = params.opts.maxLines ?? DEFAULT_MAX_LINES;
  const maxBytes = params.opts.maxBytes ?? DEFAULT_MAX_BYTES;
  if (env.mode === "alt-screen") {
    env.mutable.seq++;
    const res = executeTuiRenderStep({
      id: env.id,
      profile: env.profile,
      seq: env.mutable.seq,
      mode: env.mode,
      exitCode: env.exitCode,
      ptyEof: env.ptyEof,
      startedAtMs: params.startedAtMs,
      timedOut: params.timedOut,
      snap: params.getSnap(),
      prevTuiState: env.mutable.tuiState,
      logLines: env.logLines,
      writeLog: env.writeLog,
      isActionDriven: params.isActionDriven,
      full: params.opts.full === true,
      ...(params.opts.focusPane !== undefined ? { focusPane: params.opts.focusPane } : {}),
      maxLines,
    });
    env.mutable.tuiState = res.nextTuiState;
    env.mutable.state = res.nextState;
    return res.step;
  }
  const delta = runStreamDeltaAndMutate(env, params.slice, params.timedOut, {
    full: params.opts.full === true,
    ...(params.stripLinePatterns !== undefined
      ? { stripLinePatterns: params.stripLinePatterns }
      : {}),
  });
  return finalizeStreamStep(
    env,
    delta.lines,
    delta.startLineNumber,
    params.startedAtMs,
    params.timedOut,
    maxLines,
    maxBytes,
  );
}
