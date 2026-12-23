#import "../lib/schema.typ": delta

= Rolling Revision Log

// Record spec/scope/tradeoff/prune revisions with valid ISO 8601 basic UTC timestamps.

#delta(
  id: "DELTA-001",
  ts: "20261223T055017Z",
  targets: ("mod.shell_autofix", "mod.hook_pi_eval", "mod.pi_client", "mod.pi_gate", "mod.verify_replay"),
  kind: "amend",
  reason: "Aligned target module and probe paths with non-flat domain directory refactoring across src/, integrations/pi/codemode/src/, scripts/verify/, and tests/.",
  evidence: ("EV-CODE-001",),
)

#delta(
  id: "DELTA-002",
  ts: "20261223T061307Z",
  targets: ("GOAL-001", "GOAL-002", "ALGO-TS-ERASE-01", "ALGO-SH-AUTOFIX-01", "ALGO-REPLAY-VERIFY-01", "REQ-TS-001", "REQ-TS-002", "REQ-FIX-001", "REQ-FIX-002", "REQ-HOOK-001", "REQ-HOOK-002", "REQ-TOP-001", "REQ-VER-001"),
  kind: "amend",
  reason: "Applied independently verified review findings R1..R6: Phi_admit soundness (in-place sed, exact grep->rg flags, find excluded, single-pipeline E106 scope), equal-width ';' ASI guard + JS AST statement bijection + UTF-16/4-terminator precision, fail-closed HOOK_INTERNAL IPC (REQ-HOOK-002), split R_safety vs R_manual, reconciled 65-file 8,703-call bucket partition + B_admit lift + per-layer budgets, and drift-free 8-layer IPC topology with AST cohesion >= 0.55 check (REQ-TOP-001). Bumped probe-rev 1 -> 2 on REQ-TS-001, REQ-TS-002, REQ-FIX-001, REQ-FIX-002, REQ-HOOK-001, and REQ-VER-001.",
  evidence: ("EV-CODE-001", "EV-PROBE-003"),
)

#delta(
  id: "DELTA-003",
  ts: "20261223T082750Z",
  targets: ("GOAL-001", "GOAL-002", "EV-PROBE-002", "EV-PROBE-004", "ALGO-TS-ERASE-01", "ALGO-SH-AUTOFIX-01", "ALGO-REPLAY-VERIFY-01", "mod.ts_erasable", "mod.verify_oracles", "mod.verify_replay", "REQ-TS-001", "REQ-TS-002", "REQ-FIX-001", "REQ-FIX-002", "REQ-HOOK-001", "REQ-HOOK-002", "REQ-HOOK-003", "REQ-TOP-001", "REQ-VER-001", "TODO-001", "TODO-002", "TODO-003", "TODO-004"),
  kind: "amend",
  reason: "Synced updated ebt-basic-goal kernel (lib/{schema,graph,rvtm,checks}.typ) enforcing fv > live > regression > point with mandatory live for binary: true and mandatory fv (Z3 SMT) for formula: true. Resolved all verified DELTA-002 v2 audit findings: R1a/b/c (live lstatSync+realpathSync regular-file sed -i s///g, no symlink/hardlink/non-global, literal/fixed grep->rg rejecting -E -o 'a|aa'), R2 (runtime-statement (SyntaxKind, start) + surviving runtime leaf-token (SyntaxKind, start, end) bijection), R3a/b (standalone foreground root Pipeline E106 + POSIX rightmost non-zero stage exit law), R4 (split parser/server REQ-HOOK-002 vs client/gate REQ-HOOK-003 covering malformed '{'), R5 (pre-committed frozen manifest scratch/frozen-baseline-manifest.json sha256=88110c30... |B_admit|=332 = 199 bash + 133 codemode, reconciled 23,653 calls & 761 gap, 3-ratio lift report, 4-tuple lstat wording), and R6 (unified Ce <= 3, cohesion >= 0.60, scatter <= 2, collapsed V_spec import/type-import equality + full-repo acyclicity). Bumped probe-rev 2->3 on REQ-TS-001/002, REQ-FIX-001/002, REQ-HOOK-001, REQ-VER-001; 1->2 on REQ-HOOK-002, REQ-TOP-001; added REQ-HOOK-003 (rev 1).",
  evidence: ("EV-CODE-001", "EV-PROBE-003", "EV-PROBE-004"),
)

