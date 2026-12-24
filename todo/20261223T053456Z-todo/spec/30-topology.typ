#import "../lib/schema.typ": layer, module

= Layered Architecture & Dual DAG Topology

#layer(
  id: "L0",
  rank: 0,
  name: "Foundation AST Erasure, IPC Transport, Pure Rewrite Witness & Z3 FV Gate",
  dir: "src/frontends/ts",
  responsibility: "Leaf foundations with zero in-process efferent module deps (Ce = 0): AST-isomorphic E_blank TS erasure, stdio NDJSON IPC client, pure zero-src-import Conjunction-7 rewrite-preservation witness (mod.verify_witness), and fail-closed Z3 SMT-LIB2 proof verifier (prerequisite TODO-000).",
)

#layer(
  id: "L1",
  rank: 1,
  name: "Combinatorially-Verified Closed-Grammar Admission Predicates",
  dir: "src/core/autofix",
  responsibility: "Pure per-command admission predicates (Phi_admit) scanning single-line CR/LF/NUL-free Closed 3-Form Raw-Lexemes directly by 0-based UTF-16 offset (rejecting $'...', $\"...\", multi-line \\<LF>, unquoted globs/braces/tildes/backslashes, comment-overlapping spans, and all stdin/compound grep), plus observer-free standalone foreground root pipeline E106 scope.",
)

#layer(
  id: "L2",
  rank: 2,
  name: "Disjoint Span Autofix Engine",
  dir: "src/core/autofix",
  responsibility: "Right-to-left non-overlapping 0-based UTF-16 character-offset patching (comment-disjoint, post-splice argv & comment re-parse verified, multi-line template-literal newline preserving), fixed-point re-check, and separate safety vs manual veto sets.",
)

#layer(
  id: "L3",
  rank: 3,
  name: "Pi Hook Payload Evaluator",
  dir: "src/cli/hooks/pi",
  responsibility: "In-process evaluation and fail-closed payload parsing of bash/codemode/write/edit hook payloads returning allow/deny verdicts and validated rewrites.",
)

#layer(
  id: "L4",
  rank: 4,
  name: "Fail-Closed Pi Hook NDJSON Server",
  dir: "src/cli/hooks/pi",
  responsibility: "Stdio NDJSON server wrapper converting any evaluation exception or malformed payload into fail-closed HOOK_INTERNAL denial (IPC boundary to L0 mod.pi_client).",
)

#layer(
  id: "L5",
  rank: 5,
  name: "Pi Extension Tool-Call Gate & Mutator",
  dir: "integrations/pi/codemode/src/gate",
  responsibility: "In-place event.input mutation only on validated allow+rewrite decisions, blocking immediately on client IPC faults.",
)

#layer(
  id: "L6",
  rank: 6,
  name: "Compiler Oracles, Bash set-- Argv, Dual Pipe+PTY Sandbox & Drift Verifier",
  dir: "scripts/verify/pi",
  responsibility: "Mandatory QuickJS/transpileModule + bash -n + shfmt oracles, pre-audited 2-line 'set --' /bin/bash raw-lexeme argv oracle, dual-transport (pipe + real Bun.Terminal PTY) --no-heading 4-tuple sandbox diffs, and 11-module AST-vs-Typst topology/cohesion drift checks.",
)

#layer(
  id: "L7",
  rank: 7,
  name: "Disaggregated Counterfactual Corpus Replay & Budget Runner",
  dir: "scripts/verify/pi",
  responsibility: "Git-tracked v2-r11 dual-baseline manifest verification (git ls-files --error-unmatch + pinned SHA-256 on all 6 manifests v2-r11 + v2-r10..v2-r6 + sourceFileSha256 + byteLength-pinned 65-session snapshots + full 22,892-call pre-truncation Verdict.diagnostics recomputation reconciling full-075da2a=8,585 vs Active=8,698 + activePartitionDigest + L6->L7->L0 7-conjunction S_verified on all 53 historical AND all 40 live positive candidates + real bash -n/shfmt & QuickJS compile-only oracles + 7 fault-injection gates + Layer-1 <= 6.0 s / total <= 12.0 s budgets).",
)

