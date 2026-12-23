import { createHostToolAvailability } from "../../../core/config/tool-probe.ts";
import { readStdinUtf8 } from "../common.ts";
import type { CachedTddEntry } from "./boundary.ts";
import {
  evaluatePiHookInput,
  evaluatePiHookInputAsync,
  type PiHookDecision,
  type PiHookEvalContext,
} from "./evaluate.ts";

const MAX_IN_FLIGHT = 64;

export function makeFailClosedDecision(reason: string, id?: string | number): PiHookDecision {
  const line = JSON.stringify({
    blocked: true,
    code: "HOOK_INTERNAL",
    reason: reason.slice(0, 240),
  });
  return id !== undefined
    ? { id, decision: "deny", reason: line }
    : { decision: "deny", reason: line };
}

export async function evaluateLineFailClosed(
  line: string,
  ctx: PiHookEvalContext,
): Promise<PiHookDecision> {
  try {
    return await evaluatePiHookInputAsync(line, ctx);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return makeFailClosedDecision(`hook server exception: ${msg}`);
  }
}

export function runPiHook(): number {
  const stdin = readStdinUtf8();
  if (!stdin.ok) {
    process.stdout.write(`${JSON.stringify(makeFailClosedDecision("stdin read failed"))}\n`);
    return 0;
  }
  try {
    const decision = evaluatePiHookInput(stdin.data);
    process.stdout.write(`${JSON.stringify(decision)}\n`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stdout.write(`${JSON.stringify(makeFailClosedDecision(`hook exception: ${msg}`))}\n`);
  }
  return 0;
}

export async function runPiHookServer(): Promise<number> {
  const availableTools = createHostToolAvailability();
  const tddCache = new Map<string, CachedTddEntry>();
  const ctx: PiHookEvalContext = { availableTools, tddCache };
  const inFlight = new Set<Promise<void>>();
  const queue: string[] = [];
  let stdinEnded = false;
  let resolveDone: (() => void) | null = null;

  const finishIfIdle = (): void => {
    if (stdinEnded && queue.length === 0 && inFlight.size === 0 && resolveDone !== null) {
      const done = resolveDone;
      resolveDone = null;
      done();
    }
  };

  const pump = (): void => {
    while (queue.length > 0 && inFlight.size < MAX_IN_FLIGHT) {
      const line = queue.shift();
      if (line === undefined) break;
      const task = evaluateLineFailClosed(line, ctx)
        .then((decision) => {
          process.stdout.write(`${JSON.stringify(decision)}\n`);
        })
        .finally(() => {
          inFlight.delete(task);
          if (inFlight.size < MAX_IN_FLIGHT && !stdinEnded) {
            process.stdin.resume();
          }
          pump();
          finishIfIdle();
        });
      inFlight.add(task);
    }
    if (inFlight.size >= MAX_IN_FLIGHT && !stdinEnded) {
      process.stdin.pause();
    }
  };

  let remainder = "";
  const decoder = new TextDecoder("utf-8", { fatal: false });
  await new Promise<void>((resolve) => {
    resolveDone = resolve;
    process.stdin.on("data", (chunk: Buffer | string) => {
      const text = typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
      remainder += text;
      let nlIdx = remainder.indexOf("\n");
      while (nlIdx >= 0) {
        let line = remainder.slice(0, nlIdx);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        remainder = remainder.slice(nlIdx + 1);
        // Never silently drop blank frames: return HOOK_INTERNAL matching single-shot runPiHook
        queue.push(line);
        nlIdx = remainder.indexOf("\n");
      }
      pump();
    });
    process.stdin.on("end", () => {
      remainder += decoder.decode();
      if (remainder.length > 0) {
        const line = remainder.endsWith("\r") ? remainder.slice(0, -1) : remainder;
        remainder = "";
        queue.push(line);
      }
      stdinEnded = true;
      pump();
      finishIfIdle();
    });
    process.stdin.on("error", () => {
      stdinEnded = true;
      pump();
      finishIfIdle();
    });
    process.stdin.resume();
  });

  await Promise.all(inFlight);
  await new Promise<void>((resolve) => {
    process.stdout.write("", () => resolve());
  });
  return 0;
}
