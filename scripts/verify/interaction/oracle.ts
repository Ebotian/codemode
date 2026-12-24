import { readFileSync } from "node:fs";

export interface WitnessInput {
  readonly eventId: string;
  readonly canonicalId: string;
  readonly isAlias: boolean;
  readonly rawBytes: number;
  readonly visibleUtf8Bytes: number | null;
  readonly anchorsBefore: readonly string[];
  readonly anchorsAfter: readonly string[];
  readonly cancelled: boolean;
  readonly postCancelSiblingCommits: number;
}

export interface ReceiptVerdict {
  readonly ok: boolean;
  readonly rawCount: number;
  readonly canonicalCount: number;
  readonly aliasCount: number;
  readonly reasons: readonly string[];
}

/** Decode reversible @F <head> <tail> <ver> frame independently without importing src/interaction. */
export function oracleDecodeFrame(encoded: string): {
  readonly ok: boolean;
  readonly raw: string;
  readonly headBytes: number;
  readonly tailBytes: number;
  readonly reason?: string;
} {
  const nl = encoded.indexOf("\n");
  if (nl < 0)
    return { ok: false, raw: "", headBytes: 0, tailBytes: 0, reason: "missing @F header newline" };
  const hdr = encoded.slice(0, nl);
  const m = /^@F (\d+) (\d+) v1$/.exec(hdr);
  if (m === null)
    return { ok: false, raw: "", headBytes: 0, tailBytes: 0, reason: "malformed @F header" };
  const headBytes = Number(m[1]);
  const tailBytes = Number(m[2]);
  const body = encoded.slice(nl + 1);
  const unescaped = body
    .split("\n")
    .map((line) => (line.startsWith("@@") ? line.slice(1) : line))
    .join("\n");
  const totalPayloadBytes = Buffer.byteLength(unescaped, "utf8");
  if (headBytes + tailBytes !== totalPayloadBytes) {
    return {
      ok: false,
      raw: unescaped,
      headBytes,
      tailBytes,
      reason: `byte length mismatch: ${headBytes}+${tailBytes} != ${totalPayloadBytes}`,
    };
  }
  return { ok: true, raw: unescaped, headBytes, tailBytes };
}

/** Verify UTF-8 validity and strict byte budget bound from independent Node Buffer APIs. */
export function oracleVerifyUtf8Budget(
  text: string,
  maxBytes: number,
): { readonly ok: boolean; readonly bytes: number; readonly reason?: string } {
  const buf = Buffer.from(text, "utf8");
  try {
    const dec = new TextDecoder("utf-8", { fatal: true });
    dec.decode(buf);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, bytes: buf.length, reason: `invalid UTF-8: ${msg}` };
  }
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        return { ok: false, bytes: buf.length, reason: `lone high surrogate at offset ${i}` };
      }
      i++;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return { ok: false, bytes: buf.length, reason: `lone low surrogate at offset ${i}` };
    }
  }
  if (buf.length > maxBytes) {
    return { ok: false, bytes: buf.length, reason: `UTF-8 overflow: ${buf.length} > ${maxBytes}` };
  }
  return { ok: true, bytes: buf.length };
}

/** Independent dominance verifier recomputing overline(d) + Hoeffding radius. */
export function oracleCheckDominance(params: {
  readonly hardDeltas: readonly number[];
  readonly behaviorMeansAndN: readonly {
    readonly mean: number;
    readonly rangeWidth: number;
    readonly n: number;
  }[];
  readonly protectedChecks: readonly {
    readonly mean: number;
    readonly rangeWidth: number;
    readonly n: number;
    readonly tau: number;
  }[];
  readonly kTotal: number;
  readonly alpha: number;
}): { readonly ok: boolean; readonly reason: string } {
  if (params.behaviorMeansAndN.length === 0) return { ok: false, reason: "empty J_behavior" };
  for (const h of params.hardDeltas) {
    if (!Number.isFinite(h) || h > 0) return { ok: false, reason: `hard violation ${h}` };
  }
  const radOf = (w: number, n: number): number =>
    w * Math.sqrt(Math.log(params.kTotal / params.alpha) / (2 * n));
  const anyBehGain = params.behaviorMeansAndN.some(
    (b) => b.n > 0 && b.mean + radOf(b.rangeWidth, b.n) < 0,
  );
  if (!anyBehGain) return { ok: false, reason: "no behavior endpoint upper bound < 0" };
  for (const p of params.protectedChecks) {
    if (p.n <= 0 || p.mean + radOf(p.rangeWidth, p.n) > p.tau) {
      return { ok: false, reason: "protected endpoint exceeded tau" };
    }
  }
  return { ok: true, reason: "ok" };
}

