import { describe, expect, test } from "bun:test";
import {
  DEFAULT_BAYES_CONFIG,
  type FieldScore,
  OnlineBayesFocus,
  parseNumericToken,
} from "../src/pty/tui-bayes.ts";

// Deterministic LCG PRNG for reproducible property tests
function makePrng(seed: number): () => number {
  let s = seed >>> 0;
  return (): number => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

describe("OnlineBayesFocus formal mathematical invariants", () => {
  test("Theorem 1: probability & surprisal domain invariant across 2000 stochastic updates", () => {
    const bayes = new OnlineBayesFocus();
    const rand = makePrng(0x5eed1234);

    for (let t = 0; t < 2000; t++) {
      const key = `f:${Math.floor(rand() * 20)}`;
      const changed = rand() < 0.45;
      const isActionDriven = rand() < 0.3;
      const hasNum = rand() < 0.7;
      const numericValue = hasNum ? Number((rand() * 500).toFixed(2)) : null;
      const sc = bayes.observeAndScore({
        key,
        changed,
        isActionDriven,
        numericValue,
        semanticPriority: rand() < 0.1,
      });

      expect(sc.pBg).toBeGreaterThan(0);
      expect(sc.pBg).toBeLessThan(1);
      expect(sc.pAct).toBeGreaterThan(0);
      expect(sc.pAct).toBeLessThan(1);
      expect(Number.isFinite(sc.rareBits)).toBe(true);
      expect(Number.isFinite(sc.causalBits)).toBe(true);
      expect(Number.isFinite(sc.residualBits)).toBe(true);
      expect(Number.isFinite(sc.totalBits)).toBe(true);
      expect(sc.rareBits).toBeGreaterThanOrEqual(0);
      expect(sc.causalBits).toBeGreaterThanOrEqual(0);
      expect(sc.residualBits).toBeGreaterThanOrEqual(0);
      expect(sc.totalBits).toBeGreaterThanOrEqual(0);

      if (sc.totalBits >= DEFAULT_BAYES_CONFIG.emitThresholdBits) {
        bayes.commitEmitted(key, numericValue);
      }
    }
  });

  test("Theorem 2: asymptotic suppression of high-frequency background jitter (zero regex)", () => {
    const bayes = new OnlineBayesFocus();
    let lastScore: FieldScore | null = null;
    for (let t = 0; t < 35; t++) {
      const val = 10 + (t % 2 === 0 ? 0.05 : -0.05);
      lastScore = bayes.observeAndScore({
        key: "clock:uptime",
        changed: true,
        isActionDriven: false,
        numericValue: val,
        semanticPriority: false,
      });
      if (t === 0) bayes.commitEmitted("clock:uptime", val);
    }

    expect(lastScore).not.toBeNull();
    if (lastScore !== null) {
      expect(lastScore.pBg).toBeGreaterThan(0.9);
      expect(lastScore.rareBits).toBeLessThan(0.16);
      expect(lastScore.totalBits).toBeLessThan(DEFAULT_BAYES_CONFIG.emitThresholdBits);
    }
  });

  test("Theorem 3: strict monotonicity of rare-event surprisal over stationary horizon", () => {
    const horizons = [1, 5, 15, 30];
    const mutationScores: number[] = [];

    for (const n of horizons) {
      const bayes = new OnlineBayesFocus();
      for (let t = 0; t < n; t++) {
        bayes.observeAndScore({
          key: "err:count",
          changed: false,
          isActionDriven: false,
          numericValue: 0,
          semanticPriority: false,
        });
      }
      const mut = bayes.observeAndScore({
        key: "err:count",
        changed: true,
        isActionDriven: false,
        numericValue: 1,
        semanticPriority: false,
      });
      mutationScores.push(mut.rareBits);
    }

    for (let i = 1; i < mutationScores.length; i++) {
      const prev = mutationScores[i - 1] ?? 0;
      const cur = mutationScores[i] ?? 0;
      expect(cur).toBeGreaterThan(prev);
    }
    const maxScore = mutationScores[mutationScores.length - 1] ?? 0;
    expect(maxScore).toBeGreaterThan(DEFAULT_BAYES_CONFIG.emitThresholdBits);
  });

  test("Theorem 4: causal action separation (action-coupled field > noisy field)", () => {
    const bayes = new OnlineBayesFocus();
    for (let cycle = 0; cycle < 15; cycle++) {
      // Idle frame: A stays quiet, B jitters
      bayes.observeAndScore({
        key: "A:detail",
        changed: false,
        isActionDriven: false,
        numericValue: null,
        semanticPriority: false,
      });
      bayes.observeAndScore({
        key: "B:ticker",
        changed: true,
        isActionDriven: false,
        numericValue: cycle,
        semanticPriority: false,
      });
      // Action frame: both A and B change
      bayes.observeAndScore({
        key: "A:detail",
        changed: true,
        isActionDriven: true,
        numericValue: null,
        semanticPriority: false,
      });
      bayes.observeAndScore({
        key: "B:ticker",
        changed: true,
        isActionDriven: true,
        numericValue: cycle + 0.1,
        semanticPriority: false,
      });
    }

    const scoreA = bayes.observeAndScore({
      key: "A:detail",
      changed: true,
      isActionDriven: true,
      numericValue: null,
      semanticPriority: false,
    });
    const scoreB = bayes.observeAndScore({
      key: "B:ticker",
      changed: true,
      isActionDriven: true,
      numericValue: 16,
      semanticPriority: false,
    });

    expect(scoreA.causalBits).toBeGreaterThan(scoreB.causalBits);
    expect(scoreA.totalBits).toBeGreaterThan(scoreB.totalBits);
  });

  test("Theorem 5: bounded-error losslessness under slow monotonic drift (error-feedback)", () => {
    const bayes = new OnlineBayesFocus();
    bayes.observeAndScore({
      key: "mem:rss",
      changed: false,
      isActionDriven: false,
      numericValue: 10,
      semanticPriority: false,
    });
    bayes.commitEmitted("mem:rss", 10);

    let emissions = 0;
    let maxUnobservedDrift = 0;
    for (let t = 1; t <= 50; t++) {
      const x = 10 + 0.25 * t;
      const sc = bayes.observeAndScore({
        key: "mem:rss",
        changed: true,
        isActionDriven: false,
        numericValue: x,
        semanticPriority: false,
      });
      const driftBeforeEmit = Math.abs(x - (sc.baseNumeric ?? x));
      if (driftBeforeEmit > maxUnobservedDrift) {
        maxUnobservedDrift = driftBeforeEmit;
      }
      if (sc.totalBits >= DEFAULT_BAYES_CONFIG.emitThresholdBits) {
        emissions++;
        bayes.commitEmitted("mem:rss", x);
      }
    }

    expect(emissions).toBeGreaterThanOrEqual(2);
    expect(maxUnobservedDrift).toBeLessThan(6.0);
  });

  test("Theorem 6: non-stationary regime adaptation recovers sensitivity after noise stops", () => {
    const bayes = new OnlineBayesFocus();
    for (let t = 0; t < 30; t++) {
      bayes.observeAndScore({
        key: "regime:field",
        changed: true,
        isActionDriven: false,
        numericValue: null,
        semanticPriority: false,
      });
    }
    const postNoisy = bayes.getPosterior("regime:field");
    expect(postNoisy).toBeDefined();
    if (postNoisy !== undefined) {
      expect(postNoisy.alphaBg / (postNoisy.alphaBg + postNoisy.betaBg)).toBeGreaterThan(0.9);
    }

    for (let t = 0; t < 35; t++) {
      bayes.observeAndScore({
        key: "regime:field",
        changed: false,
        isActionDriven: false,
        numericValue: null,
        semanticPriority: false,
      });
    }
    const postQuiet = bayes.getPosterior("regime:field");
    expect(postQuiet).toBeDefined();
    if (postQuiet !== undefined) {
      expect(postQuiet.alphaBg / (postQuiet.alphaBg + postQuiet.betaBg)).toBeLessThan(0.3);
    }

    const shock = bayes.observeAndScore({
      key: "regime:field",
      changed: true,
      isActionDriven: false,
      numericValue: null,
      semanticPriority: false,
    });
    expect(shock.rareBits).toBeGreaterThan(DEFAULT_BAYES_CONFIG.emitThresholdBits);
  });

  test("Theorem 7: real-time throughput headroom (> 4000 Hz on 200-field frames) & numeric parsing", () => {
    expect(parseNumericToken("94.8%")).toBeCloseTo(94.8, 4);
    expect(parseNumericToken("2.5G")).toBeCloseTo(2.5 * 1024 * 1024 * 1024, 0);
    expect(parseNumericToken("12:34:56")).toBeNull();

    const bayes = new OnlineBayesFocus();
    const start = performance.now();
    for (let f = 0; f < 1000; f++) {
      const scores: FieldScore[] = [];
      for (let c = 0; c < 200; c++) {
        scores.push(
          bayes.observeAndScore({
            key: `bench:${c}`,
            changed: c % 5 === 0,
            isActionDriven: false,
            numericValue: (f + c) % 100,
            semanticPriority: false,
          }),
        );
      }
      bayes.selectSparse(scores);
    }
    const elapsedMs = performance.now() - start;
    // 1000 frames of 200 fields must complete well under 250ms (< 0.25ms/frame)
    expect(elapsedMs).toBeLessThan(250);
  });
});