#delta(
  id: "DELTA-004",
  ts: "20261223T085559Z",
  targets: ("GOAL-001", "GOAL-002", "EV-CODE-001", "EV-PROBE-005", "ALGO-TS-ERASE-01", "ALGO-SH-AUTOFIX-01", "ALGO-REPLAY-VERIFY-01", "mod.verify_fv", "mod.ts_erasable", "mod.autofix_admit", "mod.verify_oracles", "mod.verify_replay", "REQ-TS-001", "REQ-TS-002", "REQ-FIX-001", "REQ-FIX-002", "REQ-FV-001", "REQ-TOP-001", "REQ-VER-001", "TODO-001", "TODO-002", "TODO-004"),
  kind: "amend",
  reason: "Resolved all verified DELTA-003 v3 review findings: R1-1 (closed sed argv grammar rejecting -n/-e/-f/-r/-E/-ni/-i.bak), R1-2 (closed grep whitelist rejecting -c/-L/-s; live statSync regular-file + NUL/UTF-8 + -i ASCII checks; -j1 multi-file; explicit -a/-q case-sensitive stdin with trailing '-'), R2-1 (hazard-only ';' ASI guard preserving 'use strict' Directive Prologues + Directive Prologue equality gate), R2-2 (exact Pi 1.10.0 (async () => {${code}\\n}) wrapper, E_blank excluding NLTH-broken async <T>\\n(...) => and expr!\\n++/--, first-surviving-runtime-token alignment for abstract class A {}), Z3 FV fail-closed output verification (added L0 mod.verify_fv scripts/verify/pi/fv-z3.ts + REQ-FV-001 verifying Q>=1, --expect-unsat <Q>, empty stderr, and all lines == 'unsat'), and R5 v2-r4 frozen manifest (sha256=88864fe8..., knownInvalidJsonLines=1 [sessions[50]#L4914, 1270 NUL bytes], dual-index callUid :g<gated>:r<raw>, |B_admit|=54 = 47 bash + 7 codemode [53 E106 + 1 W203], excluded=8,649, >=95% = >=52/54). Bumped probe-rev 3->4 on REQ-TS-001/002, REQ-FIX-001/002, REQ-VER-001; 2->3 on REQ-TOP-001; added REQ-FV-001 (rev 1).",
  evidence: ("EV-CODE-001", "EV-PROBE-004", "EV-PROBE-005"),
)

#delta(
  id: "DELTA-005",
  ts: "20261223T091003Z",
  targets: ("GOAL-001", "GOAL-002", "EV-PAPER-001", "EV-PAPER-002", "EV-PROBE-006", "ALGO-TS-ERASE-01", "ALGO-SH-AUTOFIX-01", "ALGO-REPLAY-VERIFY-01", "mod.ts_erasable", "mod.autofix_admit", "mod.verify_oracles", "mod.verify_replay", "REQ-TS-001", "REQ-TS-002", "REQ-FIX-001", "REQ-VER-001", "TODO-000", "TODO-001", "TODO-002", "TODO-004"),
  kind: "amend",
  reason: "Resolved all verified DELTA-004 v4 review findings: R2 (full recursive runtime AST tree isomorphism verifyRuntimeAstBijection retaining ParenthesizedExpression and operator parent-child hierarchy, rejecting unparenthesized precedence-reassociating 1 + 2 as number * 3 / satisfies rather than returning 7, and accepting (1 + 2) as number * 3 -> 9), R1 (always emit rg --no-config --encoding=none preserving UTF-8 BOM 7 bytes and disabling UTF-16LE/BE BOM auto-transcoding on files and stdin; exclude egrep/fgrep stderr-warning aliases and empty/multiline patterns), R3 (exclude $_/${_...}/PIPESTATUS/BASHOPTS/BASH_COMMAND special-parameter observers and trap/history/fc/caller/declare/typeset/local/export/readonly heads from E106 autofix), TODO prerequisite ordering (extracted root TODO-000 for mod.verify_fv + REQ-FV-001 before TODO-001..TODO-004), and v2-r5 frozen manifest (sha256=4bec93fe..., disaggregated per-family >=95% lift gates E106 >= 51/53 AND W203 = 1/1 = 100%). Bumped probe-rev 4->5 on REQ-TS-001, REQ-TS-002, REQ-FIX-001, and REQ-VER-001.",
  evidence: ("EV-CODE-001", "EV-PROBE-005", "EV-PROBE-006"),
)