#module(
  id: "mod.ts_erasable",
  layer: "L0",
  path: "src/frontends/ts/erasable.ts",
  deps: (),
  fns: (
    (name: "wrapAsyncBody", deps: ()),
    (name: "collectErasableSpans", deps: ()),
    (name: "blankSpansWithAsiGuard", deps: ()),
    (name: "verifyRuntimeAstBijection", deps: ()),
    (name: "eraseCodemodeTypes", deps: ("wrapAsyncBody", "collectErasableSpans", "blankSpansWithAsiGuard", "verifyRuntimeAstBijection")),
  ),
  responsibility: "Erase E_blank TS subset (parseDiagnostics == empty; TS1294 & QuickJS 3.6.2 verified: rejecting <T>x, @decorators, accessor, runtime enum/namespace, arrow-return-NLTH (x):\\n T =>, and precedence-flipping assertions) inside Pi's (async () => {${code}\\n}) wrapper preserving UTF-16 length, 4 terminators, // @options:, inter-statement-only ';', 'use strict', Reference Records, and recursive runtime AST isomorphism.",
)

#module(
  id: "mod.pi_client",
  layer: "L0",
  path: "integrations/pi/codemode/src/gate/client.ts",
  deps: (),
  fns: (
    (name: "makeClientErrorDecision", deps: ()),
    (name: "parseWireDecision", deps: ("makeClientErrorDecision",)),
    (name: "handleLine", deps: ("parseWireDecision",)),
    (name: "flushPendingDeny", deps: ("makeClientErrorDecision",)),
    (name: "ensureRunning", deps: ("handleLine", "flushPendingDeny")),
    (name: "evaluate", deps: ("ensureRunning", "makeClientErrorDecision")),
  ),
  responsibility: "Fail-closed stdio NDJSON IPC client spawning cm hook pi --serve (0 in-process TS imports from server; per-ChildProcess-instance listener/timer cleanup so dead old child events never clear new requests; <= 1.0 ms in-process bad-line/missing-id/unknown-id/duplicate-id flushPendingDeny & <= 50.0 ms e2e spawn-fault denial).",
)

#module(
  id: "mod.verify_fv",
  layer: "L0",
  path: "scripts/verify/pi/fv-z3.ts",
  deps: (),
  fns: (
    (name: "countSmtCheckSatQueries", deps: ()),
    (name: "parseZ3CheckSatOutputs", deps: ()),
    (name: "verifyZ3UnsatProof", deps: ("countSmtCheckSatQueries", "parseZ3CheckSatOutputs")),
    (name: "runFvZ3Cli", deps: ("verifyZ3UnsatProof",)),
  ),
  responsibility: "Fail-closed Z3 4.16.0 SMT-LIB2 proof gate (root prerequisite TODO-000) verifying >= 1 lexed (check-sat) query, exact --expect-unsat <Q> count, exit 0, empty stderr, and every output line == 'unsat' (rejecting sat, unknown, 0-query, solver error, and extra output).",
)

#module(
  id: "mod.verify_witness",
  layer: "L0",
  path: "scripts/verify/pi/rewrite-witness.ts",
  deps: (),
  fns: (
    (name: "scanIndependentClosedW203", deps: ()),
    (name: "verifyIndependentBashWitness", deps: ("scanIndependentClosedW203",)),
    (name: "verifyIndependentCodemodeWitness", deps: ("verifyIndependentBashWitness",)),
    (name: "verifyAuthorizedRewritePreservation", deps: ("verifyIndependentBashWitness", "verifyIndependentCodemodeWitness")),
  ),
  responsibility: "Pure leaf Conjunction-7 patch-preservation witness (Ce = 0; imports ONLY typescript and node:*, with 0 direct or transitive imports from src/** or integrations/**) independently verifying exact 'set -o pipefail; ' + rawCmd E106 prefixing, Input Closed-3-Form -> Output POSIX literal-quote ('it'\\''s') [a, b) W203 reconstruction (requiring rg '--no-config --encoding=none --color=never --no-heading') + trailing-# preservation, and 100% outer-slice/cm-allow-offset/call-order preservation on codemode.",
)

