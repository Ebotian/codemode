import { bindObject, type ObjectBinding, type ScopeEpoch } from "../base/scope.ts";

export interface ImmutableSnapshot {
  readonly snapshotId: string;
  readonly epoch: number;
  readonly lines: readonly string[];
  readonly writeConflict: boolean;
  readonly liveStream: boolean;
  readonly binding: ObjectBinding;
}

export interface ComposeRequest {
  readonly snapshot: ImmutableSnapshot;
  readonly activeScope: ScopeEpoch;
  readonly nowUtc: string;
  readonly literalPattern: string;
  readonly sliceStartLine: number; // 1-based inclusive
  readonly sliceEndLine: number; // 1-based inclusive
}

export interface ComposeResult {
  readonly ok: boolean;
  readonly matchedLines: readonly string[];
  readonly exitCode: number;
  readonly reason: string;
}

/** Validate immutable read-only snapshot identity, epoch pin, and absence of write conflicts. */
export function validateRead(req: ComposeRequest): {
  readonly ok: boolean;
  readonly reason: string;
} {
  if (req.snapshot.liveStream) {
    return { ok: false, reason: "cannot compose over live unclosed stream" };
  }
  if (req.snapshot.writeConflict) {
    return { ok: false, reason: "write conflict invalidates snapshot composition" };
  }
  if (req.activeScope.epoch !== req.snapshot.epoch) {
    return {
      ok: false,
      reason: `snapshot epoch mismatch (${req.activeScope.epoch} != ${req.snapshot.epoch})`,
    };
  }
  if (req.sliceStartLine < 1 || req.sliceEndLine < req.sliceStartLine) {
    return { ok: false, reason: "invalid slice bounds" };
  }
  if (req.literalPattern.length === 0) {
    return { ok: false, reason: "empty literalPattern" };
  }
  const bound = bindObject([req.snapshot.binding], req.activeScope, req.nowUtc);
  if (!bound.ok) return { ok: false, reason: bound.reason };
  return { ok: true, reason: "snapshot verified immutable and epoch-pinned" };
}

/**
 * Fuse literal filter -> 1-based line slice in strict non-commutative order on an immutable snapshot.
 * Matches POSIX exit semantics (exitCode 0 on match >= 1, exitCode 1 on zero matches).
 */
export function fuseRead(req: ComposeRequest): ComposeResult {
  const valid = validateRead(req);
  if (!valid.ok) {
    return { ok: false, matchedLines: [], exitCode: 2, reason: valid.reason };
  }
  const filtered = req.snapshot.lines.filter((line) => line.includes(req.literalPattern));
  const sliced = filtered.slice(req.sliceStartLine - 1, req.sliceEndLine);
  return {
    ok: true,
    matchedLines: sliced,
    exitCode: filtered.length > 0 ? 0 : 1,
    reason: "composed literal filter -> slice deterministically",
  };
}
