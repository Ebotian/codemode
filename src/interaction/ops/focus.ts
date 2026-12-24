import { countOnce, EvidenceLedger } from "../base/ledger.ts";

export interface AnchorLine {
  readonly lineIndex: number;
  readonly text: string;
}

export interface ProtectiveBaseline {
  readonly baselineLines: readonly string[];
  readonly anchors: readonly AnchorLine[];
  readonly anchorTexts: ReadonlySet<string>;
  readonly foldedLines: readonly string[];
  readonly freedBytes: number;
}

const ANCHOR_PATTERN = /(FAIL|FAILED|AssertionError|Error:|Traceback|exit code\s*[1-9])/;

function byteLen(s: string): number {
  return Buffer.byteLength(s, "utf8");
}

/** Fold consecutive identical non-empty lines (>=3 runs) and measure exact bytes freed. */
export function foldConsecutiveDuplicates(lines: readonly string[]): {
  readonly folded: readonly string[];
  readonly freedBytes: number;
} {
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const cur = lines[i] ?? "";
    let j = i + 1;
    while (j < lines.length && lines[j] === cur) j++;
    const run = j - i;
    if (run >= 3 && cur.length > 0) {
      out.push(cur);
      out.push(`... (x${run - 1} more)`);
    } else {
      for (let k = i; k < j; k++) out.push(lines[k] ?? "");
    }
    i = j;
  }
  const origBytes = byteLen(lines.join("\n"));
  const foldedBytes = byteLen(out.join("\n"));
  return { folded: out, freedBytes: Math.max(0, origBytes - foldedBytes) };
}

/** Build immutable protective baseline set S (head + tail + essential error anchors) and ledger it once. */
export function protectedSet(
  lines: readonly string[],
  headCount = 6,
  tailCount = 6,
  ledger = new EvidenceLedger(),
  eventId = "focus-s",
  epoch = 0,
): ProtectiveBaseline {
  const anchors: AnchorLine[] = [];
  const anchorTexts = new Set<string>();
  const baselineIndices = new Set<number>();

  for (let i = 0; i < Math.min(headCount, lines.length); i++) baselineIndices.add(i);
  for (let i = Math.max(0, lines.length - tailCount); i < lines.length; i++) baselineIndices.add(i);

  for (let i = 0; i < lines.length; i++) {
    const txt = lines[i] ?? "";
    if (baselineIndices.has(i) || ANCHOR_PATTERN.test(txt)) {
      if (ANCHOR_PATTERN.test(txt) || baselineIndices.has(i)) {
        anchors.push({ lineIndex: i, text: txt });
        anchorTexts.add(txt);
      }
    }
  }

  const baselineLines = [...baselineIndices].sort((a, b) => a - b).map((i) => lines[i] ?? "");
  const foldedRes = foldConsecutiveDuplicates(lines);
  const rawBytes = byteLen(lines.join("\n"));
  const visBytes = byteLen(baselineLines.join("\n"));

  countOnce(ledger, {
    record: {
      eventId,
      canonicalId: "focus-protected-set",
      rawBytes,
      finalModelUtf8Bytes: visBytes,
      visibleAnchors: [...anchorTexts],
      epoch,
    },
    isAlias: false,
    modelBytesState: { kind: "known", value: visBytes },
  });

  return {
    baselineLines,
    anchors,
    anchorTexts,
    foldedLines: foldedRes.folded,
    freedBytes: foldedRes.freedBytes,
  };
}

export interface ExtraEvidenceResult {
  readonly ok: boolean;
  readonly selectedLines: readonly string[];
  readonly extraLinesAppended: readonly string[];
  readonly extraBytesUsed: number;
  readonly freedBytesAvailable: number;
  readonly preservesAllAnchors: boolean;
  readonly reason?: string;
}

/**
 * Append diagnostic candidates strictly within freedBytes while maintaining S subset.eq T.
 * Rejects any external candidate selector that drops a baseline anchor from S.
 */
export function extraEvidence(
  lines: readonly string[],
  budgetBytes: number,
  options: {
    readonly headCount?: number;
    readonly tailCount?: number;
    readonly candidateSelector?: (allLines: readonly string[]) => readonly string[];
    readonly ledger?: EvidenceLedger;
    readonly eventId?: string;
    readonly epoch?: number;
  } = {},
): ExtraEvidenceResult {
  const base = protectedSet(
    lines,
    options.headCount ?? 6,
    options.tailCount ?? 6,
    options.ledger,
    options.eventId ?? "focus-extra",
    options.epoch ?? 0,
  );

  // If a custom learned selector is supplied, reject immediately if it attempts to drop baseline lines
  if (options.candidateSelector !== undefined) {
    const picked = options.candidateSelector(lines);
    const pickedSet = new Set(picked);
    for (const reqLine of base.baselineLines) {
      if (!pickedSet.has(reqLine)) {
        return {
          ok: false,
          selectedLines: base.baselineLines,
          extraLinesAppended: [],
          extraBytesUsed: 0,
          freedBytesAvailable: base.freedBytes,
          preservesAllAnchors: false,
          reason: `lossy selector rejected: dropped baseline line "${reqLine.slice(0, 60)}"`,
        };
      }
    }
  }

  const headTailSet = new Set(base.baselineLines);
  const middleCandidates = lines.filter((l) => !headTailSet.has(l) && ANCHOR_PATTERN.test(l));

  // Freed budget comes from duplicate compression plus unused slack within budgetBytes
  const baselineBytes = byteLen(base.baselineLines.join("\n"));
  const slackBytes = Math.max(0, budgetBytes - baselineBytes);
  const maxExtraBudget = Math.min(slackBytes, Math.max(base.freedBytes, slackBytes));

  const appended: string[] = [];
  let extraBytesUsed = 0;
  for (const cand of middleCandidates) {
    const addBytes = byteLen(cand) + (appended.length > 0 || base.baselineLines.length > 0 ? 1 : 0);
    if (extraBytesUsed + addBytes > maxExtraBudget) break;
    appended.push(cand);
    extraBytesUsed += addBytes;
  }

  const selectedLines = [...base.baselineLines, ...appended];
  const selectedSet = new Set(selectedLines);
  const preservesAllAnchors = base.baselineLines.every((l) => selectedSet.has(l));

  return {
    ok: preservesAllAnchors && byteLen(selectedLines.join("\n")) <= budgetBytes,
    selectedLines,
    extraLinesAppended: appended,
    extraBytesUsed,
    freedBytesAvailable: base.freedBytes,
    preservesAllAnchors,
    ...(preservesAllAnchors ? {} : { reason: "anchor subset invariant S subset.eq T failed" }),
  };
}
