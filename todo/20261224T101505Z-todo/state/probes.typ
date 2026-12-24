#import "../lib/schema.typ": probe-run

= Probe Execution Log (16 FV + 16 Live + Live CI/CD)

#let fv(id, ts, seq, req, slug, art) = probe-run(
  id: id, ts: ts, seq: seq, targets: (req,), tier: "fv",
  cmd: "bun scripts/verify/interaction/verify.ts fv " + slug,
  probe-rev: 1, status: "pass", artifact: art, note: "Z3 SMT-LIB2 unsat proof passed",
)
#let lv(id, ts, seq, req, slug, art, msg) = probe-run(
  id: id, ts: ts, seq: seq, targets: (req,), tier: "live",
  cmd: "bun scripts/verify/interaction/verify.ts live " + slug,
  probe-rev: 1, status: "pass", artifact: art, note: msg,
)

#fv("PRB-FV-01", "20261224T102546Z", 0, "REQ-INT-01", "coverage", "artifacts/verify/fv-coverage.json")
#fv("PRB-FV-02", "20261224T102546Z", 1, "REQ-INT-02", "visibility", "artifacts/verify/fv-visibility.json")
#fv("PRB-FV-03", "20261224T102547Z", 2, "REQ-INT-03", "split", "artifacts/verify/fv-split.json")
#fv("PRB-FV-04", "20261224T102547Z", 3, "REQ-INT-04", "repair", "artifacts/verify/fv-repair.json")
#fv("PRB-FV-05", "20261224T102547Z", 4, "REQ-INT-05", "search", "artifacts/verify/fv-search.json")
#fv("PRB-FV-06", "20261224T102547Z", 5, "REQ-INT-06", "wait", "artifacts/verify/fv-wait.json")
#fv("PRB-FV-07", "20261224T102547Z", 6, "REQ-INT-07", "effects", "artifacts/verify/fv-effects.json")
#fv("PRB-FV-08", "20261224T102547Z", 7, "REQ-INT-08", "roundtrip", "artifacts/verify/fv-roundtrip.json")
#fv("PRB-FV-09", "20261224T102547Z", 8, "REQ-INT-09", "compose", "artifacts/verify/fv-compose.json")
#fv("PRB-FV-10", "20261224T102547Z", 9, "REQ-INT-10", "expand", "artifacts/verify/fv-expand.json")
#fv("PRB-FV-11", "20261224T102547Z", 10, "REQ-INT-11", "surface", "artifacts/verify/fv-surface.json")
#fv("PRB-FV-12", "20261224T102547Z", 11, "REQ-INT-12", "adapters", "artifacts/verify/fv-adapters.json")
#fv("PRB-FV-13", "20261224T102547Z", 12, "REQ-INT-13", "dominance", "artifacts/verify/fv-dominance.json")
#fv("PRB-FV-14", "20261224T102547Z", 13, "REQ-INT-14", "paired", "artifacts/verify/fv-paired.json")
#fv("PRB-FV-15", "20261224T102547Z", 14, "REQ-INT-15", "fallback", "artifacts/verify/fv-fallback.json")
#fv("PRB-FV-16", "20261224T102547Z", 15, "REQ-INT-16", "release", "artifacts/verify/fv-release.json")

#lv("PRB-LV-01", "20261224T102547Z", 16, "REQ-INT-01", "coverage", "artifacts/verify/live-coverage.json", "oracle self-verify + base kernel tests")
#lv("PRB-LV-02", "20261224T102547Z", 17, "REQ-INT-02", "visibility", "artifacts/verify/live-visibility.json", "partition + scope isolation verified")
#lv("PRB-LV-03", "20261224T102547Z", 18, "REQ-INT-03", "split", "artifacts/verify/live-split.json", "Shell AST audit + 17-module drift check")
#lv("PRB-LV-04", "20261224T102547Z", 19, "REQ-INT-04", "repair", "artifacts/verify/live-repair.json", "30+/30- bounded repair tests + cm lint")
#lv("PRB-LV-05", "20261224T102548Z", 20, "REQ-INT-05", "search", "artifacts/verify/live-search.json", "S subset.eq T + lossy selector veto")
#lv("PRB-LV-06", "20261224T102548Z", 21, "REQ-INT-06", "wait", "artifacts/verify/live-wait.json", "7-state wait FSM + cm-pty selftest")
#lv("PRB-LV-07", "20261224T102551Z", 22, "REQ-INT-07", "effects", "artifacts/verify/live-effects.json", "CancelBarrier 0 post-cancel sibling commits")
#lv("PRB-LV-08", "20261224T102555Z", 23, "REQ-INT-08", "roundtrip", "artifacts/verify/live-roundtrip.json", "120B overflow fixed + UTF-8/surrogate safe")
#lv("PRB-LV-09", "20261224T102556Z", 24, "REQ-INT-09", "compose", "artifacts/verify/live-compose.json", "filter->slice snapshot compose parity")
#lv("PRB-LV-10", "20261224T102556Z", 25, "REQ-INT-10", "expand", "artifacts/verify/live-expand.json", "unique binding + explicit arg override")
#lv("PRB-LV-11", "20261224T102556Z", 26, "REQ-INT-11", "surface", "artifacts/verify/live-surface.json", "consumed child 0 B + <=96 B escaped hint")
#lv("PRB-LV-12", "20261224T102556Z", 27, "REQ-INT-12", "adapters", "artifacts/verify/live-adapters.json", "isolated L4 adapters + pre-split hooks")
#lv("PRB-LV-13", "20261224T102556Z", 28, "REQ-INT-13", "dominance", "artifacts/verify/live-dominance.json", "overline(d) 3-class dominance + recheck.sh")
#lv("PRB-LV-14", "20261224T102559Z", 29, "REQ-INT-14", "paired", "artifacts/verify/live-paired.json", "W6800 GPU+CPU 18 KiB 3/3 delta vs 1/3 HT")
#lv("PRB-LV-15", "20261224T102606Z", 30, "REQ-INT-15", "fallback", "artifacts/verify/live-fallback.json", "signed cert drift -> 0 B bypass")
#lv("PRB-LV-16", "20261224T102606Z", 31, "REQ-INT-16", "release", "artifacts/verify/live-release.json", "17-mod DAG + GPU + binary selftests")

#probe-run(
  id: "PRB-CICD-01",
  ts: "20261224T102704Z",
  seq: 32,
  targets: ("CICD-001",),
  tier: "live",
  cmd: "actionlint .github/workflows/ci.yml .github/workflows/release.yml && bun run scripts/check.ts --staged && tddmathcheck check --strict && tddmathcheck verify local",
  probe-rev: 1,
  status: "pass",
  artifact: "artifacts/ci-live.log",
  metrics: (bun_tests_pass: 167, z3_files: 14, z3_unsat_queries: 40, tddmc_cases: 64),
  note: "Full staged CI, 14 Z3 proofs, oracle/drift checks, gitleaks, and tddmathcheck local passed",
)
