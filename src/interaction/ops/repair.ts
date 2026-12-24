import { bindObject, type ObjectBinding, type ScopeEpoch } from "../base/scope.ts";

export interface RepairRequest {
  readonly action: "read" | "log" | "screen" | "write" | "edit" | "exec";
  readonly input: Readonly<Record<string, unknown>>;
  readonly vetoCodes: readonly string[];
  readonly binding: ObjectBinding;
  readonly activeScope: ScopeEpoch;
  readonly nowUtc: string;
  readonly priorRepairs?: number;
}

export interface RepairOutcome {
  readonly ok: boolean;
  readonly repaired: boolean;
  readonly normalizedInput: Readonly<Record<string, unknown>>;
  readonly equivalenceClass: string | null;
  readonly reason: string;
}

const READ_ONLY_ACTIONS: ReadonlySet<RepairRequest["action"]> = new Set(["read", "log", "screen"]);

/** Verify read-only equivalence witness and single-epoch object binding. */
export function witness(req: RepairRequest): {
  readonly ok: boolean;
  readonly equivClass: string | null;
  readonly reason: string;
} {
  if ((req.priorRepairs ?? 0) >= 1) {
    return { ok: false, equivClass: null, reason: "bounded repair max-once limit (1) exceeded" };
  }
  if (req.vetoCodes.length > 0) {
    return { ok: false, equivClass: null, reason: `vetoed by codes: ${req.vetoCodes.join(",")}` };
  }
  if (!READ_ONLY_ACTIONS.has(req.action)) {
    return {
      ok: false,
      equivClass: null,
      reason: `non-readonly action '${req.action}' cannot be auto-repaired`,
    };
  }
  const bound = bindObject([req.binding], req.activeScope, req.nowUtc);
  if (!bound.ok) {
    return { ok: false, equivClass: null, reason: bound.reason };
  }
  return {
    ok: true,
    equivClass: `ro-equiv:${req.action}`,
    reason: "unique readonly witness verified",
  };
}

/**
 * Perform at most one deterministic read-only parameter normalization (e.g. integer lines N -> "1-N",
 * filePath -> path alias when unconflicted). Fails closed back to original input on any ambiguity.
 */
export function repairOnce(req: RepairRequest): RepairOutcome {
  const w = witness(req);
  if (!w.ok) {
    return {
      ok: false,
      repaired: false,
      normalizedInput: req.input,
      equivalenceClass: null,
      reason: w.reason,
    };
  }

  const out: Record<string, unknown> = { ...req.input };
  let repaired = false;

  // 1) Alias normalization: filePath -> path (only when path is absent)
  if (out.filePath !== undefined && out.path !== undefined) {
    return {
      ok: false,
      repaired: false,
      normalizedInput: req.input,
      equivalenceClass: null,
      reason: "conflicting alias keys filePath and path",
    };
  }
  if (typeof out.filePath === "string" && out.path === undefined) {
    if (out.filePath.trim().length === 0) {
      return {
        ok: false,
        repaired: false,
        normalizedInput: req.input,
        equivalenceClass: null,
        reason: "empty filePath rejected",
      };
    }
    out.path = out.filePath;
    delete out.filePath;
    repaired = true;
  }

  // 2) Single-integer lines normalization: N -> "1-N"
  if (out.lines !== undefined) {
    if (typeof out.lines === "number") {
      if (!Number.isSafeInteger(out.lines) || out.lines < 1) {
        return {
          ok: false,
          repaired: false,
          normalizedInput: req.input,
          equivalenceClass: null,
          reason: `invalid integer lines=${String(out.lines)}`,
        };
      }
      out.lines = `1-${out.lines}`;
      repaired = true;
    } else if (typeof out.lines === "string") {
      const trimmed = out.lines.trim();
      if (/^\d+$/.test(trimmed)) {
        const n = Number(trimmed);
        if (n < 1) {
          return {
            ok: false,
            repaired: false,
            normalizedInput: req.input,
            equivalenceClass: null,
            reason: `invalid string lines=${trimmed}`,
          };
        }
        out.lines = `1-${n}`;
        repaired = true;
      } else {
        const m = /^(\d+)-(\d+)$/.exec(trimmed);
        if (m === null || Number(m[1]) < 1 || Number(m[2]) < Number(m[1])) {
          return {
            ok: false,
            repaired: false,
            normalizedInput: req.input,
            equivalenceClass: null,
            reason: `malformed lines range '${out.lines}'`,
          };
        }
      }
    } else {
      return {
        ok: false,
        repaired: false,
        normalizedInput: req.input,
        equivalenceClass: null,
        reason: "unsupported lines field type",
      };
    }
  }

  return {
    ok: true,
    repaired,
    normalizedInput: out,
    equivalenceClass: w.equivClass,
    reason: repaired ? "repaired once via readonly equivalence table" : "already canonical",
  };
}
