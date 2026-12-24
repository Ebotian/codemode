#import "../lib/schema.typ": probe-run

= 执行探针与实测记录

#probe-run(
  id: "PR-FV-STATS",
  ts: "20261224T094116Z",
  seq: 0,
  targets: ("REQ-AUD-01",),
  tier: "fv",
  cmd: "bun audit/cli/audit.ts fv-stats",
  probe-rev: 1,
  status: "pass",
  artifact: "artifacts/fv-stats.json",
  metrics: (z3_unsat: 7, neg_rejected: 2, lean_errors: 0),
  note: "Z3 7/7 unsat + 2 negative controls rejected (SOLVER_SAT, ZERO_QUERIES); Lean 4.36.0 compiled with 0 errors/warnings.",
)

#probe-run(
  id: "PR-LIVE-STATS",
  ts: "20261224T094116Z",
  seq: 1,
  targets: ("REQ-AUD-01",),
  tier: "live",
  cmd: "bun audit/cli/audit.ts proposal-stats",
  probe-rev: 1,
  status: "pass",
  artifact: "artifacts/proposal-stats.json",
  metrics: (recheck_exit: 0, halfwidth_n: 5673, power80_n: 12365, cold_warm_flips: 2),
  note: "Confirmed bar(d)->|d| bug, power80_n=12365 (2.18x), tied-0 rejection, and 2 deterministic cold/warm flips in scored.json.",
)

#probe-run(
  id: "PR-FV-OPS",
  ts: "20261224T094116Z",
  seq: 2,
  targets: ("REQ-AUD-02",),
  tier: "fv",
  cmd: "bun audit/cli/audit.ts fv-ops",
  probe-rev: 1,
  status: "pass",
  artifact: "artifacts/fv-ops.json",
  metrics: (z3_unsat: 7, neg_rejected: 2),
  note: "Z3 7/7 unsat proofs across A0–A6 invariants + 2 negative controls rejected.",
)

#probe-run(
  id: "PR-LIVE-CODE",
  ts: "20261224T094116Z",
  seq: 3,
  targets: ("REQ-AUD-02",),
  tier: "live",
  cmd: "bun audit/cli/audit.ts proposal-code",
  probe-rev: 1,
  status: "pass",
  artifact: "artifacts/proposal-code.json",
  metrics: (sanitize_120b_actual: 1616, shell_fp: 2, w405_494L_files: 2),
  note: "Reproduced 120B->1616B sanitize overflow, Shell AST vs STAGES false positives, UTF-8/marker collision, and 494L W405 cliffs.",
)

#probe-run(
  id: "PR-GPU-G1G2",
  ts: "20261224T094116Z",
  seq: 4,
  targets: ("REQ-AUD-03",),
  tier: "live",
  cmd: "bun audit/cli/gpu.ts g1-g2",
  probe-rev: 1,
  status: "pass",
  artifact: "artifacts/gpu-g1-g2/summary.json",
  metrics: (g1_flips: 2, g2a_neutral_ok: "6/6", g2c_think_delta_ok: "3/3"),
  note: "W6800 live: G1 measured +1.4331/-0.5726 logit swings from cache_n=121; G2a 37-tok neutral=6/6; G2b clean delta=2/6; G2c thinking fixed delta 3/3.",
)

#probe-run(
  id: "PR-GPU-G3",
  ts: "20261224T094116Z",
  seq: 5,
  targets: ("REQ-AUD-04",),
  tier: "live",
  cmd: "bun audit/cli/gpu.ts g3",
  probe-rev: 1,
  status: "pass",
  artifact: "artifacts/gpu-g3/summary.json",
  metrics: (raw_ok: "5/5", ht_ok: "3/5", ht_delta_ok: "5/5"),
  note: "W6800 18.3 KiB logs: head_tail_1024B silently returned NONE on middle/namesake; head_tail_plus_delta achieved 5/5 at 12.6x fewer tokens.",
)

#probe-run(
  id: "PR-GPU-G4G5",
  ts: "20261224T094116Z",
  seq: 6,
  targets: ("REQ-AUD-05",),
  tier: "live",
  cmd: "bun audit/cli/gpu.ts g4-g5",
  probe-rev: 1,
  status: "pass",
  artifact: "artifacts/gpu-g4-g5/summary.json",
  metrics: (g4_model_ok: "6/10", g5_w6800: "3/4", g5_cpu06b: "0/4"),
  note: "W6800 violated stale-epoch/expired-ref/sibling-cancel when left to LLM (6/10); Qwen3-0.6B diverged sharply (0/4).",
)

#probe-run(
  id: "PR-FV-CHAIN",
  ts: "20261224T094116Z",
  seq: 7,
  targets: ("REQ-AUD-06",),
  tier: "fv",
  cmd: "bun audit/cli/audit.ts fv-chain",
  probe-rev: 1,
  status: "pass",
  artifact: "artifacts/fv-chain.json",
  metrics: (z3_unsat: 2, neg_rejected: 2),
  note: "Z3 2/2 unsat proof for 10-commit rank monotonicity, zero @RO overlap, and full Req/Algo coverage.",
)

#probe-run(
  id: "PR-LIVE-CHAIN",
  ts: "20261224T094116Z",
  seq: 8,
  targets: ("REQ-AUD-06",),
  tier: "live",
  cmd: "bun audit/cli/audit.ts chain-and-drift",
  probe-rev: 1,
  status: "pass",
  artifact: "artifacts/chain-and-drift.json",
  metrics: (commits: 10, ro_violations: 0, ast_drift_ok: true, max_lines: 490),
  note: "10-commit DAG verified against live tddmathcheck scope --json (0 @RO, 100% R01-R17/A0-A7/17-mod coverage) + 0 AST drift.",
)
