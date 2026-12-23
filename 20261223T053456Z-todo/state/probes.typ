#import "../lib/schema.typ": probe-run

= Probe Execution Log

// Append #probe-run records after running real commands (never inherit example runs).
// Required fields: id, ts (valid YYYYMMDDTHHMMSSZ), targets, status ("pass"|"fail"|"skip").
// For pass|fail: cmd must be non-empty and match the target #req's probe & probe-rev.
// For skip: note must explain why. Use seq (0, 1, 2...) to order probes in the same UTC second.