#module(
  id: "mod.autofix_admit",
  layer: "L1",
  path: "src/core/autofix/admission.ts",
  deps: (),
  fns: (
    (name: "isAdmissibleSedInPlace", deps: ()),
    (name: "synthesizeAdmissibleRg", deps: ()),
    (name: "checkAdmissibleW203", deps: ("isAdmissibleSedInPlace", "synthesizeAdmissibleRg")),
    (name: "isStaticallyDeferrableW203", deps: ()),
    (name: "checkSinglePipelineE106Scope", deps: ()),
  ),
  responsibility: "Execution-time Layer-2 Closed-3-Form Raw-Lexeme single-line W203 scanner (0-based [startOffset, endOffset) comment-disjoint bounds; POSIX LC_ALL>LC_CTYPE>LANG primary-subtag Turkic tr/az & non-UTF8 filter; emitting pipe+PTY rg --no-config --encoding=none --color=never --no-heading -n|-N -H|-I -j1) + observer/ANSI-C/CR/NUL/leading-#-free standalone E106 scope.",
)

#module(
  id: "mod.shell_autofix",
  layer: "L2",
  path: "src/core/autofix/autofix.ts",
  deps: ("mod.ts_erasable", "mod.autofix_admit"),
  fns: (
    (name: "buildLineOffsetTable", deps: ()),
    (name: "collectDisjointShellPatches", deps: ("buildLineOffsetTable", "mod.autofix_admit::checkAdmissibleW203", "mod.autofix_admit::checkSinglePipelineE106Scope")),
    (name: "applyDisjointPatches", deps: ()),
    (name: "autofixShellCommand", deps: ("collectDisjointShellPatches", "applyDisjointPatches")),
    (name: "autofixCodemodeScript", deps: ("mod.ts_erasable::eraseCodemodeTypes", "autofixShellCommand", "buildLineOffsetTable", "applyDisjointPatches")),
  ),
  responsibility: "Single-step right-to-left disjoint 0-based UTF-16 span-patch engine deferring codemode file-state W203 to execution-time Layer-2 bash, re-tokenizing emitted W203 outputs via POSIX escaped-apostrophe literal rules, re-checking @RO (sed -i & sd) and R_safety/R_manual vetoes, and enforcing 1-step idempotence.",
)

#module(
  id: "mod.hook_pi_eval",
  layer: "L3",
  path: "src/cli/hooks/pi/evaluate.ts",
  deps: ("mod.shell_autofix",),
  fns: (
    (name: "parsePiHookPayload", deps: ()),
    (name: "evaluateBashHookPayload", deps: ("mod.shell_autofix::autofixShellCommand",)),
    (name: "evaluateCodemodeHookPayload", deps: ("mod.shell_autofix::autofixCodemodeScript",)),
    (name: "evaluateParsedPiPayload", deps: ("evaluateBashHookPayload", "evaluateCodemodeHookPayload")),
    (name: "evaluatePiCallDiagnostics", deps: ()),
    (name: "evaluatePiHookInput", deps: ("parsePiHookPayload", "evaluateParsedPiPayload")),
    (name: "evaluatePiHookInputAsync", deps: ("parsePiHookPayload", "evaluateParsedPiPayload")),
  ),
  responsibility: "Strict fail-closed schema & single-active-key validation of bash/codemode/write/edit/non-gated payloads (policy.autofix defaulting to 'off' on stateless CLI/selftest calls, fail-closed async roCache on cache misses, identical verdicts across single-shot and --serve).",
)

#module(
  id: "mod.hook_pi_server",
  layer: "L4",
  path: "src/cli/hooks/pi/server.ts",
  deps: ("mod.hook_pi_eval",),
  fns: (
    (name: "makeFailClosedDecision", deps: ()),
    (name: "evaluateLineFailClosed", deps: ("makeFailClosedDecision", "mod.hook_pi_eval::evaluatePiHookInputAsync")),
    (name: "runPiHook", deps: ("makeFailClosedDecision", "mod.hook_pi_eval::evaluatePiHookInput")),
    (name: "runPiHookServer", deps: ("evaluateLineFailClosed",)),
  ),
  responsibility: "Stdio NDJSON server process entrypoint converting any uncaught exception or malformed payload into fail-closed HOOK_INTERNAL denial (paired via IPC with L0 mod.pi_client).",
)

