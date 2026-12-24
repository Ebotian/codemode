#import "../lib/schema.typ": layer, module

= Unified Layered Architecture Topology (L0..L5, 17 Modules, Dual Strict DAG)

== Layers ($L_0 < L_1 < L_2 < L_3 < L_4 < L_5$)

#layer(id: "L0", rank: 0, name: "interaction-base", dir: "src/interaction/base/", responsibility: "Zero-dependency foundation contracts: tri-state scope/epoch, causal event ledger, and 3-class dominance metric kernel.")
#layer(id: "L1", rank: 1, name: "interaction-ops", dir: "src/interaction/ops/", responsibility: "Six mutually independent operators (repair, focus, watch, codec, compose, args), each importing only L0 foundations.")
#layer(id: "L2", rank: 2, name: "interaction-plan", dir: "src/interaction/plan/", responsibility: "Pure candidate planner (intent) and minimal-receipt observer (observe) composing L1 operators.")
#layer(id: "L3", rank: 3, name: "interaction-policy", dir: "src/interaction/policy/", responsibility: "Signed ActivationCertificate policy switch with byte-identical bypass on drift or failed dominance.")
#layer(id: "L4", rank: 4, name: "interaction-host", dir: "src/interaction/host/", responsibility: "Mutually isolated host adapters (direct, async, script) delegating exclusively to L3 switch.")
#layer(id: "L5", rank: 5, name: "interaction-verify", dir: "scripts/verify/interaction/", responsibility: "Independent zero-product-import oracle plus live W6800 GPU, FV, and CI/CD release verification driver.")

== Modules & Function Call DAG (17 Modules)

