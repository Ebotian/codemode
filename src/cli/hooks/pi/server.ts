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

export function runPiHook(): number {
  const stdin = readStdinUtf8();
  if (!stdin.ok) {
    process.stdout.write(`${JSON.stringify({ decision: "allow" })}\n`);
    return 0;
  }
  const decision = evaluatePiHookInput(stdin.data);
  process.stdout.write(`${JSON.stringify(decision)}\n`);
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
    const task = evaluatePiHookInputAsync(line, ctx)
      .catch((): PiHookDecision => ({ decision: "allow" }))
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
