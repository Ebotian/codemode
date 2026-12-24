#import "../lib/schema.typ": probe-run

= Probe Execution Log

// Append #probe-run records after running real commands (never inherit example runs).
// Required fields: id, ts (valid YYYYMMDDTHHMMSSZ), targets, status ("pass"|"fail"|"skip").
// For pass|fail: cmd must be non-empty and match the target #req's probe & probe-rev.
// For skip: note must explain why. Use seq (0, 1, 2...) to order probes in the same UTC second.

#probe-run(
  id: "PR-001",
  ts: "20261223T125622Z",
  seq: 0,
  targets: ("REQ-FV-001", "TODO-000"),
  tier: "live",
  cmd: "bun test tests/core/fv-z3-runner.test.ts",
  probe-rev: 2,
  status: "pass",
  metrics: (tests_pass: 3, tests_fail: 0, asserts: 24, z3_version: "4.16.0"),
)

#probe-run(
  id: "PR-002",
  ts: "20261223T125933Z",
  seq: 0,
  targets: ("REQ-TS-001", "TODO-001"),
  tier: "fv",
  cmd: "bun run scripts/verify/pi/fv-z3.ts scripts/verify/pi/fv/ts-erasure-invariants.smt2 --expect-unsat 3",
  probe-rev: 9,
  status: "pass",
  metrics: (unsat_queries: 3, z3_version: "4.16.0"),
)

#probe-run(
  id: "PR-003",
  ts: "20261223T125933Z",
  seq: 1,
  targets: ("REQ-TS-001", "TODO-001"),
  tier: "live",
  cmd: "bun test tests/frontends/erasable-ts.test.ts",
  probe-rev: 9,
  status: "pass",
  metrics: (tests_pass: 3, tests_fail: 0, asserts: 1191, quickjs_version: "3.6.2"),
)

#probe-run(
  id: "PR-004",
  ts: "20261223T125933Z",
  seq: 2,
  targets: ("REQ-TS-002", "TODO-001"),
  tier: "fv",
  cmd: "bun run scripts/verify/pi/fv-z3.ts scripts/verify/pi/fv/ts-wrapper-coords.smt2 --expect-unsat 2",
  probe-rev: 6,
  status: "pass",
  metrics: (unsat_queries: 2, z3_version: "4.16.0"),
)

#probe-run(
  id: "PR-005",
  ts: "20261223T125933Z",
  seq: 3,
  targets: ("REQ-TS-002", "TODO-001"),
  tier: "live",
  cmd: "bun test tests/frontends/erasable-ts-reject.test.ts",
  probe-rev: 6,
  status: "pass",
  metrics: (tests_pass: 16, tests_fail: 0, asserts: 106),
)

#probe-run(
  id: "PR-006",
  ts: "20261223T130446Z",
  seq: 0,
  targets: ("REQ-FIX-001", "TODO-002"),
  tier: "fv",
  cmd: "bun run scripts/verify/pi/fv-z3.ts scripts/verify/pi/fv/disjoint-patch-splice.smt2 --expect-unsat 3",
  probe-rev: 10,
  status: "pass",
  metrics: (unsat_queries: 3, z3_version: "4.16.0"),
)

#probe-run(
  id: "PR-007",
  ts: "20261223T130446Z",
  seq: 1,
  targets: ("REQ-FIX-001", "TODO-002"),
  tier: "live",
  cmd: "bun test tests/core/autofix-shell.test.ts",
  probe-rev: 10,
  status: "pass",
  metrics: (tests_pass: 7, tests_fail: 0, asserts: 37),
)

#probe-run(
  id: "PR-008",
  ts: "20261223T130446Z",
  seq: 2,
  targets: ("REQ-FIX-002", "TODO-002"),
  tier: "fv",
  cmd: "bun run scripts/verify/pi/fv-z3.ts scripts/verify/pi/fv/veto-lattice-non-escape.smt2 --expect-unsat 2",
  probe-rev: 5,
  status: "pass",
  metrics: (unsat_queries: 2, z3_version: "4.16.0"),
)