#module(
  id: "mod.pi_gate",
  layer: "L5",
  path: "integrations/pi/codemode/src/gate/handlers.ts",
  deps: ("mod.pi_client",),
  fns: (
    (name: "extractCodesFromReason", deps: ()),
    (name: "applyInPlaceMutation", deps: ()),
    (name: "createGateToolCallHandler", deps: ("extractCodesFromReason", "applyInPlaceMutation", "mod.pi_client::evaluate")),
    (name: "createGateToolResultHandler", deps: ()),
  ),
  responsibility: "Send explicit policy.autofix ('on' by default in Pi extension, 'off' under --cm-autofix off), enforce single active input key (command/cmd/CommandLine or code/script), and commit event.input + CodemodeExemptionTracker transactionally only after staged rewrite, @RO, offline-net (covering CommandLine), and PTY-route checks pass.",
)

#module(
  id: "mod.verify_oracles",
  layer: "L6",
  path: "scripts/verify/pi/autofix-oracles.ts",
  deps: ("mod.ts_erasable", "mod.hook_pi_eval", "mod.pi_gate"),
  fns: (
    (name: "snapshotSandboxTree", deps: ()),
    (name: "verifyBashRawArgvOracle", deps: ()),
    (name: "verifyQuickJsCompileOnly", deps: ()),
    (name: "verifyQuickJsErasableOracle", deps: ("mod.ts_erasable::eraseCodemodeTypes",)),
    (name: "verifyShellSyntaxOracles", deps: ()),
    (name: "verifyDifferentialSandboxPairs", deps: ("snapshotSandboxTree", "verifyBashRawArgvOracle", "mod.hook_pi_eval::evaluateParsedPiPayload", "mod.pi_gate::applyInPlaceMutation")),
    (name: "verifyTopologyAndCohesionDrift", deps: ()),
    (name: "runAllOraclesAndDiffs", deps: ("verifyQuickJsErasableOracle", "verifyShellSyntaxOracles", "verifyDifferentialSandboxPairs", "verifyTopologyAndCohesionDrift")),
  ),
  responsibility: "Run capability preflight, nested-compilerOptions ts.transpileModule vs QuickJS diffs + quantiles, bash -n + shfmt, 2-line 'set --' /bin/bash argv oracle, >= 32 negative (TOCTOU/Turkic/sd-@RO/positional-help) + dual-transport pipe & Bun.Terminal PTY differentials (returning full candidate tuples to L7 for L0 witness checks), and 11-module AST drift checks.",
)

#module(
  id: "mod.verify_replay",
  layer: "L7",
  path: "scripts/verify/pi/autofix-replay.ts",
  deps: ("mod.verify_witness", "mod.hook_pi_eval", "mod.verify_oracles"),
  fns: (
    (name: "classifyErrorCodes", deps: ()),
    (name: "verifyPartitionSnapshot", deps: ()),
    (name: "loadAndVerifyFrozenManifest", deps: ()),
    (name: "partitionBaselineCorpus", deps: ("loadAndVerifyFrozenManifest", "classifyErrorCodes", "verifyPartitionSnapshot", "mod.hook_pi_eval::evaluatePiCallDiagnostics")),
    (name: "replayCorpusCounterfactual", deps: ("partitionBaselineCorpus", "mod.hook_pi_eval::evaluateParsedPiPayload", "mod.verify_oracles::verifyShellSyntaxOracles", "mod.verify_oracles::verifyQuickJsCompileOnly", "mod.verify_witness::verifyAuthorizedRewritePreservation")),
    (name: "assertReplayAndTimingGates", deps: ()),
    (name: "formatReplayReport", deps: ()),
    (name: "runAutofixVerificationSuite", deps: ("loadAndVerifyFrozenManifest", "partitionBaselineCorpus", "replayCorpusCounterfactual", "assertReplayAndTimingGates", "formatReplayReport", "mod.verify_oracles::runAllOraclesAndDiffs")),
  ),
  responsibility: "Orchestrate pure-leaf L0 mod.verify_witness across BOTH all 53 historical replay candidates (real bash -n/shfmt & QuickJS compile-only oracles) AND all 40 live Layer-3 positive candidates returned by L6 mod.verify_oracles against Git-tracked v2-r11 dual-baseline manifest (full-075da2a=8,585 vs Active=8,698 recomputed across all 22,892 calls with activePartitionDigest), enforcing >= 95% lift (>= 51/53), 7 fault-injection tests (including batch all-W203-unchanged), and Layer-1 <= 6.0 s / total <= 12.0 s budgets.",
)
