import { appendFileSync } from "node:fs";
import { compressDebuggerOutput, type DebuggerSnapshot } from "./diff-debugger.ts";
import { renderScreenSlice } from "./format.ts";
import { type ResolvedProfile, resolveExpectRegex } from "./profiles.ts";
import type {
  LogResponse,
  ResolvedProfileName,
  ScreenResponse,
  SessionMode,
  SessionState,
  StepResponse,
} from "./protocol.ts";
import { collapseRepetitions, sanitizeStreamText, truncateLinesBudget } from "./sanitize.ts";
import { renderTuiFrame, type TuiDiffState } from "./tui-diff.ts";
import { extractTuiFrame } from "./tui-extract.ts";
import type { VtSnapshot } from "./vt100.ts";

export interface WaitDeltaOptions {
  readonly promptRegex: RegExp | null;
  readonly fallbackPromptRegex?: RegExp | null;
  readonly timeoutMs: number;
  readonly idleMs: number;
  readonly requireInitialByte: boolean;
  readonly maxCoalesceMs?: number;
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

export function isPromptMatched(slice: string, promptRegex: RegExp | null): boolean {
  if (promptRegex === null) return false;
  const tail = slice.length > 4096 ? slice.slice(-4096) : slice;
  const clean = sanitizeStreamText(tail);
  const flags = promptRegex.flags.replace(/[gy]/g, "");
  const re = new RegExp(promptRegex.source, flags);
  return re.test(clean);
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
    const idleDelayMs = opts.idleMs;
    const timeoutDelayMs = opts.timeoutMs;
    const maxCoalesceMs = opts.maxCoalesceMs ?? 380;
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
      if (src.isEof() || src.getExitCode() !== null) {
        const drainMs = 25;
        setTimeout(() => finish(false), drainMs);
        return;
      }
      const slice = src.getSlice(startCursor);
      if (src.getMode() === "alt-screen") {
        const hasContent = src.hasGridContent ? src.hasGridContent() : true;
        if (slice.length > 0 && hasContent) {
          armCoalesceCap();
          const syncSettled = src.getSyncEndCount() > initSyncCount;
          const syncCoalesceMs = 35;
          armIdleTimer(syncSettled ? Math.min(idleDelayMs, syncCoalesceMs) : idleDelayMs);
        } else if (!opts.requireInitialByte && slice.length === 0) {
          armIdleTimer();
        }
        return;
      }
      if (opts.promptRegex !== null && isPromptMatched(slice, opts.promptRegex)) {
        finish(false);
        return;
      }
      if (
        opts.fallbackPromptRegex !== undefined &&
        opts.fallbackPromptRegex !== null &&
        isPromptMatched(slice, opts.fallbackPromptRegex)
      ) {
        armIdleTimer(idleDelayMs, true);
        return;
      }
      if (opts.promptRegex === null && (slice.length > 0 || !opts.requireInitialByte)) {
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
    readonly timeoutMs: number;
    readonly idleMs: number;
    readonly requireInitialByte: boolean;
  },
): Promise<WaitDeltaResult> {
  const promptRegex =
    opts.promptOverride !== undefined
      ? opts.promptOverride
      : resolveExpectRegex(profile, opts.expect);
  const fallbackPromptRegex = opts.expect !== undefined ? profile.promptRegex : null;
  return waitForStreamDelta(src, startCursor, {
    promptRegex,
    fallbackPromptRegex,
    timeoutMs: opts.timeoutMs,
    idleMs: opts.idleMs,
    requireInitialByte: opts.requireInitialByte,
  });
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
  readonly logPath: string;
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
    appendFileSync(params.logPath, `${outLines.join("\n")}\n`, "utf8");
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
  readonly logPath: string;
  readonly stripEcho?: string;
  readonly promptRegex: RegExp | null;
  readonly full: boolean;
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
    appendFileSync(params.logPath, `${collapsed.join("\n")}\n`, "utf8");
  }

  const promptReady = isPromptMatched(params.rawSlice, params.promptRegex);
  let nextState: SessionState;
  if (params.exitCode !== null || params.ptyEof) {
    nextState = "exited";
  } else if (params.mode === "alt-screen") {
    nextState = "alt-screen";
  } else if (promptReady) {
    nextState = "ready";
  } else if (params.timedOut) {
    nextState = "running";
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
