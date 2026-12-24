import { countOnce, EvidenceLedger } from "../base/ledger.ts";

export interface FrameEncodeResult {
  readonly ok: boolean;
  readonly encoded: string;
  readonly headBytes: number;
  readonly tailBytes: number;
  readonly utf8Bytes: number;
  readonly fellBackRaw: boolean;
}

export interface FrameDecodeResult {
  readonly ok: boolean;
  readonly raw: string;
  readonly headBytes: number;
  readonly tailBytes: number;
  readonly reason?: string;
}

/** Measure exact UTF-8 byte length (never UTF-16 .length). */
export function utf8ByteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

/**
 * Slice `text` strictly to <= `maxBytes` UTF-8 bytes without ever splitting
 * a multi-byte UTF-8 sequence or UTF-16 surrogate pair.
 */
export function sliceUtf8Safe(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || text.length === 0) return "";
  if (utf8ByteLength(text) <= maxBytes) return text;
  let endIdx = 0;
  let usedBytes = 0;
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i) ?? 0;
    const unitLen = cp > 0xffff ? 2 : 1;
    const charStr = text.slice(i, i + unitLen);
    const charBytes = utf8ByteLength(charStr);
    if (usedBytes + charBytes > maxBytes) break;
    usedBytes += charBytes;
    endIdx = i + unitLen;
    i += unitLen;
  }
  return text.slice(0, endIdx);
}

/** Slice suffix of `text` strictly <= `maxBytes` UTF-8 bytes on codepoint/surrogate boundaries. */
export function sliceUtf8TailSafe(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || text.length === 0) return "";
  if (utf8ByteLength(text) <= maxBytes) return text;
  const codepoints: string[] = [];
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i) ?? 0;
    const unitLen = cp > 0xffff ? 2 : 1;
    codepoints.push(text.slice(i, i + unitLen));
    i += unitLen;
  }
  let used = 0;
  let start = codepoints.length;
  for (let idx = codepoints.length - 1; idx >= 0; idx--) {
    const ch = codepoints[idx] ?? "";
    const cb = utf8ByteLength(ch);
    if (used + cb > maxBytes) break;
    used += cb;
    start = idx;
  }
  return codepoints.slice(start).join("");
}

/** Byte-stuff any line starting with '@' as '@@' to prevent marker/frame spoofing. */
export function escapeLeadingAt(text: string): string {
  return text
    .split("\n")
    .map((line) => (line.startsWith("@") ? `@${line}` : line))
    .join("\n");
}

/** Reverse leading '@' byte-stuffing losslessly. */
export function unescapeLeadingAt(text: string): string {
  return text
    .split("\n")
    .map((line) => (line.startsWith("@@") ? line.slice(1) : line))
    .join("\n");
}

/** Decode reversible @F <head> <tail> v1 frame and verify byte totals. */
export function decodeFrame(encoded: string): FrameDecodeResult {
  const nl = encoded.indexOf("\n");
  if (nl < 0)
    return { ok: false, raw: "", headBytes: 0, tailBytes: 0, reason: "missing @F header" };
  const m = /^@F (\d+) (\d+) v1$/.exec(encoded.slice(0, nl));
  if (m === null)
    return { ok: false, raw: "", headBytes: 0, tailBytes: 0, reason: "invalid @F header" };
  const headBytes = Number(m[1]);
  const tailBytes = Number(m[2]);
  const raw = unescapeLeadingAt(encoded.slice(nl + 1));
  const actual = utf8ByteLength(raw);
  if (headBytes + tailBytes !== actual) {
    return {
      ok: false,
      raw,
      headBytes,
      tailBytes,
      reason: `payload bytes mismatch (${headBytes}+${tailBytes} != ${actual})`,
    };
  }
  return { ok: true, raw, headBytes, tailBytes };
}

