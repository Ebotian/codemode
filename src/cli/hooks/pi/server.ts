import * as readline from "node:readline";
import { createHostToolAvailability } from "../../../core/config/tool-probe.ts";
import { readStdinUtf8 } from "../common.ts";
import type { CachedTddEntry } from "./boundary.ts";
import {
  evaluatePiHookInput,
  evaluatePiHookInputAsync,
  type PiHookDecision,
  type PiHookEvalContext,
} from "./evaluate.ts";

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
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });
  const inFlight = new Set<Promise<void>>();
  for await (const line of rl) {
    if (line.trim().length === 0) continue;
    const task = evaluateLineFailClosed(line, ctx)
      .then((decision) => {
        process.stdout.write(`${JSON.stringify(decision)}\n`);
      })
      .finally(() => {
        inFlight.delete(task);
      });
    inFlight.add(task);
  }
  await Promise.all(inFlight);
  return 0;
}
