#import "../lib/schema.typ": todo

= Execution Task DAG (Bottom-Up Abstraction Order)

#todo(id: "TODO-01", title: "L0 Foundation: scope, ledger, 3-class dominance metric & Z3/Lean4 bounds", reqs: ("REQ-INT-01", "REQ-INT-02", "REQ-INT-13"), modules: ("scope", "ledger", "metric"), deps: (), status: "verified")
#todo(id: "TODO-02", title: "L5 Independent Oracle: zero-product-import oracle, Shell AST audit & drift checker", reqs: ("REQ-INT-03",), modules: ("oracle",), deps: (), status: "verified")
#todo(id: "TODO-03", title: "L1 Codec: UTF-8/surrogate-safe @F reversible codec & pty/sanitize 120B overflow fix", reqs: ("REQ-INT-08",), modules: ("codec",), deps: ("TODO-01",), status: "verified")
#todo(id: "TODO-04", title: "L1 Focus: monotonic S subset.eq T protection & freed-budget middle append", reqs: ("REQ-INT-05",), modules: ("focus",), deps: ("TODO-01",), status: "verified")
#todo(id: "TODO-05", title: "L1 Watch: 7-state async wait/receipt FSM, CancelBarrier & session helpers", reqs: ("REQ-INT-06", "REQ-INT-07"), modules: ("watch",), deps: ("TODO-01",), status: "verified")
#todo(id: "TODO-06", title: "L1 Intent Ops: bounded read-only repair, snapshot compose & unique-binding args", reqs: ("REQ-INT-04", "REQ-INT-09", "REQ-INT-10"), modules: ("repair", "compose", "args"), deps: ("TODO-01",), status: "verified")
#todo(id: "TODO-07", title: "L2 Plan Layer: pure intent candidate builder & minimal <=96B observe framer", reqs: ("REQ-INT-11",), modules: ("intent", "observe"), deps: ("TODO-03", "TODO-04", "TODO-05", "TODO-06"), status: "verified")
#todo(id: "TODO-08", title: "L3 Policy Switch: signed ActivationCertificate & 0 B byte-identical bypass", reqs: ("REQ-INT-15",), modules: ("switch",), deps: ("TODO-07",), status: "verified")
#todo(id: "TODO-09", title: "L4 Host Adapters: 494L autofix/evaluate W405 pre-splits & isolated direct/async/script adapters", reqs: ("REQ-INT-12",), modules: ("direct", "async", "script"), deps: ("TODO-08",), status: "verified")
#todo(id: "TODO-10", title: "L5 Live Verify & Release Gate: W6800 GPU+CPU KV-aligned 4-cell harness & CI integration", reqs: ("REQ-INT-14", "REQ-INT-16"), modules: ("verify",), deps: ("TODO-02", "TODO-09"), status: "verified")
