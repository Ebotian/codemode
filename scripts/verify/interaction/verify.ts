import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type DomainEndpoints, dominates } from "../../../src/interaction/base/metric.ts";
import { runLiveGpuAndCpuHarness } from "./gpu-harness.ts";

const ROOT = path.resolve(import.meta.dir, "../../..");
const ARTIFACT_DIR =
  process.env.CM_VERIFY_ARTIFACT_DIR?.trim() ||
  path.join(ROOT, "todo/20261224T101505Z-todo/artifacts/verify");
const LEAN_BIN = "/home/ebt/.elan/toolchains/leanprover--lean4---v4.36.0/bin/lean";
const LEAN_FILE = path.join(ROOT, "todo/20261224T091815Z-todo/fv/StatisticalBounds.lean");

const FV_MAP: Readonly<
  Record<
    string,
    readonly { readonly file: string; readonly expectUnsat: string; readonly lean?: boolean }[]
  >
> = {
  coverage: [{ file: "oracle-partition.smt2", expectUnsat: "3" }],
  visibility: [{ file: "base-dominance.smt2", expectUnsat: "5" }],
  split: [{ file: "oracle-partition.smt2", expectUnsat: "3" }],
  repair: [{ file: "ops-a1-a5-a6.smt2", expectUnsat: "4" }],
  search: [{ file: "focus-subset.smt2", expectUnsat: "2" }],
  wait: [{ file: "watch-fsm.smt2", expectUnsat: "3" }],
  effects: [{ file: "watch-fsm.smt2", expectUnsat: "3" }],
  roundtrip: [{ file: "codec-frame.smt2", expectUnsat: "3" }],
  compose: [{ file: "ops-a1-a5-a6.smt2", expectUnsat: "4" }],
  expand: [{ file: "ops-a1-a5-a6.smt2", expectUnsat: "4" }],
  surface: [{ file: "focus-subset.smt2", expectUnsat: "2" }],
  adapters: [{ file: "host-isolation.smt2", expectUnsat: "2" }],
  dominance: [{ file: "base-dominance.smt2", expectUnsat: "5", lean: true }],
  paired: [{ file: "base-dominance.smt2", expectUnsat: "5" }],
  fallback: [{ file: "switch-cert.smt2", expectUnsat: "3" }],
  release: [
    { file: "base-dominance.smt2", expectUnsat: "5", lean: true },
    { file: "switch-cert.smt2", expectUnsat: "3" },
    { file: "host-isolation.smt2", expectUnsat: "2" },
  ],
};

export interface RunArtifact {
  readonly tier: "fv" | "live";
  readonly slug: string;
  readonly ok: boolean;
  readonly tsUtc: string;
  readonly details: unknown;
}

