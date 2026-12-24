import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { runInteractionDriftCheck } from "../../scripts/verify/interaction/drift-check.ts";

const ROOT = path.resolve(import.meta.dir, "../..");

describe("REQ-INT-14/16: L5 full 17-module Dual-DAG drift and release CLI gate", () => {
  test("passes strict 17-module drift check with zero errors and zero cycles", () => {
    const report = runInteractionDriftCheck(ROOT, { partial: false });
    expect(report.errors).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.checkedModules).toBe(17);
    expect(report.declaredModules).toBe(17);
    expect(report.maxLoc).toBeLessThanOrEqual(500);
    expect(report.moduleCycles).toEqual([]);
    expect(report.fnCycles).toEqual([]);
    expect(report.oracleLeakEdges).toEqual([]);
    expect(report.crossHostEdges).toEqual([]);
    expect(report.crossIpcEdges).toEqual([]);
  });

  test("executes verify CLI for fv dominance/fallback and live coverage/fallback cleanly", () => {
    const outDir = mkdtempSync(path.join(os.tmpdir(), "cm-verify-gate-"));
    try {
      for (const argv of [
        ["bun", "scripts/verify/interaction/verify.ts", "fv", "coverage"],
        ["bun", "scripts/verify/interaction/verify.ts", "fv", "dominance"],
        ["bun", "scripts/verify/interaction/verify.ts", "fv", "fallback"],
        ["bun", "scripts/verify/interaction/verify.ts", "live", "fallback"],
      ]) {
        const r = Bun.spawnSync(argv, {
          cwd: ROOT,
          env: { ...process.env, CM_VERIFY_ARTIFACT_DIR: outDir },
          stdout: "pipe",
          stderr: "pipe",
        });
        expect(r.exitCode, `${argv.join(" ")}: ${r.stderr.toString()}`).toBe(0);
      }
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});
