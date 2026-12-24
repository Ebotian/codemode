#import "../lib/schema.typ": commit

= Commit Chain (Abstraction-Level Progression)

#commit(
  id: "CMT-01", sha: "a0d9503", parent: none, ts: "20261224T101611Z",
  kind: "docs", scope: "spec/interaction",
  subject: "initialize backward-reconstructed unified goal workspace and pass pre gate",
  abstraction: "spec", ci-status: "covered", ci-ref: "artifacts/ci-live.log",
)
#commit(
  id: "CMT-02", sha: "053c22a", parent: "CMT-01", ts: "20261224T101711Z",
  kind: "feat", scope: "interaction-base",
  subject: "implement L0 scope, ledger, and 3-class dominance metric kernel",
  abstraction: "L0", modules: ("scope", "ledger", "metric"), todos: ("TODO-01",),
  reqs: ("REQ-INT-01", "REQ-INT-02", "REQ-INT-13"),
  probes: ("PRB-FV-01", "PRB-FV-02", "PRB-FV-13", "PRB-LV-01", "PRB-LV-02", "PRB-LV-13"),
  ci-status: "covered", ci-ref: "artifacts/ci-live.log",
)
#commit(
  id: "CMT-03", sha: "21e0c8b", parent: "CMT-02", ts: "20261224T101831Z",
  kind: "feat", scope: "verify-oracle",
  subject: "implement zero-product-import L5 oracle, shell-AST audit, and drift verifier",
  abstraction: "L5", modules: ("oracle",), todos: ("TODO-02",),
  reqs: ("REQ-INT-03",), probes: ("PRB-FV-03", "PRB-LV-03"),
  ci-status: "covered", ci-ref: "artifacts/ci-live.log",
)
#commit(
  id: "CMT-04", sha: "d9101a7", parent: "CMT-03", ts: "20261224T101914Z",
  kind: "feat", scope: "interaction-codec",
  subject: "implement UTF-8-safe reversible codec and fix pty sanitize overflow",
  abstraction: "L1", modules: ("codec",), todos: ("TODO-03",),
  reqs: ("REQ-INT-08",), probes: ("PRB-FV-08", "PRB-LV-08"),
  ci-status: "covered", ci-ref: "artifacts/ci-live.log",
)
#commit(
  id: "CMT-05", sha: "0bb1268", parent: "CMT-04", ts: "20261224T101935Z",
  kind: "feat", scope: "interaction-focus",
  subject: "implement L1 monotonic protective focus with freed-budget append",
  abstraction: "L1", modules: ("focus",), todos: ("TODO-04",),
  reqs: ("REQ-INT-05",), probes: ("PRB-FV-05", "PRB-LV-05"),
  ci-status: "covered", ci-ref: "artifacts/ci-live.log",
)
#commit(
  id: "CMT-06", sha: "086de57", parent: "CMT-05", ts: "20261224T102007Z",
  kind: "feat", scope: "interaction-watch",
  subject: "implement L1 7-state wait FSM, cancel barrier, and PTY helpers",
  abstraction: "L1", modules: ("watch",), todos: ("TODO-05",),
  reqs: ("REQ-INT-06", "REQ-INT-07"), probes: ("PRB-FV-06", "PRB-FV-07", "PRB-LV-06", "PRB-LV-07"),
  ci-status: "covered", ci-ref: "artifacts/ci-live.log",
)
#commit(
  id: "CMT-07", sha: "ce0216b", parent: "CMT-06", ts: "20261224T102038Z",
  kind: "feat", scope: "interaction-intent-ops",
  subject: "implement L1 bounded repair, snapshot compose, and scoped args",
  abstraction: "L1", modules: ("repair", "compose", "args"), todos: ("TODO-06",),
  reqs: ("REQ-INT-04", "REQ-INT-09", "REQ-INT-10"),
  probes: ("PRB-FV-04", "PRB-FV-09", "PRB-FV-10", "PRB-LV-04", "PRB-LV-09", "PRB-LV-10"),
  ci-status: "covered", ci-ref: "artifacts/ci-live.log",
)
#commit(
  id: "CMT-08", sha: "237d81f", parent: "CMT-07", ts: "20261224T102225Z",
  kind: "feat", scope: "interaction-plan",
  subject: "implement L2 pure intent planner and minimal-receipt observer",
  abstraction: "L2", modules: ("intent", "observe"), todos: ("TODO-07",),
  reqs: ("REQ-INT-11",), probes: ("PRB-FV-11", "PRB-LV-11"),
  ci-status: "covered", ci-ref: "artifacts/ci-live.log",
)
#commit(
  id: "CMT-09", sha: "58ee4c5", parent: "CMT-08", ts: "20261224T102252Z",
  kind: "feat", scope: "interaction-policy",
  subject: "implement L3 certificate-gated policy switch with byte-identical bypass",
  abstraction: "L3", modules: ("switch",), todos: ("TODO-08",),
  reqs: ("REQ-INT-15",), probes: ("PRB-FV-15", "PRB-LV-15"),
  ci-status: "covered", ci-ref: "artifacts/ci-live.log",
)
#commit(
  id: "CMT-10", sha: "db81d6c", parent: "CMT-09", ts: "20261224T102456Z",
  kind: "feat", scope: "interaction-host",
  subject: "pre-split autofix/evaluate hooks and wire isolated L4 host adapters",
  abstraction: "L4", modules: ("direct", "async", "script"), todos: ("TODO-09",),
  reqs: ("REQ-INT-12",), probes: ("PRB-FV-12", "PRB-LV-12"),
  ci-status: "covered", ci-ref: "artifacts/ci-live.log",
)
#commit(
  id: "CMT-11", sha: "7f23200", parent: "CMT-10", ts: "20261224T102614Z",
  kind: "feat", scope: "verify-live",
  subject: "implement L5 verify CLI, KV-controlled GPU harness, and release gate",
  abstraction: "L5", modules: ("verify",), todos: ("TODO-10",),
  reqs: ("REQ-INT-14", "REQ-INT-16"), probes: ("PRB-FV-14", "PRB-FV-16", "PRB-LV-14", "PRB-LV-16"),
  ci-status: "covered", ci-ref: "artifacts/ci-live.log",
)
#commit(
  id: "CMT-12", sha: "7556194", parent: "CMT-11", ts: "20261224T102704Z",
  kind: "ci", scope: "verify",
  subject: "integrate interaction Z3 proofs, oracle self-verify, and 17-module drift check",
  abstraction: "ci", cicds: ("CICD-001",), probes: ("PRB-CICD-01",),
  ci-status: "pass", ci-ref: "artifacts/ci-live.log",
)
