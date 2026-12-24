import { describe, expect, test } from "bun:test";
import {
  countOnce,
  EvidenceLedger,
  reconcilePartitionCounts,
} from "../../src/interaction/base/ledger.ts";
import {
  dominates,
  hoeffdingRadius,
  p95UpperMinusLower,
  requiredPower80Clusters,
  validEndpoint,
} from "../../src/interaction/base/metric.ts";
import {
  bindObject,
  type ObjectBinding,
  type ScopeEpoch,
  sameEpoch,
} from "../../src/interaction/base/scope.ts";

describe("REQ-INT-01/02/13: L0 scope, ledger & 3-class dominance kernel", () => {
  const baseScope: ScopeEpoch = {
    scopeId: "sc-1",
    actor: "worker-a",
    cwd: "/repo",
    epoch: 3,
    permissions: new Set(["read", "exec"]),
    expiresAtUtc: "20261231T000000Z",
  };

  test("enforces ScopeEpoch matching, expiry, permissions, and unique binding", () => {
    expect(
      sameEpoch(
        baseScope,
        { scopeId: "sc-1", actor: "worker-a", cwd: "/repo", epoch: 3 },
        ["read"],
        "20261224T120000Z",
      ),
    ).toBe(true);
    expect(
      sameEpoch(baseScope, { scopeId: "sc-1", actor: "worker-b", cwd: "/repo", epoch: 3 }),
    ).toBe(false);
    expect(
      sameEpoch(baseScope, { scopeId: "sc-1", actor: "worker-a", cwd: "/repo", epoch: 2 }),
    ).toBe(false);
    expect(
      sameEpoch(baseScope, { scopeId: "sc-1", actor: "worker-a", cwd: "/repo", epoch: 3 }, [
        "write",
      ]),
    ).toBe(false);
    expect(
      sameEpoch(
        baseScope,
        { scopeId: "sc-1", actor: "worker-a", cwd: "/repo", epoch: 3 },
        ["read"],
        "20261231T000000Z",
      ),
    ).toBe(false);

    const cand1: ObjectBinding = {
      refId: "r1",
      canonicalTarget: "src/a.ts",
      scopeId: "sc-1",
      actor: "worker-a",
      cwd: "/repo",
      epoch: 3,
      requiredPermissions: ["read"],
      compacted: false,
    };
    const compacted: ObjectBinding = { ...cand1, refId: "r2", compacted: true };
    const unique = bindObject([cand1, compacted], baseScope, "20261224T120000Z");
    expect(unique.ok).toBe(true);

    const dup = bindObject([cand1, { ...cand1, refId: "r3" }], baseScope);
    expect(dup.ok).toBe(false);
  });

  test("deduplicates events in EvidenceLedger and preserves unknown TriState", () => {
    const ledger = new EvidenceLedger();
    const rec = {
      eventId: "ev-1",
      canonicalId: "can-1",
      rawBytes: 2048,
      finalModelUtf8Bytes: 512,
      visibleAnchors: ["FAIL test_a"],
      epoch: 3,
    };
    expect(
      countOnce(ledger, {
        record: rec,
        isAlias: false,
        modelBytesState: { kind: "known", value: 512 },
      }).inserted,
    ).toBe(true);
    expect(
      countOnce(ledger, {
        record: rec,
        isAlias: false,
        modelBytesState: { kind: "known", value: 512 },
      }).inserted,
    ).toBe(false);
    expect(
      countOnce(ledger, {
        record: { ...rec, eventId: "ev-2" },
        isAlias: true,
        modelBytesState: { kind: "unknown" },
      }).inserted,
    ).toBe(true);

    const res = reconcilePartitionCounts(ledger);
    expect(res.ok).toBe(true);
    expect(res.counts.rawCount).toBe(2);
    expect(res.counts.canonicalCount).toBe(1);
    expect(res.counts.aliasCount).toBe(1);
    expect(res.counts.totalModelUtf8Bytes).toBe(512);
    expect(res.counts.unknownModelBytesCount).toBe(1);
  });

  test("computes exact n_power80 = 12365 and enforces 3-class dominance", () => {
    expect(requiredPower80Clusters(2, 0.05, 0.05, 0.2, 60)).toBe(12365);
    expect(hoeffdingRadius(2, 60, 0.05, 5673)).toBeLessThan(0.05);

    const diffs = Array.from({ length: 120 }, () => -0.6);
    const tiedZeros = Array.from({ length: 60 }, () => 0);

    // Reject missing J_behavior
    expect(
      dominates(
        [
          {
            domainId: "dom-1",
            hard: [{ id: "h1", deltaState: { kind: "known", value: 0 }, counterexamples: 0 }],
            behavior: [],
            protected: [
              {
                id: "p1",
                clusterDiffs: { kind: "known", value: tiedZeros },
                rangeWidth: 1,
                tau: 0.2,
                structuralZeroProof: false,
              },
            ],
          },
        ],
        4,
      ).ok,
    ).toBe(false);

    // Reject tied-0 without tau >= rad
    expect(
      dominates(
        [
          {
            domainId: "dom-1",
            hard: [{ id: "h1", deltaState: { kind: "known", value: 0 }, counterexamples: 0 }],
            behavior: [{ id: "b1", clusterDiffs: { kind: "known", value: diffs }, rangeWidth: 2 }],
            protected: [
              {
                id: "p1",
                clusterDiffs: { kind: "known", value: tiedZeros },
                rangeWidth: 1,
                tau: 0,
                structuralZeroProof: false,
              },
            ],
          },
        ],
        4,
      ).ok,
    ).toBe(false);

    // Admit with frozen non-inferiority margin tau >= rad
    const pass = dominates(
      [
        {
          domainId: "dom-1",
          hard: [{ id: "h1", deltaState: { kind: "known", value: 0 }, counterexamples: 0 }],
          behavior: [{ id: "b1", clusterDiffs: { kind: "known", value: diffs }, rangeWidth: 2 }],
          protected: [
            {
              id: "p1",
              clusterDiffs: { kind: "known", value: tiedZeros },
              rangeWidth: 1,
              tau: 0.25,
              structuralZeroProof: false,
            },
          ],
        },
      ],
      4,
    );
    expect(pass.ok).toBe(true);
    expect(validEndpoint({ kind: "unknown" }, 1).ok).toBe(false);
    expect(
      p95UpperMinusLower([100, 200, 400], [0.01, 0.005, 0.0], [0.2, 0.12, 0.01], 6, 0.05, 1500),
    ).toBeLessThanOrEqual(0);
  });
});
