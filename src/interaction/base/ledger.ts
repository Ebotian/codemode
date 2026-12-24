import type { TriState } from "./types.ts";

/** Visible UTF-8 byte & anchor accounting record for a single host projection. */
export interface ProjectionRecord {
  readonly eventId: string;
  readonly canonicalId: string;
  readonly rawBytes: number;
  readonly finalModelUtf8Bytes: number;
  readonly visibleAnchors: readonly string[];
  readonly epoch: number;
}

export interface LedgerEntry {
  readonly record: ProjectionRecord;
  readonly isAlias: boolean;
  readonly modelBytesState: TriState<number>;
}

/** Stable composite identity key separating same-text events across turns/actors. */
export function eventKey(canonicalId: string, eventId: string, epoch: number): string {
  return `${canonicalId}#${eventId}@${epoch}`;
}

export interface PartitionCounts {
  readonly rawCount: number;
  readonly canonicalCount: number;
  readonly aliasCount: number;
  readonly totalRawBytes: number;
  readonly totalModelUtf8Bytes: number;
  readonly unknownModelBytesCount: number;
}

/**
 * Deduplicated causal ledger preserving exact N_raw = N_canonical + N_alias accounting
 * and explicit TriState handling when final model visibility cannot be observed.
 */
export class EvidenceLedger {
  private readonly entries = new Map<string, LedgerEntry>();

  record(entry: LedgerEntry): boolean {
    const key = eventKey(entry.record.canonicalId, entry.record.eventId, entry.record.epoch);
    if (this.entries.has(key)) return false;
    this.entries.set(key, entry);
    return true;
  }

  size(): number {
    return this.entries.size;
  }

  allEntries(): readonly LedgerEntry[] {
    return [...this.entries.values()];
  }
}

/** Record an event at most once and return whether it was newly admitted. */
export function countOnce(
  ledger: EvidenceLedger,
  entry: LedgerEntry,
): { readonly inserted: boolean; readonly key: string } {
  const key = eventKey(entry.record.canonicalId, entry.record.eventId, entry.record.epoch);
  const inserted = ledger.record(entry);
  return { inserted, key };
}

/** Reconcile canonical + alias partition invariant with zero silent coercion of unknowns. */
export function reconcilePartitionCounts(ledger: EvidenceLedger): {
  readonly ok: boolean;
  readonly counts: PartitionCounts;
  readonly reason?: string;
} {
  let canonicalCount = 0;
  let aliasCount = 0;
  let totalRawBytes = 0;
  let totalModelUtf8Bytes = 0;
  let unknownModelBytesCount = 0;

  for (const entry of ledger.allEntries()) {
    if (entry.record.rawBytes < 0 || entry.record.finalModelUtf8Bytes < 0) {
      return {
        ok: false,
        counts: {
          rawCount: ledger.size(),
          canonicalCount,
          aliasCount,
          totalRawBytes,
          totalModelUtf8Bytes,
          unknownModelBytesCount,
        },
        reason: `negative byte count on ${entry.record.eventId}`,
      };
    }
    if (entry.isAlias) aliasCount++;
    else canonicalCount++;
    totalRawBytes += entry.record.rawBytes;
    if (entry.modelBytesState.kind === "known") {
      totalModelUtf8Bytes += entry.modelBytesState.value;
    } else {
      unknownModelBytesCount++;
    }
  }

  const rawCount = ledger.size();
  const partitionOk = rawCount === canonicalCount + aliasCount;
  return {
    ok: partitionOk,
    counts: {
      rawCount,
      canonicalCount,
      aliasCount,
      totalRawBytes,
      totalModelUtf8Bytes,
      unknownModelBytesCount,
    },
    ...(partitionOk ? {} : { reason: "N_raw != N_canonical + N_alias" }),
  };
}
