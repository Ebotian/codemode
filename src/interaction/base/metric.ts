import type { TriState } from "./types.ts";

/** Hard deterministic invariant (zero violations allowed: delta <= 0 and zero counterexamples). */
export interface HardInvariantCheck {
  readonly id: string;
  readonly deltaState: TriState<number>;
  readonly counterexamples: number;
}

/** Stochastic behavior endpoint paired diff (candidate - baseline; lower is better). */
export interface BehaviorEndpoint {
  readonly id: string;
  readonly clusterDiffs: TriState<readonly number[]>;
  readonly rangeWidth: number;
}

/** Stochastic protected endpoint with frozen non-inferiority margin tau >= 0. */
export interface ProtectedEndpoint {
  readonly id: string;
  readonly clusterDiffs: TriState<readonly number[]>;
  readonly rangeWidth: number;
  readonly tau: number;
  readonly structuralZeroProof: boolean;
}

/** Paired endpoints scoped to one certified domain g in G_+. */
export interface DomainEndpoints {
  readonly domainId: string;
  readonly hard: readonly HardInvariantCheck[];
  readonly behavior: readonly BehaviorEndpoint[];
  readonly protected: readonly ProtectedEndpoint[];
}

export interface DominanceVerdict {
  readonly ok: boolean;
  readonly improvingBehaviorIds: readonly string[];
  readonly reason: string;
}

/** Exact sample mean overline(d) (distinct from |d|). */
export function sampleMean(values: readonly number[]): number {
  let total = 0;
  for (const v of values) total += v;
  return total / values.length;
}

/** One-sided Bonferroni-Hoeffding radius r = w * sqrt(ln(K / alpha) / (2 * n)). */
export function hoeffdingRadius(
  rangeWidth: number,
  kTotal: number,
  alpha: number,
  nClusters: number,
): number {
  return rangeWidth * Math.sqrt(Math.log(kTotal / alpha) / (2 * nClusters));
}

/** Exact 80%-power cluster sample size formula ceil((w^2 * (sqrt(ln(K/a)) + sqrt(ln(1/b)))^2) / (2*d^2)). */
export function requiredPower80Clusters(
  rangeWidth: number,
  delta: number,
  alpha: number,
  beta: number,
  kTotal: number,
): number {
  if (
    !(rangeWidth > 0 && delta > 0 && alpha > 0 && alpha < 1 && beta > 0 && beta < 1 && kTotal >= 1)
  ) {
    throw new Error("invalid statistical power parameters");
  }
  const radCoeff = Math.sqrt(Math.log(kTotal / alpha)) + Math.sqrt(Math.log(1 / beta));
  return Math.ceil((rangeWidth * rangeWidth * radCoeff * radCoeff) / (2 * delta * delta));
}

/** Validate a bounded numeric vector endpoint (finite non-empty samples and valid width/bounds). */
export function validEndpoint(
  diffs: TriState<readonly number[]>,
  rangeWidth: number,
): {
  readonly ok: boolean;
  readonly mean: number;
  readonly n: number;
  readonly reason?: string;
} {
  if (diffs.kind !== "known") {
    return { ok: false, mean: Number.NaN, n: 0, reason: `endpoint state is ${diffs.kind}` };
  }
  if (!Number.isFinite(rangeWidth) || rangeWidth < 0) {
    return { ok: false, mean: Number.NaN, n: 0, reason: "invalid rangeWidth" };
  }
  const xs = diffs.value;
  if (xs.length === 0) {
    return { ok: false, mean: Number.NaN, n: 0, reason: "empty cluster sample vector" };
  }
  let minVal = xs[0] ?? 0;
  let maxVal = minVal;
  for (const x of xs) {
    if (!Number.isFinite(x)) {
      return { ok: false, mean: Number.NaN, n: xs.length, reason: "non-finite sample value" };
    }
    if (x < minVal) minVal = x;
    if (x > maxVal) maxVal = x;
  }
  if (maxVal - minVal > rangeWidth + 1e-12) {
    return {
      ok: false,
      mean: Number.NaN,
      n: xs.length,
      reason: "sample span exceeds frozen rangeWidth",
    };
  }
  return { ok: true, mean: sampleMean(xs), n: xs.length };
}

