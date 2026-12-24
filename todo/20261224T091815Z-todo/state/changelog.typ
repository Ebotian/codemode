#import "../lib/schema.typ": delta

= Changelog & Governance Deltas

#delta(
  id: "DELTA-TOPO-01",
  ts: "20261224T093000Z",
  targets: ("mod.proposal_audit", "mod.fv_runner", "mod.chain_validator", "mod.drift", "mod.gpu_exp_core", "mod.gpu_exp_routes", "mod.cli_audit", "mod.cli_gpu"),
  kind: "amend",
  reason: "Align spec/30-topology.typ function call edges 100% with real TypeScript Compiler AST calls (added resolveGpuWorker, resolveRouteWorker, runRouteChat, summarizeColdWarmFlips while maintaining cohesion >= 0.33 and Ce <= 4).",
  evidence: ("EV-CODE-REPO",),
)