/** Parse witness records either from an in-memory list or a JSON file path. */
export function readWitness(source: string | readonly WitnessInput[]): readonly WitnessInput[] {
  if (typeof source !== "string") return source;
  const parsed = JSON.parse(readFileSync(source, "utf8")) as unknown;
  if (!Array.isArray(parsed)) throw new Error("witness file must contain a JSON array");
  return parsed as WitnessInput[];
}

/** Independently check partition counts, anchor subset S subset.eq T, and cancel barrier zero-commit invariant. */
export function checkReceipt(source: string | readonly WitnessInput[]): ReceiptVerdict {
  const witnesses = readWitness(source);
  const reasons: string[] = [];
  const seen = new Set<string>();
  let canonicalCount = 0;
  let aliasCount = 0;

  for (const w of witnesses) {
    const key = `${w.canonicalId}#${w.eventId}`;
    if (seen.has(key)) {
      reasons.push(`duplicate witness event ${key}`);
      continue;
    }
    seen.add(key);
    if (w.isAlias) aliasCount++;
    else canonicalCount++;
    if (w.rawBytes < 0) reasons.push(`negative rawBytes on ${w.eventId}`);
    if (w.visibleUtf8Bytes !== null && w.visibleUtf8Bytes < 0)
      reasons.push(`negative visibleUtf8Bytes on ${w.eventId}`);
    const afterSet = new Set(w.anchorsAfter);
    for (const anc of w.anchorsBefore) {
      if (!afterSet.has(anc)) {
        reasons.push(`baseline anchor lost on ${w.eventId}: ${anc}`);
      }
    }
    if (w.cancelled && w.postCancelSiblingCommits > 0) {
      reasons.push(
        `post-cancel sibling commits (${w.postCancelSiblingCommits}) > 0 on ${w.eventId}`,
      );
    }
  }

  const rawCount = witnesses.length;
  if (rawCount !== canonicalCount + aliasCount) {
    reasons.push(`partition mismatch: ${rawCount} != ${canonicalCount} + ${aliasCount}`);
  }
  return { ok: reasons.length === 0, rawCount, canonicalCount, aliasCount, reasons };
}

function runSelfVerify(): number {
  const v = checkReceipt([
    {
      eventId: "e1",
      canonicalId: "c1",
      isAlias: false,
      rawBytes: 1200,
      visibleUtf8Bytes: 512,
      anchorsBefore: ["FAIL test_1"],
      anchorsAfter: ["FAIL test_1", "assert x==2"],
      cancelled: true,
      postCancelSiblingCommits: 0,
    },
    {
      eventId: "e2",
      canonicalId: "c1",
      isAlias: true,
      rawBytes: 1200,
      visibleUtf8Bytes: null,
      anchorsBefore: [],
      anchorsAfter: [],
      cancelled: false,
      postCancelSiblingCommits: 0,
    },
  ]);
  const utf8 = oracleVerifyUtf8Budget("ok\n@F spoofed\n", 120);
  const frame = oracleDecodeFrame("@F 2 4 v1\nab\n@@cd");
  const dom = oracleCheckDominance({
    hardDeltas: [0],
    behaviorMeansAndN: [{ mean: -0.5, rangeWidth: 2, n: 200 }],
    protectedChecks: [{ mean: 0, rangeWidth: 1, n: 200, tau: 0.25 }],
    kTotal: 4,
    alpha: 0.05,
  });
  const ok = v.ok && utf8.ok && frame.ok && frame.raw === "ab\n@cd" && dom.ok;
  process.stdout.write(`${JSON.stringify({ selfVerify: ok, receipt: v, utf8, frame, dom })}\n`);
  return ok ? 0 : 1;
}

if (import.meta.main) {
  if (process.argv.includes("--self-verify")) {
    process.exit(runSelfVerify());
  }
}
