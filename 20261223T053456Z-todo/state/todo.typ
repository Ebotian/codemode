#import "../lib/schema.typ": todo

= Execution TODO DAG

#todo(
  id: "TODO-000",
  title: "Implement fail-closed Z3 SMT-LIB2 proof runner (fv-z3.ts, 15 named unsat queries) & branch-specific sat/rlimit-unknown/0-query/stderr live rejection suite",
  reqs: ("REQ-FV-001",),
  modules: ("mod.verify_fv",),
  deps: (),
  status: "verified",
)

#todo(
  id: "TODO-001",
  title: "Implement 4-criterion E_blank TS eraser (nested compilerOptions transpileModule parity, TS1294 & QuickJS 3.6.2 reject, p50<=0.05ms), Z3 FV proofs & live tests",
  reqs: ("REQ-TS-001", "REQ-TS-002"),
  modules: ("mod.ts_erasable",),
  deps: ("TODO-000",),
  status: "verified",
)

#todo(
  id: "TODO-002",
  title: "Implement v2-r10 Layer-2-deferred W203 & positional-E106 Phi_admit (Turkic subtag filter, output literal re-tokenizer, sd @RO, ANSI-C/multi-line lexer fixes) & Z3 FV proofs",
  reqs: ("REQ-FIX-001", "REQ-FIX-002"),
  modules: ("mod.autofix_admit", "mod.shell_autofix"),
  deps: ("TODO-001",),
  status: "verified",
)

#todo(
  id: "TODO-003",
  title: "Wire fail-closed request/per-process IPC (policy.autofix CLI='off'/Pi='on', fail-closed async roCache, <=1ms bad-line cleanup) & transactional single-key mutator",
  reqs: ("REQ-FIX-002", "REQ-HOOK-001", "REQ-HOOK-002", "REQ-HOOK-003"),
  modules: ("mod.hook_pi_eval", "mod.hook_pi_server", "mod.pi_client", "mod.pi_gate"),
  deps: ("TODO-002",),
  status: "verified",
)

#todo(
  id: "TODO-004",
  title: "Build pure-leaf L0 mod.verify_witness, capability-preflight pipe+PTY & 2-line Bash 'set --' oracles, v2-r10 dual-baseline 7-conjunction replay & 11-module AST drift verifier",
  reqs: ("REQ-TOP-001", "REQ-VER-001", "REQ-VER-002"),
  modules: ("mod.verify_witness", "mod.verify_oracles", "mod.verify_replay"),
  deps: ("TODO-003",),
  status: "verified",
)