#delta(
  id: "DELTA-006",
  ts: "20261223T093447Z",
  targets: ("GOAL-001", "GOAL-002", "EV-PAPER-001", "EV-PAPER-002", "EV-PROBE-007", "ALGO-TS-ERASE-01", "ALGO-SH-AUTOFIX-01", "ALGO-REPLAY-VERIFY-01", "mod.ts_erasable", "mod.autofix_admit", "mod.verify_oracles", "mod.verify_replay", "REQ-TS-001", "REQ-FIX-001", "REQ-VER-001", "TODO-001", "TODO-002", "TODO-004"),
  kind: "amend",
  reason: "Resolved all verified DELTA-005 v5 review findings plus exhaustive 10,416-combo 2^11 grep/rg sweep and full GNU Bash 5.3 declare -p variable diff: (1) W203 grep: excluded -w/--word-regexp (Unicode combining-mark U+0301 boundary diff), -o+-v, pairwise conflicting matchers/modes (-F+-E/-G, {-q,-l,-o}), stdin+-H/-l ((standard input) vs <stdin>), mixed [file,'-'], '-' file prefixes, and -q-only NUL file waiver (10,416 remaining combos verified with 0 diffs); (2) E106: excluded BASH_EXECUTION_STRING, BASH_ARGV, BASH_ARGC, compgen/env/printenv, and live exported SHELLOPTS (covering all 4 Bash 5.3 declare -p state diffs); (3) TS: made cross-statement/cross-member boundary (S_prev != S_next) a hard necessary condition for ';' insertion (0 intra-statement ';', accepting const n: number = 1 and return (1 + 2) as number * 3) and explicitly excluded Function.prototype.toString()/stack source-whitespace reflection; (4) v2-r6 manifest (sha256=566da54c...) with formal 6-conjunction S_verified numerator definition and unmutated-allow W203 negative test. Bumped probe-rev 5->6 on REQ-TS-001, REQ-FIX-001, and REQ-VER-001.",
  evidence: ("EV-PAPER-001", "EV-PAPER-002", "EV-PROBE-007"),
)

#delta(
  id: "DELTA-007",
  ts: "20261223T102100Z",
  targets: ("GOAL-002", "EV-PROBE-007", "EV-PROBE-008", "ALGO-SH-AUTOFIX-01", "ALGO-REPLAY-VERIFY-01", "mod.autofix_admit", "mod.verify_oracles", "mod.verify_replay", "REQ-FIX-001", "REQ-VER-001", "TODO-002", "TODO-004"),
  kind: "amend",
  reason: "Resolved both DELTA-006 v6 review findings plus proactive pipeline-EPIPE, inclusive-SourceSpan, and append-safe session snapshot hardening: (1) P1 W203 stdin & multi-command context: reproduced '{ grep -q foo; wc -c; } < notes.txt' shared-FD pre-read seek drift (101700 vs 191812, 90,112-byte diff), 'grep -q foo; printf \"%s\\n\" \"$_\"' downstream $_ mutation ('foo' vs '-'), and exclusive pipeline 'python3 ... | grep -q foo' BrokenPipeError stderr diff -> deferred ALL W203 stdin/pipeline/compound grep->rg auto-rewrites, restricted both W203 sed->sd and grep->rg strictly to standalone foreground non-negated root SimpleCommands on >= 1 explicit regular files with 0 redirects, applied global special-parameter observer exclusion across both E106 and W203, added all 3 whole-command counterexamples to negative rejection fixtures, and enforced 100% 7-conjunction + 4-tuple pass across >= 12 live explicit-file W203 fixtures; (2) P2 replay patch-preservation witness: added Conjunction (vii) verifyAuthorizedRewritePreservation (1-based inclusive SourceSpan [L[startLine-1]+startCol-1, L[endLine-1]+endCol), exact 'set -o pipefail; ' + rawCmd for E106, canonical root-SimpleCommand argv mapping + byte-identical prefix/suffix for W203, and 100% outer-slice/cm-allow-offset/call-order preservation for codemode) plus 3 mandatory fault-injection negative tests (':' command-drop, wrong-arg W203, moved cm-allow / dropped outer tools.read); (3) generated Git-trackable v2-r7 manifest (sha256=5d90ac89..., byteLength-pinned 65-session prefix snapshots, |B_admit|=53 pure_e106, 53/53 passing Conjunction vii) while archiving v2-r6 (sha256=566da54c..., 54->53 coverage delta isolating ...01a1e6f7...jsonl#L1533:g0:r0). Bumped probe-rev 6->7 on REQ-FIX-001 and REQ-VER-001.",
  evidence: ("EV-PAPER-002", "EV-PROBE-007", "EV-PROBE-008"),
)

