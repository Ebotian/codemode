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
