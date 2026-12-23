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