#probe-run(
  id: "PR-009",
  ts: "20261223T130446Z",
  seq: 3,
  targets: ("REQ-FIX-002", "TODO-002"),
  tier: "live",
  cmd: "bun test tests/core/autofix-redlines.test.ts",
  probe-rev: 5,
  status: "pass",
  metrics: (tests_pass: 3, tests_fail: 0, asserts: 30),
)

#probe-run(
  id: "PR-010",
  ts: "20261223T130811Z",
  seq: 0,
  targets: ("REQ-HOOK-001", "TODO-003"),
  tier: "live",
  cmd: "bun test tests/pi/gate/hook-autofix.test.ts",
  probe-rev: 5,
  status: "pass",
  metrics: (tests_pass: 2, tests_fail: 0, asserts: 100),
)

#probe-run(
  id: "PR-011",
  ts: "20261223T130811Z",
  seq: 1,
  targets: ("REQ-HOOK-002", "TODO-003"),
  tier: "live",
  cmd: "bun test tests/pi/gate/hook-server-fail-closed.test.ts",
  probe-rev: 3,
  status: "pass",
  metrics: (tests_pass: 3, tests_fail: 0, asserts: 95),
)

#probe-run(
  id: "PR-012",
  ts: "20261223T130811Z",
  seq: 2,
  targets: ("REQ-HOOK-003", "TODO-003"),
  tier: "live",
  cmd: "bun test tests/pi/gate/hook-client-fail-closed.test.ts",
  probe-rev: 3,
  status: "pass",
  metrics: (tests_pass: 3, tests_fail: 0, asserts: 17),
)

#probe-run(
  id: "PR-013",
  ts: "20261223T131444Z",
  seq: 0,
  targets: ("REQ-TOP-001", "TODO-004"),
  tier: "fv",
  cmd: "bun run scripts/verify/pi/fv-z3.ts scripts/verify/pi/fv/topology-dag-bounds.smt2 --expect-unsat 2",
  probe-rev: 5,
  status: "pass",
  metrics: (unsat_queries: 2, z3_version: "4.16.0"),
)

#probe-run(
  id: "PR-014",
  ts: "20261223T131444Z",
  seq: 1,
  targets: ("REQ-TOP-001", "TODO-004"),
  tier: "live",
  cmd: "bun test tests/core/topology-drift.test.ts",
  probe-rev: 5,
  status: "pass",
  metrics: (tests_pass: 3, tests_fail: 0, asserts: 18, witness_src_imports: 0, cross_ipc_edges: 0),
)

#probe-run(
  id: "PR-015",
  ts: "20261223T131444Z",
  seq: 2,
  targets: ("REQ-VER-001", "TODO-004"),
  tier: "fv",
  cmd: "bun run scripts/verify/pi/fv-z3.ts scripts/verify/pi/fv/replay-partition-and-pipefail.smt2 --expect-unsat 3",
  probe-rev: 10,
  status: "pass",
  metrics: (unsat_queries: 3, z3_version: "4.16.0"),
)

#probe-run(
  id: "PR-016",
  ts: "20261223T131444Z",
  seq: 3,
  targets: ("REQ-VER-001", "TODO-004"),
  tier: "live",
  cmd: "bun run scripts/verify/pi/autofix-replay.ts",
  probe-rev: 10,
  status: "pass",
  metrics: (s_verified: "53/53", lift_pct: 100, live_positives_verified: 12, fault_injections_rejected: 7, pipe_byte_diffs: 0, pty_byte_diffs: 0, total_ms: 1070.5),
)

#probe-run(
  id: "PR-017",
  ts: "20261223T131444Z",
  seq: 4,
  targets: ("REQ-VER-002", "TODO-004"),
  tier: "live",
  cmd: "bun test tests/core/autofix-oracles-pty.test.ts",
  probe-rev: 2,
  status: "pass",
  metrics: (tests_pass: 4, tests_fail: 0, asserts: 14, live_w203_pairs: 12, pty_grep_combos: 24, e106_pairs: 4, negative_fixtures: 32),
)

