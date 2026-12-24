import { packDelta } from "../ops/codec.ts";
import { extraEvidence } from "../ops/focus.ts";
import {
  nextEvent,
  type WatchContext,
  type WatchEventKind,
  type WatchTransition,
} from "../ops/watch.ts";

export type ObserveLedger = NonNullable<Parameters<typeof extraEvidence>[2]>["ledger"];

export interface ObserveInput {
  readonly eventId: string;
  readonly watchCtx: WatchContext;
  readonly watchEvent: WatchEventKind;
  readonly rawLines: readonly string[];
  readonly baselineText?: string;
  readonly baselineCompacted: boolean;
  readonly budgetBytes: number;
  readonly taskSucceededQuietly: boolean;
  readonly childErrorConsumedByParent: boolean;
  readonly suggestedNextAction?: string;
  readonly ledger?: ObserveLedger;
}

export interface ObserveReceipt {
  readonly ok: boolean;
  readonly transition: WatchTransition;
  readonly visibleText: string;
  readonly hintLine: string | null;
  readonly hintEscapedBytes: number;
  readonly totalUtf8Bytes: number;
  readonly suppressedChildNoiseBytes: number;
}

const MAX_HINT_ESCAPED_BYTES = 96;

function clipEscapedHint(rawHint: string): {
  readonly hint: string;
  readonly escapedBytes: number;
} {
  let out = "";
  for (let i = 0; i < rawHint.length; ) {
    const cp = rawHint.codePointAt(i) ?? 0;
    const step = cp > 0xffff ? 2 : 1;
    const cand = out + rawHint.slice(i, i + step);
    if (Buffer.byteLength(JSON.stringify(cand), "utf8") > MAX_HINT_ESCAPED_BYTES) break;
    out = cand;
    i += step;
  }
  return { hint: out, escapedBytes: Buffer.byteLength(JSON.stringify(out), "utf8") };
}

/** Evaluate wait-state transition and determine whether control-plane action hint is required. */
export function readyFacts(input: ObserveInput): {
  readonly transition: WatchTransition;
  readonly suppressExtraSurface: boolean;
} {
  const transition = nextEvent(input.watchCtx, input.watchEvent);
  const suppressExtraSurface = input.taskSucceededQuietly || input.childErrorConsumedByParent;
  return { transition, suppressExtraSurface };
}

/** Extract protected anchors + freed-budget diagnostics, formatting <= 96 B escaped single hint if needed. */
export function primary(input: ObserveInput): {
  readonly transition: WatchTransition;
  readonly coreText: string;
  readonly hintLine: string | null;
  readonly hintEscapedBytes: number;
  readonly suppressExtraSurface: boolean;
} {
  const facts = readyFacts(input);
  if (facts.suppressExtraSurface) {
    return {
      transition: facts.transition,
      coreText: input.rawLines.join("\n"),
      hintLine: null,
      hintEscapedBytes: 0,
      suppressExtraSurface: true,
    };
  }

  const focused = extraEvidence(input.rawLines, input.budgetBytes, {
    ...(input.ledger !== undefined ? { ledger: input.ledger } : {}),
    eventId: `${input.eventId}:focus`,
    epoch: input.watchCtx.activeScope.epoch,
  });

  const rawHint =
    input.suggestedNextAction !== undefined && input.suggestedNextAction.trim().length > 0
      ? input.suggestedNextAction.trim()
      : !facts.transition.isTerminal
        ? facts.transition.statusHint
        : null;

  const clipped = rawHint !== null ? clipEscapedHint(rawHint) : null;

  return {
    transition: facts.transition,
    coreText: focused.selectedLines.join("\n"),
    hintLine: clipped?.hint ?? null,
    hintEscapedBytes: clipped?.escapedBytes ?? 0,
    suppressExtraSurface: false,
  };
}

/** Render final bounded UTF-8 frame combining core protected facts and single <= 96 B hint. */
export function frame(input: ObserveInput): ObserveReceipt {
  const p = primary(input);
  if (p.suppressExtraSurface) {
    const raw = input.rawLines.join("\n");
    return {
      ok: true,
      transition: p.transition,
      visibleText: raw,
      hintLine: null,
      hintEscapedBytes: 0,
      totalUtf8Bytes: Buffer.byteLength(raw, "utf8"),
      suppressedChildNoiseBytes: 0,
    };
  }

  const hintReserve = p.hintLine !== null ? Buffer.byteLength(p.hintLine, "utf8") + 1 : 0;
  const payloadBudget = Math.max(0, input.budgetBytes - hintReserve);
  const packed = packDelta({
    ...(input.baselineText !== undefined ? { baselineText: input.baselineText } : {}),
    currentText: p.coreText,
    budgetBytes: payloadBudget,
    epochMatches: input.watchCtx.activeScope.epoch === input.watchCtx.expectedScope.epoch,
    baselineCompacted: input.baselineCompacted,
    ...(input.ledger !== undefined ? { ledger: input.ledger } : {}),
    eventId: `${input.eventId}:codec`,
    epoch: input.watchCtx.activeScope.epoch,
  });

  const combined =
    p.hintLine !== null && packed.encoded.length > 0
      ? `${packed.encoded}\n${p.hintLine}`
      : (p.hintLine ?? packed.encoded);
  const totalUtf8Bytes = Buffer.byteLength(combined, "utf8");

  return {
    ok: totalUtf8Bytes <= input.budgetBytes && p.hintEscapedBytes <= MAX_HINT_ESCAPED_BYTES,
    transition: p.transition,
    visibleText: combined,
    hintLine: p.hintLine,
    hintEscapedBytes: p.hintEscapedBytes,
    totalUtf8Bytes,
    suppressedChildNoiseBytes: Math.max(
      0,
      Buffer.byteLength(input.rawLines.join("\n"), "utf8") - Buffer.byteLength(p.coreText, "utf8"),
    ),
  };
}