/** Upper bound on quantile tail difference (p95_cand_upper - p95_base_lower) over pre-registered CDF grid. */
export function p95UpperMinusLower(
  grid: readonly number[],
  candFailsAt: readonly number[],
  baseFailsAt: readonly number[],
  kTotal: number,
  alpha: number,
  nClusters: number,
): number {
  if (
    grid.length === 0 ||
    candFailsAt.length !== grid.length ||
    baseFailsAt.length !== grid.length ||
    nClusters < 1
  ) {
    return Number.POSITIVE_INFINITY;
  }
  const rad = hoeffdingRadius(1, kTotal, alpha, nClusters);
  let candUpperP95 = grid[grid.length - 1] ?? Number.POSITIVE_INFINITY;
  let baseLowerP95 = grid[grid.length - 1] ?? Number.POSITIVE_INFINITY;
  let foundCand = false;
  let foundBase = false;
  for (let i = 0; i < grid.length; i++) {
    const cdfCandLower = Math.max(0, 1 - Math.min(1, (candFailsAt[i] ?? 1) + rad));
    const cdfBaseUpper = Math.min(1, Math.max(0, 1 - Math.max(0, (baseFailsAt[i] ?? 0) - rad)));
    const gVal = grid[i] ?? 0;
    if (!foundCand && cdfCandLower >= 0.95) {
      candUpperP95 = gVal;
      foundCand = true;
    }
    if (!foundBase && cdfBaseUpper >= 0.95) {
      baseLowerP95 = gVal;
      foundBase = true;
    }
  }
  return candUpperP95 - baseLowerP95;
}

/**
 * Evaluate the 3-class dominance inequality over a certified domain batch:
 * 1) Hard invariants: forall j in J_hard, known delta <= 0 & counterexamples === 0
 * 2) Behavior goals: exists j in J_behavior, overline(d) + r < 0
 * 3) Protected endpoints: forall j in J_prot, overline(d) + r <= tau (or structuralZeroProof)
 */
export function dominates(
  domains: readonly DomainEndpoints[],
  kTotal: number,
  alpha = 0.05,
): DominanceVerdict {
  if (domains.length === 0 || !Number.isFinite(kTotal) || kTotal < 1 || alpha <= 0 || alpha >= 1) {
    return { ok: false, improvingBehaviorIds: [], reason: "empty domain set or invalid K/alpha" };
  }
  const improvingBehaviorIds: string[] = [];

  for (const dom of domains) {
    for (const h of dom.hard) {
      if (h.deltaState.kind !== "known") {
        return {
          ok: false,
          improvingBehaviorIds: [],
          reason: `${dom.domainId}/${h.id}: hard invariant is ${h.deltaState.kind}`,
        };
      }
      if (!Number.isFinite(h.deltaState.value) || h.deltaState.value > 0 || h.counterexamples > 0) {
        return {
          ok: false,
          improvingBehaviorIds: [],
          reason: `${dom.domainId}/${h.id}: hard invariant failed`,
        };
      }
    }

    if (dom.behavior.length === 0) {
      return {
        ok: false,
        improvingBehaviorIds: [],
        reason: `${dom.domainId}: J_behavior is empty (compression-only blocked)`,
      };
    }
    let hasBehaviorGain = false;
    for (const b of dom.behavior) {
      const st = validEndpoint(b.clusterDiffs, b.rangeWidth);
      if (!st.ok) {
        return {
          ok: false,
          improvingBehaviorIds: [],
          reason: `${dom.domainId}/${b.id}: ${st.reason ?? "invalid"}`,
        };
      }
      const rad = hoeffdingRadius(b.rangeWidth, kTotal, alpha, st.n);
      if (st.mean + rad < 0) {
        hasBehaviorGain = true;
        improvingBehaviorIds.push(`${dom.domainId}:${b.id}`);
      }
    }
    if (!hasBehaviorGain) {
      return {
        ok: false,
        improvingBehaviorIds: [],
        reason: `${dom.domainId}: no J_behavior endpoint achieved U < 0`,
      };
    }

    for (const p of dom.protected) {
      if (!Number.isFinite(p.tau) || p.tau < 0) {
        return {
          ok: false,
          improvingBehaviorIds: [],
          reason: `${dom.domainId}/${p.id}: invalid tau`,
        };
      }
      if (p.structuralZeroProof) continue;
      const st = validEndpoint(p.clusterDiffs, p.rangeWidth);
      if (!st.ok) {
        return {
          ok: false,
          improvingBehaviorIds: [],
          reason: `${dom.domainId}/${p.id}: ${st.reason ?? "invalid"}`,
        };
      }
      const rad = hoeffdingRadius(p.rangeWidth, kTotal, alpha, st.n);
      if (st.mean + rad > p.tau) {
        return {
          ok: false,
          improvingBehaviorIds: [],
          reason: `${dom.domainId}/${p.id}: overline(d)+r=${(st.mean + rad).toFixed(6)} exceeds tau=${p.tau}`,
        };
      }
    }
  }

  return {
    ok: true,
    improvingBehaviorIds,
    reason: "3-class dominance satisfied across all domains",
  };
}