#delta(
  id: "DELTA-008",
  ts: "20261223T110300Z",
  targets: ("GOAL-001", "GOAL-002", "EV-PROBE-008", "EV-PROBE-009", "ALGO-TS-ERASE-01", "ALGO-SH-AUTOFIX-01", "ALGO-REPLAY-VERIFY-01", "mod.ts_erasable", "mod.pi_client", "mod.autofix_admit", "mod.pi_gate", "mod.verify_oracles", "mod.verify_replay", "REQ-TS-001", "REQ-TS-002", "REQ-FIX-001", "REQ-HOOK-001", "REQ-HOOK-003", "REQ-TOP-001", "REQ-VER-001", "TODO-001", "TODO-002", "TODO-003", "TODO-004"),
  kind: "amend",
  reason: "Resolved all 3 DELTA-007 v7 review findings plus 6 proactive full-codebase red-team discoveries across shell lexing, TypeScript TS1294, QuickJS 3.6.2, TTY parity, and IPC desynchronization: (1) v7 P1-1 & proactive glob/brace/tilde wrong-file writes: reproduced sed $'\\x61.txt' (a.txt vs x61.txt), grep $'\\x66oo' (exit 0->1), and unquoted sed ?.txt ({a.txt, ?.txt}); restricted W203 to single-line CR/LF/NUL-free commands matching the Closed 3-Form Raw-Lexeme Grammar (Form A /^[A-Za-z0-9_./:=+-]+$/, Form B /^'[^'\\r\\n\\0]*'$/, Form C /^\"[^\"\\\\$`\\r\\n\\0]*\"$/), emitted via tilde-safe quoteLiteralShellArg, hardened foundation readDollarSingleQuoted ANSI-C decoding & E106 $'/$\"/CR/NUL/leading-# exclusions (0/53 E106 affected), and added TTY-safe rg '--color=never -n|-N'; (2) v7 P1-2 multi-line makeSpan comment swallowing: reproduced 'sed -i s/foo/bar/g no\\\\\\ntes.txt # KEEP-THIS-COMMENT' endCol 7->22 mutating notes.txtMMENT; fixed multi-line makeSpan/nodeToSpan (clamp endCol only when endLine == startLine), required 0-based UTF-16 [startOffset, endOffset) comment-disjoint W203 bounds + post-splice re-parse + single-line '# KEEP-THIS-COMMENT' positive & multi-line negative fixtures; (3) zero-shared-parser Conjunction (vii): banned src/frontends/shell/** imports from mod.verify_oracles (REQ-TOP-001), added /bin/bash ground-truth argv oracle in Layer 3, and expanded fault-injection tests to 5; (4) proactive TS1294 & QuickJS 3.6.2 alignment: rejected <T>x (TS1294), all @decorators, class accessor, and arrow return-type NLTH '(x: number):\\n number => x + 1' while permitting declare enum/namespace & uninstantiated namespace; (5) proactive IPC non-hang: required < 1 ms flushPendingDeny + child reset on malformed/id-less server lines and exact active-key event.input mutation; (6) v7 P2 Git tracking: generated v2-r8 manifest (sha256=2f0674da...), archived v2-r7 (sha256=5d90ac89...) & v2-r6 (sha256=566da54c...), staged 20261223T053456Z-todo in Git index, and added git ls-files --error-unmatch gate. Bumped probe-rev on REQ-TS-001 (6->7), REQ-TS-002 (5->6), REQ-FIX-001 (7->8), REQ-HOOK-001 (3->4), REQ-HOOK-003 (1->2), REQ-TOP-001 (3->4), and REQ-VER-001 (7->8).",
  evidence: ("EV-CODE-001", "EV-PAPER-001", "EV-PROBE-008", "EV-PROBE-009"),
)