#probe-run(
  id: "PR-018",
  ts: "20261223T131539Z",
  seq: 0,
  targets: ("REQ-VER-001", "TODO-004"),
  tier: "regression",
  cmd: "bun run check",
  probe-rev: 10,
  status: "pass",
  metrics: (tests_pass: 134, tests_fail: 0, asserts: 26709),
)

#probe-run(
  id: "PR-019",
  ts: "20261223T150306Z",
  seq: 0,
  targets: ("REQ-FV-001", "TODO-000"),
  tier: "live",
  cmd: "bun test tests/core/fv-z3-runner.test.ts",
  probe-rev: 2,
  status: "pass",
  metrics: (tests_pass: 3, tests_fail: 0, asserts: 24, z3_version: "4.16.0"),
)

#probe-run(
  id: "PR-020",
  ts: "20261223T150306Z",
  seq: 1,
  targets: ("REQ-TS-001", "TODO-001"),
  tier: "fv",
  cmd: "bun run scripts/verify/pi/fv-z3.ts scripts/verify/pi/fv/ts-erasure-invariants.smt2 --expect-unsat 3",
  probe-rev: 10,
  status: "pass",
  metrics: (unsat_queries: 3, z3_version: "4.16.0"),
)

#probe-run(
  id: "PR-021",
  ts: "20261223T150306Z",
  seq: 2,
  targets: ("REQ-TS-001", "TODO-001"),
  tier: "live",
  cmd: "bun test tests/frontends/erasable-ts.test.ts",
  probe-rev: 10,
  status: "pass",
  metrics: (tests_pass: 3, tests_fail: 0, asserts: 1859, quickjs_version: "3.6.2"),
)

#probe-run(
  id: "PR-022",
  ts: "20261223T150306Z",
  seq: 3,
  targets: ("REQ-TS-002", "TODO-001"),
  tier: "fv",
  cmd: "bun run scripts/verify/pi/fv-z3.ts scripts/verify/pi/fv/ts-wrapper-coords.smt2 --expect-unsat 2",
  probe-rev: 7,
  status: "pass",
  metrics: (unsat_queries: 2, z3_version: "4.16.0"),
)

#probe-run(
  id: "PR-023",
  ts: "20261223T150306Z",
  seq: 4,
  targets: ("REQ-TS-002", "TODO-001"),
  tier: "live",
  cmd: "bun test tests/frontends/erasable-ts-reject.test.ts",
  probe-rev: 7,
  status: "pass",
  metrics: (tests_pass: 17, tests_fail: 0, asserts: 138),
)

#probe-run(
  id: "PR-024",
  ts: "20261223T150306Z",
  seq: 5,
  targets: ("REQ-FIX-001", "TODO-002"),
  tier: "fv",
  cmd: "bun run scripts/verify/pi/fv-z3.ts scripts/verify/pi/fv/disjoint-patch-splice.smt2 --expect-unsat 3",
  probe-rev: 11,
  status: "pass",
  metrics: (unsat_queries: 3, z3_version: "4.16.0"),
)

#probe-run(
  id: "PR-025",
  ts: "20261223T150306Z",
  seq: 6,
  targets: ("REQ-FIX-001", "TODO-002"),
  tier: "live",
  cmd: "bun test tests/core/autofix-shell.test.ts",
  probe-rev: 11,
  status: "pass",
  metrics: (tests_pass: 8, tests_fail: 0, asserts: 54),
)

#probe-run(
  id: "PR-026",
  ts: "20261223T150306Z",
  seq: 7,
  targets: ("REQ-FIX-002", "TODO-002"),
  tier: "fv",
  cmd: "bun run scripts/verify/pi/fv-z3.ts scripts/verify/pi/fv/veto-lattice-non-escape.smt2 --expect-unsat 2",
  probe-rev: 6,
  status: "pass",
  metrics: (unsat_queries: 2, z3_version: "4.16.0"),
)

#probe-run(
  id: "PR-027",
  ts: "20261223T150306Z",
  seq: 8,
  targets: ("REQ-FIX-002", "TODO-002"),
  tier: "live",
  cmd: "bun test tests/core/autofix-redlines.test.ts",
  probe-rev: 6,
  status: "pass",
  metrics: (tests_pass: 4, tests_fail: 0, asserts: 37),
)

