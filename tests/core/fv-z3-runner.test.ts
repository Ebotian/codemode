import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { resolveTmpBase } from "../../scripts/verify/pi/env.ts";
import {
  countSmtCheckSatQueries,
  parseZ3CheckSatOutputs,
  verifyZ3UnsatProof,
} from "../../scripts/verify/pi/fv-z3.ts";

const SCRATCH_ROOT = resolveTmpBase();
const CLI_PATH = path.resolve(import.meta.dir, "../../scripts/verify/pi/fv-z3.ts");

function withTempSmt(fn: (dir: string, writeSmt: (name: string, body: string) => string) => void) {
  const dir = mkdtempSync(path.join(SCRATCH_ROOT, "fv-z3-test-"));
  try {
    fn(dir, (name, body) => {
      const full = path.join(dir, name);
      writeFileSync(full, body, "utf8");
      return full;
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("REQ-FV-001: fail-closed Z3 SMT-LIB2 proof runner", () => {
  test("lexes top-level (check-sat) ignoring comments, strings, and quoted symbols", () => {
    const src = [
      "; (check-sat) inside comment",
      "(declare-const |check-sat| Bool)",
      '(assert (= "(check-sat)" "(check-sat)"))',
      "(push)",
      "(assert false)",
      "( check-sat )",
      "(pop)",
      "(check-sat\n)",
    ].join("\n");
    expect(countSmtCheckSatQueries(src)).toBe(2);
    expect(parseZ3CheckSatOutputs("unsat\nunsat\n")).toEqual(["unsat", "unsat"]);
    expect(parseZ3CheckSatOutputs("")).toEqual([]);
  });

  test("accepts valid single- and multi-query unsat proofs via API and CLI", () => {
    withTempSmt((_dir, writeSmt) => {
      const single = writeSmt(
        "ok1.smt2",
        "(set-logic QF_LIA)\n(declare-const x Int)\n(push)\n(assert (and (> x 0) (< x 0)))\n(check-sat)\n(pop)\n",
      );
      const res1 = verifyZ3UnsatProof(single, 1);
      expect(res1.ok).toBe(true);
      expect(res1.outputs).toEqual(["unsat"]);

      const multi = writeSmt(
        "ok2.smt2",
        [
          "(set-logic QF_LIA)",
          "(declare-const a Int)",
          "(push)",
          "(assert (not (= (+ a 0) a)))",
          "(check-sat)",
          "(pop)",
          "(push)",
          "(assert (and (>= a 5) (< a 5)))",
          "(check-sat)",
          "(pop)",
        ].join("\n"),
      );
      const cli = Bun.spawnSync(["bun", "run", CLI_PATH, multi, "--expect-unsat", "2"], {
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(cli.exitCode).toBe(0);
      expect(cli.stderr.toString("utf8")).toBe("");
      const parsed = JSON.parse(cli.stdout.toString("utf8")) as { ok: boolean; outputs: string[] };
      expect(parsed.ok).toBe(true);
      expect(parsed.outputs).toEqual(["unsat", "unsat"]);
    });
  });

  test("rejects all 7 branch-hitting failure modes with exact reason codes", () => {
    withTempSmt((_dir, writeSmt) => {
      // 1. sat
      const satFile = writeSmt("sat.smt2", "(assert true)\n(check-sat)\n");
      const satRes = verifyZ3UnsatProof(satFile, 1);
      expect(satRes.ok).toBe(false);
      expect(satRes.reason).toBe("SOLVER_SAT");

      // 2. unknown via :rlimit 1 on nonlinear integer constraint
      const unkFile = writeSmt(
        "unknown.smt2",
        [
          "(set-option :rlimit 1)",
          "(declare-const x Int)",
          "(declare-const y Int)",
          "(declare-const z Int)",
          "(assert (= (+ (* x x x) (* y y y)) (* z z z)))",
          "(assert (> x 100))",
          "(assert (> y 100))",
          "(assert (> z 100))",
          "(check-sat)",
        ].join("\n"),
      );
      const unkRes = verifyZ3UnsatProof(unkFile, 1);
      expect(unkRes.ok).toBe(false);
      expect(unkRes.outputs).toEqual(["unknown"]);
      expect(unkRes.reason).toBe("SOLVER_UNKNOWN");

      // 3. 0 queries
      const zeroFile = writeSmt("zero.smt2", "(declare-const x Int)\n; (check-sat)\n");
      const zeroRes = verifyZ3UnsatProof(zeroFile, 1);
      expect(zeroRes.ok).toBe(false);
      expect(zeroRes.reason).toBe("ZERO_QUERIES");

      // 4. query count mismatch
      const mismatchFile = writeSmt("one.smt2", "(assert false)\n(check-sat)\n");
      const mismatchRes = verifyZ3UnsatProof(mismatchFile, 2);
      expect(mismatchRes.ok).toBe(false);
      expect(mismatchRes.reason).toBe("QUERY_COUNT_MISMATCH");

      // 5. stderr / solver syntax error
      const errFile = writeSmt("bad.smt2", "(assert (not-a-real-op 1))\n(check-sat)\n");
      const errRes = verifyZ3UnsatProof(errFile, 1);
      expect(errRes.ok).toBe(false);
      expect(errRes.reason === "Z3_STDERR_ERROR" || errRes.reason === "Z3_NONZERO_EXIT").toBe(true);

      // 6. extra stdout line
      const extraFile = writeSmt("extra.smt2", '(echo "extra")\n(assert false)\n(check-sat)\n');
      const extraRes = verifyZ3UnsatProof(extraFile, 1);
      expect(extraRes.ok).toBe(false);
      expect(
        extraRes.reason === "UNEXPECTED_STDOUT" || extraRes.reason === "LINE_COUNT_MISMATCH",
      ).toBe(true);

      // 7. missing /usr/bin/z3
      const missingRes = verifyZ3UnsatProof(mismatchFile, 1, {
        z3Bin: "/nonexistent/z3-missing",
      });
      expect(missingRes.ok).toBe(false);
      expect(missingRes.reason).toBe("MISSING_Z3");
    });
  });
});