#delta(
  id: "DELTA-009",
  ts: "20261223T114900Z",
  targets: ("GOAL-001", "GOAL-002", "EV-PROBE-009", "EV-PROBE-010", "ALGO-TS-ERASE-01", "ALGO-SH-AUTOFIX-01", "ALGO-REPLAY-VERIFY-01", "L0", "L6", "L7", "mod.verify_witness", "mod.autofix_admit", "mod.verify_oracles", "mod.verify_replay", "REQ-TS-001", "REQ-FIX-001", "REQ-TOP-001", "REQ-VER-001", "REQ-VER-002", "TODO-001", "TODO-002", "TODO-004"),
  kind: "amend",
  reason: "Resolved all 4 DELTA-008 v8 review items and verified live on real Bun.Terminal PTY + pipe + TypeScript 5.9.3: (1) v8 P1 rg TTY heading/blank-line grouping: reproduced 16/24 PTY diffs without '--no-heading' ('a.txt\\nfoo\\nfoo1\\n\\nb.txt\\nfoo2\\n' vs 'a.txt:foo\\na.txt:foo1\\nb.txt:foo2\\n'); pinned '--no-heading' in both mod.autofix_admit and mod.verify_witness ('rg --no-config --encoding=none --color=never --no-heading'), verified 35/35 pipe+PTY exact byte-stream parity (0 diffs), added missing-'--no-heading' as 6th fault-injection test, and added REQ-VER-002 requiring dual-transport pipe+PTY full-byte-stream verification across >= 24 1-file/2-file flag combos; (2) v8 P2-1 Bash raw-lexeme argv oracle: specified exact 2-line script 'set -- <rawFixtureCmd>\\n(( $# > 0 )) && printf \"%s\\\\0\" \"$@\"' in verifyBashRawArgvOracle strictly on pre-audited operator-free static fixtures (never historical commands) so Bash parses raw lexemes directly without trailing '# KEEP-THIS-COMMENT' swallowing printf; (3) v8 P2-2 TS acceptance scope: formalized 4-criterion syntactic erasure acceptance (0 parseDiagnostics + TS1294 reject + QuickJS 3.6.2 limits + ts.transpileModule execution parity) while keeping positive Reference-Record/declare-enum/namespace cases and logging non-TS1294 contextual/semantic tsc diagnostics (TS1184/TS1235/TS2703/TS2304) separately; (4) v8 transitive dependency boundary: extracted Conjunction-7 witness into pure leaf L0 module mod.verify_witness (scripts/verify/pi/rewrite-witness.ts, Ce = 0, 0 direct or transitive imports from src/** or integrations/**) while L6 mod.verify_oracles calls mod.shell_autofix and L7 mod.verify_replay orchestrates both; generated & Git-staged v2-r9 manifest (sha256=d9560ad7...) alongside archived v2-r8/v2-r7/v2-r6. Bumped probe-rev on REQ-TS-001 (7->8), REQ-FIX-001 (8->9), REQ-TOP-001 (4->5), REQ-VER-001 (8->9), and added REQ-VER-002 (rev 1).",
  evidence: ("EV-PAPER-001", "EV-PROBE-009", "EV-PROBE-010"),
)

