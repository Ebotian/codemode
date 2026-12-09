export interface BayesConfig {
  readonly gamma: number;
  readonly alpha0: number;
  readonly beta0: number;
  readonly priorAnchor: number;
  readonly ewmaLambda: number;
  readonly emitThresholdBits: number;
  readonly topKFloorBits: number;
  readonly topK: number;
  readonly semanticBoostBits: number;
  readonly maxFields: number;
}

export const DEFAULT_BAYES_CONFIG: BayesConfig = {
  gamma: 0.92,
  alpha0: 1.0,
  beta0: 2.0,
  priorAnchor: 0.05,
  ewmaLambda: 0.25,
  emitThresholdBits: 1.6,
  topKFloorBits: 0.8,
  topK: 8,
  semanticBoostBits: 6.0,
  maxFields: 4096,
};

export interface FieldPosterior {
  alphaBg: number;
  betaBg: number;
  alphaAct: number;
  betaAct: number;
  sigma: number;
  lastNumeric: number | null;
  baseNumeric: number | null;
  seenCount: number;
}

export interface FieldObservation {
  readonly key: string;
  readonly changed: boolean;
  readonly isActionDriven: boolean;
  readonly numericValue: number | null;
  readonly semanticPriority: boolean;
}

export interface FieldScore {
  readonly key: string;
  readonly pBg: number;
  readonly pAct: number;
  readonly rareBits: number;
  readonly causalBits: number;
  readonly residualBits: number;
  readonly semanticBits: number;
  readonly totalBits: number;
  readonly baseNumeric: number | null;
  readonly changed: boolean;
  readonly semanticPriority: boolean;
}

const SUFFIX_MULT: Readonly<Record<string, number>> = {
  "%": 1,
  k: 1024,
  K: 1024,
  Ki: 1024,
  m: 1024 * 1024,
  M: 1024 * 1024,
  Mi: 1024 * 1024,
  g: 1024 * 1024 * 1024,
  G: 1024 * 1024 * 1024,
  Gi: 1024 * 1024 * 1024,
  t: 1024 * 1024 * 1024 * 1024,
  T: 1024 * 1024 * 1024 * 1024,
  Ti: 1024 * 1024 * 1024 * 1024,
  s: 1000,
  ms: 1,
  us: 0.001,
};

export function parseNumericToken(tok: string): number | null {
  const len = tok.length;
  if (len === 0) return null;
  let start = 0;
  while (start < len && (tok[start] === "[" || tok[start] === "(" || tok[start] === "+")) {
    start++;
  }
  let end = len;
  while (end > start && (tok[end - 1] === "]" || tok[end - 1] === ")" || tok[end - 1] === ",")) {
    end--;
  }
  if (start >= end) return null;

  let numEnd = start;
  if (tok[numEnd] === "-") numEnd++;
  let hasDigit = false;
  let hasDot = false;
  while (numEnd < end) {
    const c = tok.charCodeAt(numEnd);
    if (c >= 48 && c <= 57) {
      hasDigit = true;
      numEnd++;
      continue;
    }
    if (c === 46 && !hasDot) {
      hasDot = true;
      numEnd++;
      continue;
    }
    break;
  }
  if (!hasDigit) return null;

  const num = Number(tok.slice(start, numEnd));
  if (!Number.isFinite(num)) return null;
  if (numEnd === end) return num;

  const suffix = tok.slice(numEnd, end);
  const mult = SUFFIX_MULT[suffix];
  if (mult === undefined) return null;
  return num * mult;
}

export class OnlineBayesFocus {
  private readonly cfg: BayesConfig;
  private readonly fields = new Map<string, FieldPosterior>();

  constructor(cfg: Partial<BayesConfig> = {}) {
    this.cfg = { ...DEFAULT_BAYES_CONFIG, ...cfg };
  }

  private getOrCreate(key: string): FieldPosterior {
    const existing = this.fields.get(key);
    if (existing !== undefined) {
      return existing;
    }
    if (this.fields.size >= this.cfg.maxFields) {
      const oldest = this.fields.keys().next();
      if (!oldest.done) {
        this.fields.delete(oldest.value);
      }
    }
    const created: FieldPosterior = {
      alphaBg: this.cfg.alpha0,
      betaBg: this.cfg.beta0,
      alphaAct: this.cfg.alpha0,
      betaAct: this.cfg.beta0,
      sigma: 0,
      lastNumeric: null,
      baseNumeric: null,
      seenCount: 0,
    };
    this.fields.set(key, created);
    return created;
  }

