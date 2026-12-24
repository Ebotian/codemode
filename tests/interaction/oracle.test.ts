import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { runInteractionDriftCheck } from "../../scripts/verify/interaction/drift-check.ts";
import {
  checkReceipt,
  oracleCheckDominance,
  oracleDecodeFrame,
  oracleVerifyUtf8Budget,
} from "../../scripts/verify/interaction/oracle.ts";
import { auditShellPipelineCorpus } from "../../scripts/verify/interaction/shell-ast-audit.ts";

describe("REQ-INT-03: independent L5 oracle, Shell AST audit & drift checker", () => {
  test("oracle independently validates partition, frame decode, UTF-8 budget & dominance", () => {
    const okReceipt = checkReceipt([
      {
        eventId: "1",
        canonicalId: "a",
        isAlias: false,
        rawBytes: 100,
        visibleUtf8Bytes: 60,
        anchorsBefore: ["A"],
        anchorsAfter: ["A", "B"],
        cancelled: true,
        postCancelSiblingCommits: 0,
      },
    ]);
    expect(okReceipt.ok).toBe(true);
    expect(oracleVerifyUtf8Budget("hello", 5).ok).toBe(true);
    expect(oracleVerifyUtf8Budget("hello", 4).ok).toBe(false);
    expect(oracleDecodeFrame("@F 2 4 v1\nhi\n@@f").raw).toBe("hi\n@f");
    expect(
      oracleCheckDominance({
        hardDeltas: [0],
        behaviorMeansAndN: [{ mean: -0.6, rangeWidth: 2, n: 100 }],
        protectedChecks: [{ mean: 0, rangeWidth: 1, n: 100, tau: 0.3 }],
        kTotal: 2,
        alpha: 0.05,
      }).ok,
    ).toBe(true);
  });

  test("Shell AST audit catches real pipelines and emits zero false positives on quotes/heredocs", () => {
    const res = auditShellPipelineCorpus();
    expect(res.ok).toBe(true);
    expect(res.positiveDetected).toBe(2);
    expect(res.quotedHeredocFalsePositives).toBe(0);
  });

  test("drift checker passes incrementally and rejects oracle/host leaks and cycles", () => {
    const realPartial = runInteractionDriftCheck(path.resolve(import.meta.dir, "../.."), {
      partial: true,
    });
    expect(realPartial.ok).toBe(true);
    expect(realPartial.oracleLeakEdges).toEqual([]);
    expect(realPartial.crossHostEdges).toEqual([]);
    expect(realPartial.crossIpcEdges).toEqual([]);

    const tmp = mkdtempSync(path.join(os.tmpdir(), "int-drift-neg-"));
    try {
      mkdirSync(path.join(tmp, "spec"), { recursive: true });
      mkdirSync(path.join(tmp, "src/interaction/base"), { recursive: true });
      mkdirSync(path.join(tmp, "src/interaction/host"), { recursive: true });
      mkdirSync(path.join(tmp, "scripts/verify/interaction"), { recursive: true });
      writeFileSync(
        path.join(tmp, "spec/30-topology.typ"),
        [
          '#layer(id: "L0", rank: 0, name: "base", dir: "src/interaction/base/", responsibility: "base")',
          '#layer(id: "L5", rank: 5, name: "verify", dir: "scripts/verify/interaction/", responsibility: "verify")',
          '#module(id: "scope", layer: "L0", path: "src/interaction/base/scope.ts", deps: (), fns: ((name: "sameEpoch", deps: ()),), responsibility: "scope")',
          '#module(id: "oracle", layer: "L5", path: "scripts/verify/interaction/oracle.ts", deps: (), fns: ((name: "readWitness", deps: ()),), responsibility: "oracle")',
        ].join("\n"),
      );
      writeFileSync(
        path.join(tmp, "src/interaction/base/scope.ts"),
        "export function sameEpoch(): boolean { return true; }\n",
      );
      writeFileSync(
        path.join(tmp, "scripts/verify/interaction/oracle.ts"),
        'import { sameEpoch } from "../../../src/interaction/base/scope.ts";\nexport function readWitness(): boolean { return sameEpoch(); }\n',
      );
      writeFileSync(
        path.join(tmp, "src/interaction/host/direct.ts"),
        'import { a } from "./async.ts";\nexport const x = a;\n',
      );
      writeFileSync(
        path.join(tmp, "src/interaction/host/async.ts"),
        'import { x } from "./direct.ts";\nexport const a = x;\n',
      );
      const rep = runInteractionDriftCheck(tmp, { topoRelPath: "spec/30-topology.typ" });
      expect(rep.ok).toBe(false);
      expect(rep.oracleLeakEdges.length).toBeGreaterThan(0);
      expect(rep.crossHostEdges.length).toBeGreaterThan(0);
      expect(rep.moduleCycles.length).toBeGreaterThan(0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
