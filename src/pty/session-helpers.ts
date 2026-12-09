import type { LogResponse, ResolvedProfileName, SessionMode } from "./protocol.ts";
import { sanitizeStreamText } from "./sanitize.ts";

export interface WaitDeltaOptions {
  readonly promptRegex: RegExp | null;
  readonly timeoutMs: number;
  readonly idleMs: number;
  readonly requireInitialByte: boolean;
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
    const idleDelayMs = opts.idleMs;
    const timeoutDelayMs = opts.timeoutMs;

    const cleanup = (): void => {
      src.removeWaiter(onUpdate);
      clearTimeout(hardTimer);
      if (idleTimer !== null) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
    };

    const finish = (timedOut: boolean): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ timedOut, exited: src.isEof() || src.getExitCode() !== null });
    };

    const armIdleTimer = (): void => {
      if (idleTimer !== null) {
        clearTimeout(idleTimer);
      }
      idleTimer = setTimeout(() => {
        finish(false);
      }, idleDelayMs);
    };

    const onUpdate = (): void => {
      if (settled) return;
      if (src.isEof()) {
        const drainMs = 25;
        setTimeout(() => finish(false), drainMs);
        return;
      }
      if (src.getMode() === "alt-screen") {
        armIdleTimer();
        return;
      }
      const slice = src.getSlice(startCursor);
      if (opts.promptRegex !== null && isPromptMatched(slice, opts.promptRegex)) {
        finish(false);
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

export async function terminateProcessTree(
  proc: Bun.Subprocess<"ignore", "pipe", "pipe"> | Bun.Subprocess,
  logWarn: (msg: string) => void,
): Promise<void> {
  const signalTree = (sig: "SIGTERM" | "SIGKILL"): void => {
    try {
      process.kill(-proc.pid, sig);
    } catch (err) {
      try {
        proc.kill(sig);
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
    lines.push(`cm-pty send ${shellQuote(id)} ${shellQuote(cmd)}`);
  }
  lines.push(`cm-pty close ${shellQuote(id)}`);
  return lines.join("\n");
}
