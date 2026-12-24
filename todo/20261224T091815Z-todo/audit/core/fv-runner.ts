import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  countSmtCheckSatQueries,
  verifyZ3UnsatProof,
} from "../../../../scripts/verify/pi/fv-z3.ts";
import { sha256Hex } from "../base/types.ts";

const LEAN_BIN = "/home/ebt/.elan/toolchains/leanprover--lean4---v4.36.0/bin/lean";
const AUDIT_ROOT = path.resolve(import.meta.dir, "../..");

export interface Z3RunSummary {
  readonly file: string;
  readonly sha256: string;
  readonly expectedUnsat: number;
  readonly lexedQueries: number;
  readonly ok: boolean;
  readonly negativeControlsRejected: readonly {
    readonly name: string;
    readonly rejected: boolean;
    readonly reason: string;
  }[];
}

export interface LeanRunSummary {
  readonly file: string;
  readonly sha256: string;
  readonly ok: boolean;
  readonly exitCode: number;
  readonly hasSorryOrAxiom: boolean;
  readonly stderr: string;
}

export interface FvSuiteResult {
  readonly suite: string;
  readonly ok: boolean;
  readonly z3: readonly Z3RunSummary[];
  readonly lean: LeanRunSummary | null;
}

/** Execute fail-closed Z3 proof verification plus negative-control mutations in scratch/. */
export function runZ3Proof(relPath: string, expectedUnsat: number): Z3RunSummary {
  const fullPath = path.join(AUDIT_ROOT, relPath);
  const src = readFileSync(fullPath, "utf8");
  const digest = sha256Hex(src);
  const lexed = countSmtCheckSatQueries(src);
  if (lexed !== expectedUnsat) {
    throw new Error(
      `Z3 query count mismatch on ${relPath}: expected ${expectedUnsat}, got ${lexed}`,
    );
  }
  const res = verifyZ3UnsatProof(fullPath, expectedUnsat);
  if (!res.ok) {
    throw new Error(`Z3 proof failed on ${relPath}: ${res.reason} (${res.detail ?? ""})`);
  }

  const scratchDir = path.join(AUDIT_ROOT, "scratch", "fv-neg");
  mkdirSync(scratchDir, { recursive: true });
  const satFile = path.join(scratchDir, `${path.basename(relPath)}.sat.smt2`);
  const zeroFile = path.join(scratchDir, `${path.basename(relPath)}.zero.smt2`);
  writeFileSync(
    satFile,
    "(set-logic QF_LIA)\n(declare-const x Int)\n(assert (= x 1))\n(check-sat)\n",
  );
  writeFileSync(zeroFile, "(set-logic QF_LIA)\n(declare-const x Int)\n");

  const negSat = verifyZ3UnsatProof(satFile, 1);
  const negZero = verifyZ3UnsatProof(zeroFile, 1);
  rmSync(satFile, { force: true });
  rmSync(zeroFile, { force: true });

  const controls = [
    { name: "sat_injection", rejected: !negSat.ok, reason: negSat.reason ?? "none" },
    { name: "zero_query_injection", rejected: !negZero.ok, reason: negZero.reason ?? "none" },
  ];
  if (controls.some((c) => !c.rejected)) {
    throw new Error(`Negative control failed to reject in ${relPath}`);
  }

  return {
    file: relPath,
    sha256: digest,
    expectedUnsat,
    lexedQueries: res.lexedQueries,
    ok: true,
    negativeControlsRejected: controls,
  };
}

/** Compile Lean 4.36.0 proof file directly without elan toolchain download; reject sorry/axiom. */
export function runLeanProof(relPath: string): LeanRunSummary {
  const fullPath = path.join(AUDIT_ROOT, relPath);
  if (!existsSync(LEAN_BIN)) {
    throw new Error(`Lean 4.36.0 binary missing at ${LEAN_BIN}`);
  }
  const src = readFileSync(fullPath, "utf8");
  const digest = sha256Hex(src);
  const srcNoComments = src.replace(/\/-[\s\S]*?-\//g, "").replace(/--[^\n]*/g, "");
  const hasForbidden = /\b(sorry|axiom|admit)\b/.test(srcNoComments);
  const proc = Bun.spawnSync([LEAN_BIN, fullPath], {
    cwd: AUDIT_ROOT,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const stderr = proc.stderr.toString("utf8").trim();
  const stdout = proc.stdout.toString("utf8").trim();
  const ok = proc.exitCode === 0 && !hasForbidden && stderr.length === 0 && stdout.length === 0;
  if (!ok) {
    throw new Error(
      `Lean verification failed on ${relPath}: exit=${proc.exitCode} out=${stdout} err=${stderr}`,
    );
  }
  return {
    file: relPath,
    sha256: digest,
    ok,
    exitCode: proc.exitCode,
    hasSorryOrAxiom: hasForbidden,
    stderr,
  };
}

/** Run the requested FV suite (fv-stats | fv-ops | fv-chain) and return structured evidence. */
export function runFvSuite(suite: "fv-stats" | "fv-ops" | "fv-chain"): FvSuiteResult {
  if (suite === "fv-stats") {
    const z3 = [runZ3Proof("fv/z3_dominance_audit.smt2", 7)];
    const lean = runLeanProof("fv/StatisticalBounds.lean");
    return { suite, ok: z3.every((r) => r.ok) && lean.ok, z3, lean };
  }
  if (suite === "fv-ops") {
    const z3 = [runZ3Proof("fv/z3_operators_a0_a6.smt2", 7)];
    return { suite, ok: z3.every((r) => r.ok), z3, lean: null };
  }
  const z3 = [runZ3Proof("fv/z3_commit_chain.smt2", 2)];
  return { suite, ok: z3.every((r) => r.ok), z3, lean: null };
}