#probe-run(
  id: "PR-028",
  ts: "20261223T150306Z",
  seq: 9,
  targets: ("REQ-HOOK-001", "TODO-003"),
  tier: "live",
  cmd: "bun test tests/pi/gate/hook-autofix.test.ts",
  probe-rev: 6,
  status: "pass",
  metrics: (tests_pass: 3, tests_fail: 0, asserts: 160),
)

#probe-run(
  id: "PR-029",
  ts: "20261223T150306Z",
  seq: 10,
  targets: ("REQ-HOOK-002", "TODO-003"),
  tier: "live",
  cmd: "bun test tests/pi/gate/hook-server-fail-closed.test.ts",
  probe-rev: 4,
  status: "pass",
  metrics: (tests_pass: 4, tests_fail: 0, asserts: 99),
)

#probe-run(
  id: "PR-030",
  ts: "20261223T150306Z",
  seq: 11,
  targets: ("REQ-HOOK-003", "TODO-003"),
  tier: "live",
  cmd: "bun test tests/pi/gate/hook-client-fail-closed.test.ts",
  probe-rev: 4,
  status: "pass",
  metrics: (tests_pass: 4, tests_fail: 0, asserts: 28),
)

#probe-run(
  id: "PR-031",
  ts: "20261223T150306Z",
  seq: 12,
  targets: ("REQ-TOP-001", "TODO-004"),
  tier: "fv",
  cmd: "bun run scripts/verify/pi/fv-z3.ts scripts/verify/pi/fv/topology-dag-bounds.smt2 --expect-unsat 2",
  probe-rev: 6,
  status: "pass",
  metrics: (unsat_queries: 2, z3_version: "4.16.0"),
)

#probe-run(
  id: "PR-032",
  ts: "20261223T150306Z",
  seq: 13,
  targets: ("REQ-TOP-001", "TODO-004"),
  tier: "live",
  cmd: "bun test tests/core/topology-drift.test.ts",
  probe-rev: 6,
  status: "pass",
  metrics: (tests_pass: 5, tests_fail: 0, asserts: 24, witness_src_imports: 0, cross_ipc_edges: 0),
)

#probe-run(
  id: "PR-033",
  ts: "20261223T150306Z",
  seq: 14,
  targets: ("REQ-VER-001", "TODO-004"),
  tier: "fv",
  cmd: "bun run scripts/verify/pi/fv-z3.ts scripts/verify/pi/fv/replay-partition-and-pipefail.smt2 --expect-unsat 3",
  probe-rev: 11,
  status: "pass",
  metrics: (unsat_queries: 3, z3_version: "4.16.0"),
)

#probe-run(
  id: "PR-034",
  ts: "20261223T150306Z",
  seq: 15,
  targets: ("REQ-VER-001", "TODO-004"),
  tier: "live",
  cmd: "bun run scripts/verify/pi/autofix-replay.ts",
  probe-rev: 11,
  status: "pass",
  metrics: (s_verified: "53/53", lift_pct: 100, frozen_head_target_pool: 8585, active_target_pool: 8698, live_positives_verified: 40, fault_injections_rejected: 7, pipe_byte_diffs: 0, pty_byte_diffs: 0, total_ms: 2872.9),
)

#probe-run(
  id: "PR-035",
  ts: "20261223T150306Z",
  seq: 16,
  targets: ("REQ-VER-002", "TODO-004"),
  tier: "live",
  cmd: "bun test tests/core/autofix-oracles-pty.test.ts",
  probe-rev: 3,
  status: "pass",
  metrics: (tests_pass: 4, tests_fail: 0, asserts: 14, live_w203_pairs: 12, pty_grep_combos: 24, e106_pairs: 4, negative_fixtures: 35),
)

#probe-run(
  id: "PR-036",
  ts: "20261223T150306Z",
  seq: 17,
  targets: ("REQ-VER-001", "TODO-004"),
  tier: "regression",
  cmd: "bun run check",
  probe-rev: 11,
  status: "pass",
  metrics: (tests_pass: 142, tests_fail: 0, asserts: 27090),
)