/** Encode payload into a reversible byte-stuffed @F frame under strict UTF-8 budget. */
export function fitFrame(
  rawText: string,
  budgetBytes: number,
  ledger = new EvidenceLedger(),
  eventId = "frame-0",
  epoch = 0,
): FrameEncodeResult {
  const safeBudget = Math.max(0, Math.floor(budgetBytes));
  const escapedFull = escapeLeadingAt(rawText);
  const fullPayloadBytes = utf8ByteLength(rawText);
  const headerFull = `@F ${fullPayloadBytes} 0 v1\n`;
  const candidateFull = `${headerFull}${escapedFull}`;

  let encoded = candidateFull;
  let headBytes = fullPayloadBytes;
  let tailBytes = 0;
  let fellBackRaw = false;

  if (utf8ByteLength(candidateFull) > safeBudget) {
    fellBackRaw = true;
    // Reserve space for header (@F <h> <t> v1\n <= 24B) + separator '\n...\n' (5B)
    const minHeaderEstimate = 28;
    if (safeBudget <= minHeaderEstimate) {
      encoded = sliceUtf8Safe(rawText, safeBudget);
      headBytes = utf8ByteLength(encoded);
      tailBytes = 0;
    } else {
      const bodyBudget = safeBudget - minHeaderEstimate;
      const headBudget = Math.floor(bodyBudget * 0.45);
      const tailBudget = Math.max(0, bodyBudget - headBudget);
      let headRaw = sliceUtf8Safe(rawText, headBudget);
      let tailRaw = sliceUtf8TailSafe(rawText, tailBudget);
      let combinedRaw = `${headRaw}\n...\n${tailRaw}`;
      let escapedBody = escapeLeadingAt(combinedRaw);
      headBytes = utf8ByteLength(headRaw);
      tailBytes = utf8ByteLength(tailRaw);
      const build = () => `@F ${utf8ByteLength(combinedRaw)} 0 v1\n${escapedBody}`;
      encoded = build();
      // Tight loop guarantee: shrink if escaping added extra '@' bytes
      let shrinkStep = 8;
      while (utf8ByteLength(encoded) > safeBudget && (headRaw.length > 0 || tailRaw.length > 0)) {
        const nextHeadB = Math.max(0, utf8ByteLength(headRaw) - shrinkStep);
        const nextTailB = Math.max(0, utf8ByteLength(tailRaw) - shrinkStep);
        headRaw = sliceUtf8Safe(headRaw, nextHeadB);
        tailRaw = sliceUtf8TailSafe(tailRaw, nextTailB);
        combinedRaw = tailRaw.length > 0 ? `${headRaw}\n...\n${tailRaw}` : headRaw;
        escapedBody = escapeLeadingAt(combinedRaw);
        headBytes = utf8ByteLength(combinedRaw);
        tailBytes = 0;
        encoded = build();
        shrinkStep = Math.max(4, Math.floor(shrinkStep * 1.5));
      }
      if (utf8ByteLength(encoded) > safeBudget) {
        encoded = sliceUtf8Safe(rawText, safeBudget);
        headBytes = utf8ByteLength(encoded);
        tailBytes = 0;
      }
    }
  }

  const outBytes = utf8ByteLength(encoded);
  countOnce(ledger, {
    record: {
      eventId,
      canonicalId: "codec-fit-frame",
      rawBytes: fullPayloadBytes,
      finalModelUtf8Bytes: outBytes,
      visibleAnchors: [],
      epoch,
    },
    isAlias: false,
    modelBytesState: { kind: "known", value: outBytes },
  });

  return {
    ok: outBytes <= safeBudget,
    encoded,
    headBytes,
    tailBytes,
    utf8Bytes: outBytes,
    fellBackRaw,
  };
}

export interface PackDeltaInput {
  readonly baselineText?: string;
  readonly currentText: string;
  readonly budgetBytes: number;
  readonly epochMatches: boolean;
  readonly baselineCompacted: boolean;
  readonly ledger?: EvidenceLedger;
  readonly eventId?: string;
  readonly epoch?: number;
}

/**
 * Emit reversible bounded delta frame when baseline is live, uncompacted, and same-epoch;
 * otherwise fall back deterministically to fitFrame(currentText).
 */
export function packDelta(
  input: PackDeltaInput,
): FrameEncodeResult & { readonly usedDelta: boolean } {
  const canDelta =
    input.baselineText !== undefined &&
    input.epochMatches &&
    !input.baselineCompacted &&
    input.baselineText !== input.currentText;

  if (!canDelta || input.baselineText === undefined) {
    const res = fitFrame(
      input.currentText,
      input.budgetBytes,
      input.ledger,
      input.eventId ?? "pack-raw",
      input.epoch ?? 0,
    );
    return { ...res, usedDelta: false };
  }

  const baseLines = input.baselineText.split("\n");
  const curLines = input.currentText.split("\n");
  let prefix = 0;
  while (
    prefix < baseLines.length &&
    prefix < curLines.length &&
    baseLines[prefix] === curLines[prefix]
  ) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < baseLines.length - prefix &&
    suffix < curLines.length - prefix &&
    baseLines[baseLines.length - 1 - suffix] === curLines[curLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const changedSlice = curLines.slice(prefix, curLines.length - suffix);
  const deltaSummary =
    changedSlice.length === 0
      ? `[unchanged prefix=${prefix} suffix=${suffix}]`
      : [`[delta keep_head=${prefix} keep_tail=${suffix}]`, ...changedSlice].join("\n");

  if (utf8ByteLength(deltaSummary) < utf8ByteLength(input.currentText)) {
    const framed = fitFrame(
      deltaSummary,
      input.budgetBytes,
      input.ledger,
      input.eventId ?? "pack-delta",
      input.epoch ?? 0,
    );
    return { ...framed, usedDelta: true };
  }
  const fullFramed = fitFrame(
    input.currentText,
    input.budgetBytes,
    input.ledger,
    input.eventId ?? "pack-full",
    input.epoch ?? 0,
  );
  return { ...fullFramed, usedDelta: false };
}