#module(
  id: "scope", layer: "L0", path: "src/interaction/base/scope.ts", deps: (),
  fns: ((name: "sameEpoch", deps: ()), (name: "bindObject", deps: ("sameEpoch",))),
  responsibility: "TriState<T>, ScopeEpoch validation, permission check, expiry guard, and unique object binding.",
)
#module(
  id: "ledger", layer: "L0", path: "src/interaction/base/ledger.ts", deps: (),
  fns: ((name: "eventKey", deps: ()), (name: "countOnce", deps: ("eventKey",))),
  responsibility: "Causal event identity, deduplicated canonical/alias partition counter, and UTF-8 projection records.",
)
#module(
  id: "metric", layer: "L0", path: "src/interaction/base/metric.ts", deps: (),
  fns: ((name: "validEndpoint", deps: ()), (name: "dominates", deps: ("validEndpoint",))),
  responsibility: "3-class dominance evaluator (J_hard, J_behavior, J_prot with tau_j), overline(d)+r, and n_power80.",
)
#module(
  id: "repair", layer: "L1", path: "src/interaction/ops/repair.ts", deps: ("scope",),
  fns: ((name: "witness", deps: ("scope::bindObject",)), (name: "repairOnce", deps: ("witness",))),
  responsibility: "Read-only bounded alias repair with unique witness check and zero write-redirection.",
)
#module(
  id: "focus", layer: "L1", path: "src/interaction/ops/focus.ts", deps: ("ledger",),
  fns: ((name: "protectedSet", deps: ("ledger::countOnce",)), (name: "extraEvidence", deps: ("protectedSet",))),
  responsibility: "Monotonic S subset.eq T anchor protection and freed-budget-only diagnostic append.",
)
#module(
  id: "watch", layer: "L1", path: "src/interaction/ops/watch.ts", deps: ("scope",),
  fns: ((name: "writeState", deps: ("scope::sameEpoch",)), (name: "nextEvent", deps: ("writeState",))),
  responsibility: "7-state wait/write-receipt FSM forbidding retry under WRITING_UNCONFIRMED plus CancelBarrier.",
)
#module(
  id: "codec", layer: "L1", path: "src/interaction/ops/codec.ts", deps: ("ledger",),
  fns: ((name: "fitFrame", deps: ("ledger::countOnce",)), (name: "packDelta", deps: ("fitFrame",))),
  responsibility: "UTF-8/surrogate-safe budget slicer and lossless byte-stuffed @F frame encoder/decoder.",
)
#module(
  id: "compose", layer: "L1", path: "src/interaction/ops/compose.ts", deps: ("scope",),
  fns: ((name: "validateRead", deps: ("scope::bindObject",)), (name: "fuseRead", deps: ("validateRead",))),
  responsibility: "Epoch-pinned immutable snapshot composition enforcing literal filter before line slice.",
)
#module(
  id: "args", layer: "L1", path: "src/interaction/ops/args.ts", deps: ("scope",),
  fns: ((name: "bindingSet", deps: ("scope::bindObject",)), (name: "expand", deps: ("bindingSet",))),
  responsibility: "Unique binding argument recovery with explicit-override precedence and compaction eviction.",
)
#module(
  id: "intent", layer: "L2", path: "src/interaction/plan/intent.ts", deps: ("repair", "compose", "args"),
  fns: (
    (name: "expandInput", deps: ("args::expand",)),
    (name: "candidate", deps: ("expandInput", "compose::fuseRead", "repair::repairOnce")),
    (name: "stage", deps: ("candidate",)),
  ),
  responsibility: "Pure candidate planner staging normalized/fused/repaired calls without secondary execution.",
)
#module(
  id: "observe", layer: "L2", path: "src/interaction/plan/observe.ts", deps: ("focus", "watch", "codec"),
  fns: (
    (name: "readyFacts", deps: ("watch::nextEvent",)),
    (name: "primary", deps: ("readyFacts", "focus::extraEvidence")),
    (name: "frame", deps: ("primary", "codec::packDelta")),
  ),
  responsibility: "Minimal receipt builder suppressing consumed child noise (0 B) and capping control hints <= 96 B.",
)
#module(
  id: "switch", layer: "L3", path: "src/interaction/policy/switch.ts", deps: ("metric", "intent", "observe"),
  fns: (
    (name: "authorized", deps: ("metric::dominates",)),
    (name: "selectPath", deps: ("authorized", "intent::stage")),
    (name: "render", deps: ("selectPath", "observe::frame")),
  ),
  responsibility: "Signed ActivationCertificate verifier enforcing immediate 0 B byte-identical bypass on drift.",
)
#module(
  id: "direct", layer: "L4", path: "src/interaction/host/direct.ts", deps: ("switch",),
  fns: (
    (name: "normalizeDirect", deps: ()),
    (name: "invokeDirect", deps: ("normalizeDirect", "switch::selectPath", "switch::render")),
  ),
  responsibility: "Synchronous direct tool/command adapter wired after autofix.ts pre-split.",
)
#module(
  id: "async", layer: "L4", path: "src/interaction/host/async.ts", deps: ("switch",),
  fns: (
    (name: "normalizeJob", deps: ()),
    (name: "invokeJob", deps: ("normalizeJob", "switch::selectPath", "switch::render")),
  ),
  responsibility: "Asynchronous stream and PTY/job watch adapter honoring commit receipts and cancel barriers.",
)
#module(
  id: "script", layer: "L4", path: "src/interaction/host/script.ts", deps: ("switch",),
  fns: (
    (name: "normalizeTree", deps: ()),
    (name: "invokeTree", deps: ("normalizeTree", "switch::selectPath", "switch::render")),
  ),
  responsibility: "Codemode script & sub-call orchestrator adapter wired after evaluate.ts pre-split.",
)
#module(
  id: "oracle", layer: "L5", path: "scripts/verify/interaction/oracle.ts", deps: (),
  fns: ((name: "readWitness", deps: ()), (name: "checkReceipt", deps: ("readWitness",))),
  responsibility: "Independent zero-product-import oracle verifying partition counts, dominance math, frames, and barriers.",
)
#module(
  id: "verify", layer: "L5", path: "scripts/verify/interaction/verify.ts", deps: ("metric",),
  fns: ((name: "freezeRun", deps: ()), (name: "judge", deps: ("freezeRun", "metric::dominates"))),
  responsibility: "Strict verification CLI driving Z3/Lean4 proofs, real child-process probes, and KV-aligned W6800 GPU runs.",
)