#delta(
  id: "DELTA-010",
  ts: "20261223T123000Z",
  targets: ("GOAL-001", "GOAL-002", "EV-PROBE-010", "EV-PROBE-011", "ALGO-TS-ERASE-01", "ALGO-SH-AUTOFIX-01", "ALGO-REPLAY-VERIFY-01", "L7", "mod.pi_client", "mod.verify_witness", "mod.autofix_admit", "mod.shell_autofix", "mod.hook_pi_eval", "mod.pi_gate", "mod.verify_oracles", "mod.verify_replay", "REQ-TS-001", "REQ-FIX-001", "REQ-FIX-002", "REQ-HOOK-001", "REQ-HOOK-002", "REQ-HOOK-003", "REQ-FV-001", "REQ-VER-001", "REQ-VER-002", "TODO-000", "TODO-001", "TODO-002", "TODO-003", "TODO-004"),
  kind: "amend",
  reason: "Closed 100% of Consolidated Review items A..H across worktree, frozen manifests, and specification: (A) classified strictly from pre-truncation Verdict.diagnostics (banning 8-item formatBlockedJsonl truncation) and reconciled BOTH Frozen HEAD 075da2a (targetPool=8,703) and Active position-aware hygiene (targetPool=8,697, 8 head->allow, 2 safety->active, 6 mixed->pure_w203, 53/53 admitted E106 intact, denominator shrink forbidden) in Git-tracked v2-r10 manifest (sha256=f54527fa...); (B) fixed position-aware isPureToolInfoQuery in src/rules/shell/hygiene.ts (catching 'node missing.js --help | tail -1' & 'rustc missing.rs --print cfg') and separated REQ-VER-002 exit-code laws (W203 exact 4-tuple vs E106 3-tuple + POSIX rightmost non-zero stage exit including multi-stage simultaneous failures); (C1 & C2) deferred codemode file-state W203 to execution-time Layer-2 bash (preventing intra-script tools.write/mv/symlink/cwd TOCTOU), added sd write-target extraction in src/rules/shell/boundary.ts, and required fail-closed async roCache; (D) replaced '/^(tr|az)\\b/i' with POSIX LC_ALL>LC_CTYPE>LANG primary-subtag [_.-@] parsing rejecting tr_TR.UTF-8/az_AZ.UTF-8/non-UTF8; (E) specified full request/per-process-generation IPC cleanup, transactional single-key writeback (CommandLine net-gate/router coverage), and policy.autofix defaults (CLI='off' preserving selftests, Pi extension='on'); (F) unified nested ts.transpileModule(W, { compilerOptions: { target, module } }) (fixing class C { x: number } Object.hasOwn false->true); (G1 & G2) routed all live Layer-3 positive candidates through L6->L7->L0 7-conjunction witness + pre-committed expected strings, separated Input 3-Form from Output escaped-apostrophe literal re-tokenization, added 7th all-W203-unchanged fault-injection test, named all 15 Z3 queries + branch-hitting rlimit-unknown fixtures, unified <=1.0ms/<=50.0ms clocks & p50/p99 file-size tiers, and normalized snapshotSandboxTree; (H) fixed src/cli/selftest/runner.ts (463 LOC), verified full bun run check (87 pass, 0 fail), and added host capability preflight. Bumped probe-rev on REQ-TS-001 (8->9), REQ-FIX-001 (9->10), REQ-FIX-002 (4->5), REQ-HOOK-001 (4->5), REQ-HOOK-002 (2->3), REQ-HOOK-003 (2->3), REQ-FV-001 (1->2), REQ-VER-001 (9->10), REQ-VER-002 (1->2).",
  evidence: ("EV-CODE-001", "EV-CODE-002", "EV-PROBE-010", "EV-PROBE-011"),
)

#delta(
  id: "DELTA-011",
  ts: "20261223T150500Z",
  targets: ("GOAL-001", "GOAL-002", "EV-PROBE-012", "ALGO-REPLAY-VERIFY-01", "L7", "mod.autofix_admit", "mod.hook_pi_eval", "mod.verify_oracles", "mod.verify_replay", "REQ-TS-001", "REQ-TS-002", "REQ-FIX-001", "REQ-FIX-002", "REQ-HOOK-001", "REQ-HOOK-002", "REQ-HOOK-003", "REQ-TOP-001", "REQ-VER-001", "REQ-VER-002"),
  kind: "amend",
  reason: "Remediated all 15 Consolidated Review II findings (01..15) and bumped manifest to v2-r11 (sha256=20ef40bd..., archiving v2-r10 sha256=f54527fa...): full-commit 075da2a=8,585 vs active v2-r11=8,698 (9 out, 122 in, 5 within-target, activePartitionDigest=fe63f858..., 6 tracked manifests + sourceFileSha256); real bash -n/shfmt & QuickJS compile-only oracles for 53/53 historical + 40/40 live positive candidates via L0 mod.verify_witness; updated mod.verify_oracles dep mod.shell_autofix -> mod.hook_pi_eval and added evaluatePiCallDiagnostics / isStaticallyDeferrableW203; 2-tier TS erasure budgets (64 decls: 0.60/2.50 ms; 512 decls: 3.50/10.0 ms); Layer-1 <= 6.0 s / total <= 12.0 s budgets; --portable replay mode; separate-stderr sentinel PTY driver; dynamic/require/ImportTypeNode AST drift & unique-edge cohesion >= 0.60. Bumped probe-rev on REQ-TS-001 (9->10), REQ-TS-002 (6->7), REQ-FIX-001 (10->11), REQ-FIX-002 (5->6), REQ-HOOK-001 (5->6), REQ-HOOK-002 (3->4), REQ-HOOK-003 (3->4), REQ-TOP-001 (5->6), REQ-VER-001 (10->11), and REQ-VER-002 (2->3).",
  evidence: ("EV-CODE-001", "EV-CODE-002", "EV-PROBE-011", "EV-PROBE-012"),
)
