export type EndpointKind = "hard_invariant" | "behavior_target" | "protected_stochastic";

export interface EndpointObservation {
  readonly id: string;
  readonly kind: EndpointKind;
  readonly meanDiff: number;
  readonly rangeWidth: number;
  readonly nClusters: number;
  readonly nonInferiorityMargin: number;
  readonly structuralZeroProof: boolean;
}

export interface EndpointEvaluation {
  readonly id: string;
  readonly kind: EndpointKind;
  readonly upperBound: number;
  readonly threshold: number;
  readonly passed: boolean;
  readonly reason: string;
}

export interface DominanceReport {
  readonly admissible: boolean;
  readonly strictWinFound: boolean;
  readonly allProtectedPass: boolean;
  readonly evaluations: readonly EndpointEvaluation[];
}

export interface SampleSizeAnalysis {
  readonly halfwidthN: number;
  readonly power80N: number;
  readonly ratioPowerToHalfwidth: number;
  readonly radiusAtHalfwidthN: number;
  readonly radiusAtPower80N: number;
}

/** One-sided Bonferroni-Hoeffding radius (u - l) * sqrt(ln(K / alpha) / (2 * n)). */
export function hoeffdingRadius(
  rangeWidth: number,
  nClusters: number,
  kComparisons: number,
  alpha = 0.05,
): number {
  if (rangeWidth < 0 || nClusters < 1 || kComparisons < 1 || alpha <= 0 || alpha >= 1) {
    throw new Error("Invalid parameters for Hoeffding radius");
  }
  if (rangeWidth === 0) return 0;
  return rangeWidth * Math.sqrt(Math.log(kComparisons / alpha) / (2 * nClusters));
}

/** Compare proposal's half-width sample count against true 80%-power Hoeffding count. */
export function powerSampleSize(
  rangeWidth: number,
  delta: number,
  kComparisons: number,
  alpha = 0.05,
  beta = 0.2,
): SampleSizeAnalysis {
  if (delta <= 0 || beta <= 0 || beta >= 1) {
    throw new Error("delta and beta must be in (0, inf) and (0, 1)");
  }
  const aTerm = Math.sqrt(Math.log(kComparisons / alpha));
  const bTerm = Math.sqrt(Math.log(1 / beta));
  const halfwidthN = Math.ceil(
    (rangeWidth * rangeWidth * Math.log(kComparisons / alpha)) / (2 * delta * delta),
  );
  const power80N = Math.ceil(
    (rangeWidth * rangeWidth * (aTerm + bTerm) * (aTerm + bTerm)) / (2 * delta * delta),
  );
  return {
    halfwidthN,
    power80N,
    ratioPowerToHalfwidth: Number((power80N / halfwidthN).toFixed(4)),
    radiusAtHalfwidthN: Number(
      hoeffdingRadius(rangeWidth, halfwidthN, kComparisons, alpha).toFixed(6),
    ),
    radiusAtPower80N: Number(hoeffdingRadius(rangeWidth, power80N, kComparisons, alpha).toFixed(6)),
  };
}

/** Evaluate corrected three-class dominance gate (hard invariant / strict behavior / non-inferiority). */
export function evaluateDominance(
  endpoints: readonly EndpointObservation[],
  kComparisons: number,
  alpha = 0.05,
): DominanceReport {
  const evaluations: EndpointEvaluation[] = [];
  let strictWinFound = false;
  let allProtectedPass = true;

  for (const ep of endpoints) {
    const rad = ep.structuralZeroProof
      ? 0
      : hoeffdingRadius(ep.rangeWidth, ep.nClusters, kComparisons, alpha);
    const upperBound = ep.meanDiff + rad;
    const threshold = ep.kind === "protected_stochastic" ? ep.nonInferiorityMargin : 0;
    let passed = false;
    let reason = "ok";

    if (ep.kind === "hard_invariant") {
      passed = ep.meanDiff <= 0 && (ep.structuralZeroProof || upperBound <= 0);
      if (!passed) reason = `hard invariant upperBound ${upperBound} > 0`;
    } else if (ep.kind === "behavior_target") {
      passed = upperBound <= 0;
      if (upperBound < 0) {
        strictWinFound = true;
      } else {
        reason = `behavior target upperBound ${upperBound} >= 0`;
      }
    } else {
      passed = upperBound <= threshold;
      if (!passed) {
        reason = `protected stochastic upperBound ${upperBound} > tau ${threshold}`;
      }
    }

    if (!passed && ep.kind !== "behavior_target") {
      allProtectedPass = false;
    }
    evaluations.push({
      id: ep.id,
      kind: ep.kind,
      upperBound: Number(upperBound.toFixed(6)),
      threshold,
      passed,
      reason,
    });
  }

  return {
    admissible:
      strictWinFound &&
      allProtectedPass &&
      evaluations.every((e) => e.kind === "behavior_target" || e.passed),
    strictWinFound,
    allProtectedPass,
    evaluations,
  };
}
