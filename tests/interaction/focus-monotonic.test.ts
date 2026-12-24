import { describe, expect, test } from "bun:test";
import { checkReceipt } from "../../scripts/verify/interaction/oracle.ts";
import {
  extraEvidence,
  foldConsecutiveDuplicates,
  protectedSet,
} from "../../src/interaction/ops/focus.ts";

describe("REQ-INT-05: monotonic protective focus (S subset.eq T)", () => {
  test("preserves head/tail baseline anchors S and recovers middle/namesake FAIL in 18 KiB log", () => {
    const padding = Array.from({ length: 220 }, (_, i) =>
      i % 2 === 0 ? "DEBUG poll step ok" : "DEBUG poll step ok",
    );
    const lines = [
      "=== RUN suite start ===",
      "pkgA/test_1.py PASSED",
      ...padding.slice(0, 110),
      "FAIL pkgA/test_middle.py:42 AssertionError: expected 4 got 5",
      ...padding.slice(110),
      "summary: 1 failed, 220 passed",
      "exit code 1",
    ];
    expect(Buffer.byteLength(lines.join("\n"), "utf8")).toBeGreaterThan(4000);

    const folded = foldConsecutiveDuplicates(lines);
    expect(folded.freedBytes).toBeGreaterThan(500);

    const base = protectedSet(lines, 3, 3);
    expect(base.baselineLines).toContain("=== RUN suite start ===");
    expect(base.baselineLines).toContain("exit code 1");

    const ext = extraEvidence(lines, 1024, { headCount: 3, tailCount: 3 });
    expect(ext.ok).toBe(true);
    expect(ext.preservesAllAnchors).toBe(true);
    expect(ext.selectedLines.some((l) => l.includes("pkgA/test_middle.py:42"))).toBe(true);

    const oracle = checkReceipt([
      {
        eventId: "focus-1",
        canonicalId: "log-1",
        isAlias: false,
        rawBytes: Buffer.byteLength(lines.join("\n"), "utf8"),
        visibleUtf8Bytes: Buffer.byteLength(ext.selectedLines.join("\n"), "utf8"),
        anchorsBefore: base.baselineLines,
        anchorsAfter: ext.selectedLines,
        cancelled: false,
        postCancelSiblingCommits: 0,
      },
    ]);
    expect(oracle.ok).toBe(true);
  });

  test("rejects lossy replacement selector that omits any baseline anchor from S", () => {
    const lines = ["head-anchor", "noise 1", "FAIL mid-err", "tail-anchor"];
    const rejected = extraEvidence(lines, 512, {
      headCount: 1,
      tailCount: 1,
      candidateSelector: () => ["FAIL mid-err"], // drops head-anchor & tail-anchor
    });
    expect(rejected.ok).toBe(false);
    expect(rejected.preservesAllAnchors).toBe(false);
    expect(rejected.reason).toContain("lossy selector rejected");
  });
});