  getPosterior(key: string): Readonly<FieldPosterior> | undefined {
    return this.fields.get(key);
  }

  observeAndScore(obs: FieldObservation): FieldScore {
    const st = this.getOrCreate(obs.key);

    // Step A: Prequential out-of-sample scoring using D_{1:t-1}
    const pBg = st.alphaBg / (st.alphaBg + st.betaBg);
    const pAct = st.alphaAct / (st.alphaAct + st.betaAct);
    const rareBits = obs.changed ? -Math.log2(pBg) : 0;
    const causalBits = obs.changed && obs.isActionDriven ? Math.max(0, Math.log2(pAct / pBg)) : 0;

    let residualBits = 0;
    if (obs.changed && obs.numericValue !== null && st.baseNumeric !== null) {
      const res = Math.abs(obs.numericValue - st.baseNumeric);
      const scale = Math.max(st.sigma, 0.05 * Math.abs(st.baseNumeric), 0.5);
      residualBits = Math.log2(1 + res / scale);
    }

    const semanticBits = obs.changed && obs.semanticPriority ? this.cfg.semanticBoostBits : 0;
    const totalBits = rareBits + causalBits + residualBits + semanticBits;
    const prevBase = st.baseNumeric;

    // Step B: Conjugate Beta-Bernoulli + EWMA scale update
    const aFloor = (1 - this.cfg.gamma) * this.cfg.priorAnchor * this.cfg.alpha0;
    const bFloor = (1 - this.cfg.gamma) * this.cfg.priorAnchor * this.cfg.beta0;
    if (obs.isActionDriven) {
      st.alphaAct = this.cfg.gamma * st.alphaAct + (obs.changed ? 1 : 0) + aFloor;
      st.betaAct = this.cfg.gamma * st.betaAct + (obs.changed ? 0 : 1) + bFloor;
    } else {
      st.alphaBg = this.cfg.gamma * st.alphaBg + (obs.changed ? 1 : 0) + aFloor;
      st.betaBg = this.cfg.gamma * st.betaBg + (obs.changed ? 0 : 1) + bFloor;
    }

    if (obs.numericValue !== null) {
      if (st.lastNumeric !== null) {
        const stepDelta = Math.abs(obs.numericValue - st.lastNumeric);
        st.sigma =
          st.sigma === 0
            ? stepDelta
            : (1 - this.cfg.ewmaLambda) * st.sigma + this.cfg.ewmaLambda * stepDelta;
      }
      if (st.baseNumeric === null) {
        st.baseNumeric = obs.numericValue;
      }
      st.lastNumeric = obs.numericValue;
    }
    st.seenCount++;

    return {
      key: obs.key,
      pBg,
      pAct,
      rareBits,
      causalBits,
      residualBits,
      semanticBits,
      totalBits,
      baseNumeric: prevBase,
      changed: obs.changed,
      semanticPriority: obs.semanticPriority,
    };
  }

  commitEmitted(key: string, numericValue: number | null): void {
    const st = this.fields.get(key);
    if (st === undefined) return;
    if (numericValue !== null) {
      st.baseNumeric = numericValue;
    }
  }

  selectSparse(scores: readonly FieldScore[]): {
    readonly emitted: ReadonlySet<string>;
    readonly suppressedCount: number;
  } {
    const emitted = new Set<string>();
    const topKCandidates: FieldScore[] = [];
    let nonSemCount = 0;

    for (const sc of scores) {
      if (!sc.changed) continue;
      if (sc.semanticPriority || sc.totalBits >= this.cfg.emitThresholdBits) {
        emitted.add(sc.key);
        if (!sc.semanticPriority) nonSemCount++;
      } else if (sc.totalBits >= this.cfg.topKFloorBits) {
        topKCandidates.push(sc);
      }
    }

    if (nonSemCount < this.cfg.topK && topKCandidates.length > 0) {
      topKCandidates.sort((a, b) => b.totalBits - a.totalBits);
      for (const cand of topKCandidates) {
        if (nonSemCount >= this.cfg.topK) break;
        emitted.add(cand.key);
        nonSemCount++;
      }
    }

    let suppressedCount = 0;
    for (const sc of scores) {
      if (sc.changed && !emitted.has(sc.key)) {
        suppressedCount++;
      }
    }
    return { emitted, suppressedCount };
  }
}