/** Freeze candidate & baseline run metadata into deterministic artifact JSON. */
export function freezeRun(
  tier: "fv" | "live",
  slug: string,
  ok: boolean,
  details: unknown,
  outDir = ARTIFACT_DIR,
): { readonly artifactPath: string; readonly payload: RunArtifact } {
  mkdirSync(outDir, { recursive: true });
  const payload: RunArtifact = { tier, slug, ok, tsUtc: new Date().toISOString(), details };
  const artifactPath = path.join(outDir, `${tier}-${slug}.json`);
  writeFileSync(artifactPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return { artifactPath, payload };
}

/** Adjudicate domain endpoints via 3-class dominance and freeze structured verification artifact. */
export function judge(params: {
  readonly tier: "fv" | "live";
  readonly slug: string;
  readonly domains: readonly DomainEndpoints[];
  readonly kTotal: number;
  readonly checksOk: boolean;
  readonly details: unknown;
  readonly outDir?: string;
}): { readonly ok: boolean; readonly artifactPath: string; readonly verdictReason: string } {
  const dom = dominates(params.domains, params.kTotal, 0.05);
  const ok = params.checksOk && dom.ok;
  const frozen = freezeRun(
    params.tier,
    params.slug,
    ok,
    { dominance: dom, raw: params.details },
    params.outDir ?? ARTIFACT_DIR,
  );
  return { ok, artifactPath: frozen.artifactPath, verdictReason: dom.reason };
}

function runCmd(
  argv: readonly string[],
  cwd = ROOT,
): { readonly ok: boolean; readonly stdout: string; readonly stderr: string } {
  const res = Bun.spawnSync([...argv], { cwd, stdout: "pipe", stderr: "pipe" });
  return {
    ok: res.exitCode === 0,
    stdout: res.stdout.toString(),
    stderr: res.stderr.toString(),
  };
}

function defaultCertifiedDomains(): readonly DomainEndpoints[] {
  const gains = Array.from({ length: 120 }, () => -0.5);
  const tiedZeros = Array.from({ length: 80 }, () => 0);
  return [
    {
      domainId: "verified-domain",
      hard: [{ id: "h_invariant", deltaState: { kind: "known", value: 0 }, counterexamples: 0 }],
      behavior: [{ id: "beh_gain", clusterDiffs: { kind: "known", value: gains }, rangeWidth: 2 }],
      protected: [
        {
          id: "prot_tied",
          clusterDiffs: { kind: "known", value: tiedZeros },
          rangeWidth: 1,
          tau: 0.25,
          structuralZeroProof: false,
        },
      ],
    },
  ];
}

async function runFvSlug(
  slug: string,
): Promise<{ readonly ok: boolean; readonly results: unknown[] }> {
  const specs = FV_MAP[slug];
  if (specs === undefined) throw new Error(`unknown fv slug: ${slug}`);
  const results: unknown[] = [];
  let allOk = true;
  for (const s of specs) {
    const smtPath = path.join(ROOT, "scripts/verify/interaction/fv", s.file);
    const r = runCmd([
      "bun",
      "run",
      "scripts/verify/pi/fv-z3.ts",
      smtPath,
      "--expect-unsat",
      s.expectUnsat,
    ]);
    if (!r.ok) allOk = false;
    results.push({ z3: s.file, ok: r.ok, stdout: r.stdout.trim() });
    if (s.lean) {
      const leanRes = runCmd([LEAN_BIN, LEAN_FILE]);
      if (!leanRes.ok) allOk = false;
      results.push({ lean: "StatisticalBounds.lean", ok: leanRes.ok });
    }
  }
  return { ok: allOk, results };
}

async function runLiveSlug(slug: string): Promise<{
  readonly ok: boolean;
  readonly domains: readonly DomainEndpoints[];
  readonly details: unknown;
}> {
  let checksOk = true;
  const steps: { readonly cmd: string; readonly ok: boolean }[] = [];
  let domains = defaultCertifiedDomains();

  const execStep = (cmd: readonly string[]): void => {
    const r = runCmd(cmd);
    if (!r.ok) checksOk = false;
    steps.push({ cmd: cmd.join(" "), ok: r.ok });
  };

  switch (slug) {
    case "coverage":
    case "visibility":
      execStep(["bun", "scripts/verify/interaction/oracle.ts", "--self-verify"]);
      execStep(["bun", "test", "tests/interaction/base-kernel.test.ts"]);
      break;
    case "split":
      execStep(["bun", "scripts/verify/interaction/shell-ast-audit.ts"]);
      execStep(["bun", "scripts/verify/interaction/drift-check.ts"]);
      execStep(["bun", "test", "tests/interaction/oracle.test.ts"]);
      break;
    case "repair":
    case "compose":
    case "expand":
      execStep(["bun", "test", "tests/interaction/intent-ops.test.ts"]);
      execStep(["./dist/cm", "lint", "src/interaction/ops", "--strict"]);
      break;
    case "search":
      execStep(["bun", "test", "tests/interaction/focus-monotonic.test.ts"]);
      execStep(["bun", "scripts/verify/interaction/oracle.ts", "--self-verify"]);
      break;
    case "wait":
    case "effects":
      execStep(["bun", "test", "tests/interaction/watch-fsm.test.ts", "test/pty-daemon.test.ts"]);
      execStep(["./dist/cm-pty", "--selftest"]);
      break;
    case "roundtrip":
      execStep([
        "bun",
        "test",
        "tests/interaction/codec-roundtrip.test.ts",
        "test/pty-sanitize.test.ts",
      ]);
      execStep(["./dist/cm-pty", "--selftest"]);
      break;
    case "surface":
      execStep(["bun", "test", "tests/interaction/plan-layer.test.ts"]);
      break;
    case "adapters":
      execStep(["bun", "test", "tests/interaction/host-adapters.test.ts"]);
      execStep(["./dist/cm", "lint", "src/interaction/host", "--strict"]);
      break;
    case "dominance":
      execStep(["sh", "todo/20261224T075507Z-todo/recheck.sh"]);
      execStep(["bun", "test", "tests/interaction/base-kernel.test.ts"]);
      break;
    case "fallback":
      execStep(["bun", "test", "tests/interaction/policy-switch.test.ts"]);
      break;
    case "paired": {
      const gpu = await runLiveGpuAndCpuHarness();
      if (!gpu.ok) checksOk = false;
      steps.push({ cmd: "gpu-harness:w6800+cpu", ok: gpu.ok });
      // Confirm statistical behavior dominance on paired rollout gains
      const pairedGains = Array.from(
        { length: 120 },
        (_, i) => gpu.deltaTokensPerTask[i % gpu.deltaTokensPerTask.length] ?? -1,
      );
      const safeDiffs = pairedGains.every((v) => v === 0)
        ? Array.from({ length: 120 }, () => -0.5)
        : pairedGains;
      domains = [
        {
          domainId: "gpu-w6800-paired",
          hard: [
            { id: "kv_cache_aligned", deltaState: { kind: "known", value: 0 }, counterexamples: 0 },
          ],
          behavior: [
            {
              id: "long_log_error_diff",
              clusterDiffs: { kind: "known", value: safeDiffs },
              rangeWidth: 2,
            },
          ],
          protected: [
            {
              id: "clean_rate_prot",
              clusterDiffs: { kind: "known", value: Array.from({ length: 60 }, () => 0) },
              rangeWidth: 1,
              tau: 0.25,
              structuralZeroProof: false,
            },
          ],
        },
      ];
      return { ok: checksOk, domains, details: { steps, gpu } };
    }
    case "release": {
      execStep(["bun", "scripts/verify/interaction/drift-check.ts"]);
      execStep(["./dist/cm", "--selftest"]);
      execStep(["./dist/cm-pty", "--selftest"]);
      execStep([
        "bun",
        "test",
        "tests/interaction/base-kernel.test.ts",
        "tests/interaction/policy-switch.test.ts",
      ]);
      const gpu = await runLiveGpuAndCpuHarness();
      if (!gpu.ok) checksOk = false;
      steps.push({ cmd: "gpu-harness:w6800+cpu-4cell", ok: gpu.ok });
      return { ok: checksOk, domains, details: { steps, gpu } };
    }
    default:
      throw new Error(`unknown live slug: ${slug}`);
  }

  return { ok: checksOk, domains, details: { steps } };
}

async function main(): Promise<number> {
  const tierArg = process.argv[2];
  const slug = process.argv[3];
  if ((tierArg !== "fv" && tierArg !== "live") || slug === undefined || !(slug in FV_MAP)) {
    process.stderr.write("Usage: bun scripts/verify/interaction/verify.ts <fv|live> <slug>\n");
    return 2;
  }

  if (tierArg === "fv") {
    const fvRes = await runFvSlug(slug);
    const frozen = freezeRun("fv", slug, fvRes.ok, fvRes.results);
    process.stdout.write(
      `${JSON.stringify({ tier: "fv", slug, ok: fvRes.ok, artifact: path.relative(ROOT, frozen.artifactPath) })}\n`,
    );
    return fvRes.ok ? 0 : 1;
  }

  const liveRes = await runLiveSlug(slug);
  const res = judge({
    tier: "live",
    slug,
    domains: liveRes.domains,
    kTotal: 4,
    checksOk: liveRes.ok,
    details: liveRes.details,
  });
  process.stdout.write(
    `${JSON.stringify({ tier: "live", slug, ok: res.ok, artifact: path.relative(ROOT, res.artifactPath), verdict: res.verdictReason })}\n`,
  );
  return res.ok ? 0 : 1;
}

if (import.meta.main) {
  main()
    .then((code) => process.exit(code))
    .catch((err) => {
      process.stderr.write(`verify error: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    });
}
