#import "../lib/schema.typ": evidence

= 4-Source Evidence Intake

#evidence(
  id: "EV-CODE-001",
  kind: "code",
  goals: ("GOAL-001", "GOAL-002"),
  source: "Pi Codemode 1.10.0 dist/source.js:78-97 & dist/runtime/vm.js:274 + docs/extensions.md:981-988 + src/cli/hooks/pi/{evaluate,server}.ts + integrations/pi/codemode/src/gate/client.ts",
  summary: "Pi tool_call handlers support in-place mutation of event.input (command/code) prior to execution; parseCodemodeSource splits line-1 // @options: keeping the leading LF on code = input.slice(newline), and vm.js:274 evaluates vm.evalCode('(async () => {' + data.code + '\\n})', 'codemode.js') (exact 14-UTF-16-unit line-1 prefix); CmPiClient and evaluate.ts (parsePiHookPayload/evaluatePiHookInput/evaluatePiHookInputAsync) currently fail open to allow on missing binary, child exit, malformed JSON ('{'), malformed response, or server exception.",
  metrics: (max_file_loc: 500, quickjs_heap_mib: 256, quickjs_stack_kib: 512, rpc_timeout_ms: 10000, pi_wrapper_prefix_utf16: 14),
)

#evidence(
  id: "EV-CODE-002",
  kind: "code",
  goals: ("GOAL-002",),
  source: "src/rules/tool-priority/parse-ops.ts:204-206, src/rules/tool-priority/evaluate.ts:121-141, scripts/verify/declarations/w203.ts:130-131",
  summary: "parseSedCommand currently discards -i/--in-place without preserving in-place state, and buildFixCommand injects -n by default for grep->rg; verify-declarations/w203.ts compared grep -n -F against the fix generated from grep -F, proving diagnostic hints cannot be blindly reused as silent rewrites without mod.autofix_admit.",
  metrics: (verified_w203_fixture_pairs: 9, safety_redline_codes: 12, max_unwrap_depth: 8),
)

#evidence(
  id: "EV-PAPER-001",
  kind: "paper",
  goals: ("GOAL-001",),
  source: "TypeScript 5.8 --erasableSyntaxOnly Specification, ECMA-262 Sec. 12.3/12.9/11.2.1/13.15/20.2.3.5 (Line Terminators, ASI, Directive Prologues, Operator Precedence & Function.prototype.toString), & TC39 Type Annotations Proposal",
  summary: "Erasable TS preserves runtime semantics (modulo Function.prototype.toString() source-text slice formatting, ECMA-262 Sec. 20.2.3.5) iff: (1) Directive Prologues ('use strict') remain leading string ExpressionStatements, (2) equal-width ';' guards are inserted ONLY across distinct consecutive statement/member boundaries (never intra-statement), (3) [no LineTerminator here] productions stay unbroken, and (4) erasing type assertions preserves full recursive operator parent-child AST structure.",
  metrics: (utf16_offset_drift: 0, line_terminator_count: 4, runtime_helpers_emitted: 0),
)

#evidence(
  id: "EV-PAPER-002",
  kind: "paper",
  goals: ("GOAL-002",),
  source: "IEEE Std 1003.1-2024 (POSIX.1-2024) Shell Command Language Sec. 2.5.2/2.9.2 & GNU Bash 5.3 Manual (set -o pipefail, BASH_EXECUTION_STRING, $_, PIPESTATUS, SHELLOPTS)",
  summary: "Exhaustive declare -p + special-parameter diff of GNU Bash 5.3 confirms that prepending set -o pipefail; inside bash -c alters exactly 4 shell state bindings: BASH_EXECUTION_STRING, SHELLOPTS, _, and PIPESTATUS (plus _ envp ordering). Scoping E106 autofix to standalone foreground non-negated Pipeline roots with 0 references to those variables or env-dumping/option builtins preserves all observable expansions; expected exit becomes rightmost non-zero stage exit.",
  metrics: (bash_state_diff_vars: 4, default_masked_upstream_exit: 0, pipefail_propagated: 1, max_admitted_pipelines: 1),
)

#evidence(
  id: "EV-PROBE-001",
  kind: "probe",
  goals: ("GOAL-001",),
  source: "Host live probe on quickjs-wasi@3.6.2 + Node v26.15.0 LTS (Lithium) + typescript@5.9.3 (300 real Pi codemode scripts)",
  summary: "QuickJS passes 100% of ES2025 + Stage-3 using features natively but fails 100% of TS type syntax (242 historical codemode SyntaxError toolResults); Node 26 stripTypeScriptTypes rejects mode=transform and emits ExperimentalWarning on stderr; ts.createSourceFile parses wrapped codemode scripts in p50=12 us, p99=827 us.",
  metrics: (es2025_pass_pct: 100, raw_ts_pass_pct: 0, historical_syntax_errors: 242, ts_parse_p50_us: 12, ts_parse_p99_us: 827),
)

#evidence(
  id: "EV-PROBE-002",
  kind: "probe",
  goals: ("GOAL-002",),
  source: "Reconciled exhaustive corpus partition across 65 local Pi session JSONLs (23,653 total gated calls) & /usr/bin/shfmt v3.14.1 benchmark",
  summary: "All 23,653 gated tool calls reconciled: bash=13,505 (13,501 valid string + 4 empty/non-string; 6,857 allow + 6,648 block = 2,355 pure E106 + 2,477 pure W203 + 507 mixed E106+W203 + 1,018 safety + 289 W204 + 2 E2xx); codemode=9,404 (9,391 valid string + 13 empty/non-string; 5,398 allow + 4,006 block = 1,433 pure E106 + 1,621 pure W203 + 310 mixed E106+W203 + 406 safety + 234 W204 + 2 E2xx); write=431 (429 valid + 2 empty/non-string, @RO path-only); edit=313 (311 valid + 2 empty/non-string, @RO path-only). Gap 23,653 - 22,892 = 761 (431 + 313 + 4 + 13). Target pool {E106, W203}-only = 8,703 (3,788 + 4,098 + 817); shfmt spawns in ~1.19 ms/call.",
  metrics: (pi_files: 65, total_calls: 23653, gap_non_bash_cm_or_empty: 761, bash_total: 13505, cm_total: 9404, write_total: 431, edit_total: 313, total_e106_w203_only: 8703, shfmt_spawn_ms: 1.19),
)

#evidence(
  id: "EV-PROBE-003",
  kind: "probe",
  goals: ("GOAL-001", "GOAL-002"),
  source: "Independent adversarial counterexample verification of Round-1 review findings R1..R6 on live workspace (HEAD 075da2a)",
  summary: "Verified R1 (sed notes.txt > out.txt -> sd mutates notes.txt to bar and empties out.txt; grep foo -> rg -n prepends 1:), R2 (space-only interface erasure flips return value 1 -> 2 and semicolon-less as/satisfies merges next-line call/index; equal-width ; restores 1; CJK UTF-8 shrinks 42 -> 35 bytes while UTF-16 length stays invariant), R3 (global pipefail on false | cat && printf ok; node -e 0 | tail -1 drops stdout ok), and R4 (CmPiClient(/usr/bin/false) and CmPiClient(null) currently fail open with allow on sleep 1; W204 soft-exempts under soft and denies under strict).",
  metrics: (r1_stream_sed_pct: 89.3, r2_ts_expected: 1, r2_naive_actual: 2, r4_fail_open_paths: 4),
)

#evidence(
  id: "EV-PROBE-004",
  kind: "probe",
  goals: ("GOAL-001", "GOAL-002"),
  source: "Independent verification of Round-2 DELTA-002 audit findings (R1..R6)",
  summary: "Confirmed all v2 real errors: R1a (symlink notes.txt -> target: GNU sed -i replaces symlink with regular file leaving target='foo', whereas sd -F keeps symlink and overwrites target='bar'), R1b (sed -i 's/foo/bar/' without g gives 'bar foo' vs sd 'bar bar'), R1c (grep -E -o 'a|aa' prints 'aa' vs rg -N -I -o 'a|aa' prints 'a\\na'), R2 (;-guarded interface shifts VariableStatement span [37,55)->[37,57) and return n! shifts [39,48)->[39,47)), R3a (shopt -qo pipefail && printf on; node -e '0' | tail -1 flips stdout '' -> 'on'; SHELLOPTS leaks pipefail into child bash), R3b (node -e 'process.exit(7)' | tail -1 exits 0 -> 7), and R4 (evaluate.ts parsePiHookPayload on '{' returns allow).",
  metrics: (r3b_exit_before: 0, r3b_exit_after: 7, z3_available: true, lean_available: true),
)

#evidence(
  id: "EV-PROBE-005",
  kind: "probe",
  goals: ("GOAL-001", "GOAL-002"),
  source: "Independent verification of Round-3 DELTA-003 audit findings + proactive grep/rg & Node 26 probes",
  summary: "Confirmed all v3 errors: R1-1 (sed -n -i 's/foo/bar/g' notes.txt truncates file to '' vs sd -F 'bar\\n'), R1-2 (grep -F foo sample exits 2 'Is a directory' on stderr vs rg -N -I -F exits 0 'foo'; NUL 'foo\\0foo\\n' & invalid-UTF8 0xff write binary warning to stderr in grep vs stdout in rg; grep -c prints '0\\n' vs rg -c ''; grep -L vs rg --files-without-match flips exit 0<->1; rg < /dev/null without explicit '-' searches '.' exit 0 vs 1; multi-file rg needs -j1), R2-1 (leading ';' terminates 'use strict' Directive Prologue flipping probe() true->false), R2-2 (async <T>\\n(x: T) => x produces JS parseDiag=1 when newline preserved; abstract class A {} shifts getStart 26->35), and Z3 4.16.0 exits 0 on unsat/sat/unknown/0-query.",
  metrics: (known_invalid_jsonl_lines: 1, z3_version: "4.16.0"),
)

#evidence(
  id: "EV-PROBE-006",
  kind: "probe",
  goals: ("GOAL-001", "GOAL-002"),
  source: "Independent verification of Round-4 DELTA-004 audit findings + proactive BOM/pattern/sd probes",
  summary: "Confirmed all v4 errors: R2 (return 1 + 2 as number * 3 and satisfies return 9 under tsc vs 7 under space-blanking; recursive runtime AST tree isomorphism rejects both and accepts return (1 + 2) as number * 3 returning 9), R1 (rg --no-config --encoding=none restores exact 7-byte UTF-8 BOM & exit-1 UTF-16LE BOM stdin parity; egrep/fgrep emit obsolescence warnings on stderr; grep -o -F '' diverges; sd -F -- matches sed -i across 0755/0444/empty-to/no-newline/BOM/0xff/NUL), and R3 (set -o pipefail; mutates \"$_\" and \"${PIPESTATUS[0]-unset}\").",
  metrics: (ts_unparen_expected: 9, ts_unparen_blanked: 7, rg_enc_none_bom_bytes: 7),
)

#evidence(
  id: "EV-PROBE-007",
  kind: "probe",
  goals: ("GOAL-001", "GOAL-002"),
  source: "Independent verification of Round-5 DELTA-005 audit findings + 10,416-combo 2^11 grep/rg power-set sweep + Bash 5.3 full declare -p diff + v2-r6 manifest",
  summary: "Confirmed all v5 errors & ran exhaustive sweeps: (1) W203 grep combos: grep -F -w foo on 'foo\\u0301\\n' exits 0 vs rg 1; grep -F -o -v outputs '' vs rg 'bar\\n'; stdin grep -F -a -H/-l prints '(standard input)' vs rg '<stdin>'; proactive 2^11 sweep ALSO exposed grep -F -E exit-2 conflicting matchers and -x/-v -q (without -a) on NUL files ('bar\\0foo\\n' exit 0 vs 1); after excluding -w, -o+-v, conflicting -F+-E/{-q,-l,-o}, stdin+-H/-l, and -q-only NUL files, all 10,416 remaining single-command flagxinput combinations pass with 0 diffs! (2) Full Bash 5.3 declare -p diff proves ONLY BASH_EXECUTION_STRING, SHELLOPTS, _, and PIPESTATUS change under set -o pipefail;. (3) Cross-statement-only ';' guard accepts return (1 + 2) as number * 3 (9) and const n: number = 1 (1); fn.toString() whitespace exclusion documented. (4) Archived v2-r6 manifest (sha256=566da54c4566b35acef8119d44000e0896ccab8fd59338f20c66ca61e4782385, |B_admit|=54 = 53 pure_e106 + 1 pure_w203).",
  metrics: (powerset_grep_combos_tested: 10416, powerset_grep_diffs: 0, bash_diff_vars_total: 4, manifest_admitted_e106: 53, manifest_admitted_w203: 1),
)

#evidence(
  id: "EV-PROBE-008",
  kind: "probe",
  goals: ("GOAL-002",),
  source: "Independent verification of Round-6 DELTA-006 audit findings (W203 shared/pipeline stdin & Conjunction-vii AST patch preservation) + proactive EPIPE/SourceSpan/snapshot probes + archived v2-r7 manifest",
  summary: "Confirmed all v6 findings & 2 proactive discoveries: (1) W203 stdin & multi-command context: on 200,004-byte notes.txt ('foo\\n'+'x\\n'*100000), '{ grep -q foo; wc -c; } < notes.txt' prints 101700 whereas '{ rg --no-config --encoding=none -q -- foo -; wc -c; } < notes.txt' prints 191812 (90,112-byte shared-FD pre-read diff); 'grep -q foo; printf \"%s\\n\" \"$_\"' prints 'foo' vs '-' under rg trailing '-'; and exclusive pipeline 'python3 -c \"print(\\\"foo\\\\n\\\" + \\\"x\\\\n\\\"*40000)\" | grep -q foo' has empty stderr vs rg -q 'BrokenPipeError: [Errno 32] Broken pipe' on stderr -> deferred ALL W203 stdin/non-root-simple grep rewrites. (2) Replay preservation witness: replacing 'node -e \"process.exit(7)\" | tail -1' with ':' satisfied Conjunctions (i)-(vi) while dropping the pipeline (exit 7 -> 0); added Conjunction (vii) verifyAuthorizedRewritePreservation. (3) Archived v2-r7 manifest (sha256=5d90ac8985f1cd1360343bc8f46375c63a90574e516ef44c741d0e466de52ff2, |B_admit|=53 pure_e106, excluded=8,650, byteLength-pinned 65-session snapshots).",
  metrics: (shared_stdin_grep_wc_bytes: 101700, shared_stdin_rg_wc_bytes: 191812, shared_stdin_diff_bytes: 90112, v2_r7_admitted_e106: 53, v2_r7_witness_pass: 53, fault_injections_rejected: 3),
)

#evidence(
  id: "EV-PROBE-009",
  kind: "probe",
  goals: ("GOAL-001", "GOAL-002"),
  source: "Independent verification of Round-7 DELTA-007 audit findings (quotes.ts ANSI-C $'...' & cursor.ts multi-line makeSpan) + full-codebase red-team audit across typescript@5.9.3 TS1294, quickjs-wasi@3.6.2, shell glob/brace/tilde, and CmPiClient IPC + archived v2-r8 manifest",
  summary: "Reproduced all v7 findings & 6 proactive codebase bugs: (1) quotes.ts:37-55 decoded $'\\x61.txt' to 'x61.txt' (dynamic=false), mutating x61.txt instead of a.txt on sed and flipping grep $'\\x66oo' exit 0->1; unquoted 'sed -i s/foo/bar/g ?.txt' similarly mutated both {a.txt, ?.txt} vs sd only ?.txt; evaluate.ts quoteShellArg left '~/...' unquoted. (2) cursor.ts:66 & ts/helpers.ts:27 ran Math.max(sc, ec) when endLine > startLine, turning 'sed -i s/foo/bar/g no\\\\\\ntes.txt # KEEP-THIS-COMMENT' endCol 7->22 and mutating notes.txtMMENT. (3) Audited all 53 historical E106 calls (0 $'...', 0 $\"...\", 0 cm-allow/cm-next, 0 leading #, 0 CR/NUL; child process.env diff = []). (4) typescript@5.9.3 TS1294 rejects '<number>1' while allowing declare enum/namespace & uninstantiated namespace, and TS parses '(x: number):\\n number => x + 1' with 0 parseDiagnostics; quickjs-wasi@3.6.2 rejects '@dec' & 'accessor' while returning 42 on (obj.get)(). (5) client.ts:95-104 silently returned on id-less lines causing a 10 s hang. (6) Archived Git-tracked v2-r8 manifest (sha256=2f0674da1cb59b39804ff319538738a119a113cfe5a3c6a9143e071b3bd04cdd).",
  metrics: (v7_multiline_bad_endcol: 22, v7_multiline_real_endcol: 7, e106_ansi_c_calls: 0, child_env_diffs: 0, qjs_paren_this_val: 42, ipc_desync_flush_ms_max: 1),
)

#evidence(
  id: "EV-PROBE-010",
  kind: "probe",
  goals: ("GOAL-001", "GOAL-002"),
  source: "Independent live Bun.Terminal PTY & pipe 35-combination grep/rg sweep + 2-line Bash 'set --' raw-lexeme argv probe + tsc --noEmit vs transpileModule diagnostic audit + transitive import DAG audit (DELTA-008 v8 findings)",
  summary: "Reproduced and closed all 4 Round-8 findings on live host: (1) Real PTY ('Bun.Terminal', TERM=xterm-256color, LC_ALL=C.UTF-8) 24-combo 1-file/2-file sweep plus 11 edge combos: without '--no-heading', rg produced 16/24 PTY diffs; adding '--no-heading' achieved 35/35 exact byte-for-byte parity on BOTH pipe (0/35) AND real PTY (0/35)! (2) 2-line Bash raw-lexeme argv oracle 'set -- <rawFixtureCmd>\\n(( $# > 0 )) && printf \"%s\\\\0\" \"$@\"' lets Bash parse raw tokens directly without trailing '# KEEP-THIS-COMMENT' swallowing printf. (3)Separated TS1294 vs non-TS1294 contextual/semantic tsc diagnostics (TS1184/TS1235/TS2703/TS2304). (4) Extracted pure L0 leaf mod.verify_witness (Ce=0, 0 src/** imports) and archived v2-r9 manifest (sha256=d9560ad7c3683ba1f2b00d2a88b8a2536e7367d723aa673555139823a5d16095).",
  metrics: (pty_diffs_without_no_heading: 16, pty_diffs_with_no_heading: 0, pipe_diffs_with_no_heading: 0, pty_pipe_combos_verified: 35, pure_witness_src_imports: 0),
)

#evidence(
  id: "EV-PROBE-011",
  kind: "probe",
  goals: ("GOAL-001", "GOAL-002"),
  source: "Consolidated Review A..H end-to-end live verification: dual-baseline 23,653-call pre-truncation reconciliation + positional E106 + sd @RO boundary + Turkic locale subtag + nested transpileModule compilerOptions + full bun run check (87 pass, 0 fail)",
  summary: "Independently reproduced and closed all Consolidated Review items A..H: (A & B) Pre-truncation Verdict.diagnostics reconciliation across all 23,653 calls proved formatBlockedJsonl truncation distorted 8,685->8,684 and global '--help' scanning falsely exempted 12 user-script calls (e.g. 'node missing.js --help | tail -1' exit 1 masked to 0, 'rustc missing.rs --print cfg' exit 1); fixing position-aware isPureToolInfoQuery in src/rules/shell/hygiene.ts restored all 12 fallible script calls, yielding activeTargetPool=8,697 (3,782+4,102+813) vs Frozen HEAD 075da2a=8,703 (3,788+4,098+817; 8 pure help/version queries -> allow, 2 pacing-sleep refinements -> targetPool, 6 mixed->pure_w203, 53/53 admitted E106 preserved) in v2-r10 manifest (sha256=f54527fa6d6939ae3a77f2bef0f14046252088db5f43ed27cd5ccda24ba63a4c). (C1 & C2) Confirmed intra-codemode tools.write('bar\\0foo\\n') before grep -F -q -x flips grep=0 vs rg=1 if pre-rewritten -> defer codemode file-state W203 to execution-time Layer-2 bash; added sd write-target extraction in src/rules/shell/boundary.ts + fail-closed async roCache. (D) Confirmed '/^(tr|az)\\b/i' missed 'tr_TR.UTF-8' ('_' is a word char); primary-subtag split on [_.-@] rejects tr_TR/az_AZ/tr-TR/ISO-8859-9 while honoring LC_ALL>LC_CTYPE>LANG. (F) Confirmed top-level transpileModule target fell back to ES3 flipping 'class C { x: number; } Object.hasOwn(new C(), \"x\")' false vs nested compilerOptions true (matching blanked true in QuickJS 3.6.2). (H) Fixed src/cli/selftest/runner.ts (463 LOC) and verified full 'bun run check' passes 100% (87 pass, 0 fail, 8/8 NDJSON serve selftests, cm-pty Unix-socket selftest, verify-declarations, actionlint, cm audit 0 drift).",
  metrics: (frozen_head_target_pool: 8703, active_v2_r10_target_pool: 8697, head_minus_active_calls: 8, active_minus_head_calls: 2, within_target_transitions: 6, bun_test_pass: 87, bun_test_fail: 0),
)

#evidence(
  id: "EV-PROBE-012",
  kind: "probe",
  goals: ("GOAL-001", "GOAL-002"),
  source: "Consolidated Review II (findings 01..15) remediation & live v2-r11 full-075da2a recomputation + separate-stderr PTY + RequestSnapshot IPC + portability audit",
  summary: "Closed all 15 review findings: (01-02) Codemode autofix entrypoint now always runs TS erasure while preserving R_safety/R_manual vetoes and line/col diagnostics; scanner-based findAngleListBounds (id<T,>), optional method 'foo?()', 'extends Object', and generalized trailing-assertion ASI guard ('const x = 1 as number\\n[2]') verified in QuickJS 3.6.2 (9/9). (03-05,14) Kernel-resolved symlink/'..' @RO parity, O_RDONLY|O_NOFOLLOW + fstatSync + 64 KiB streaming rg scan, explicit invalid cwd fail-closed, static W203 pre-screening (isStaticallyDeferrableW203), lexical scope-aware tools.bash, tab dispatch, grep -F -h, exact rustc --print allowlist, wrapper filtering (/bin/bash -c true), and byte-accurate ANSI-C UTF-8 decoding. (06-08) PolicyController CLI > ENV > History > Default precedence, blank-line rejection on server/client, O(1) duplicate tracking + RequestSnapshot/patch reconstruction validation, direct stdin buffering with pause/resume backpressure. (09-11,15) Recomputed unmodified full-commit 075da2a targetPool=8,585 [3,785+3,997+803] vs active v2-r11=8,698 [3,782+4,103+813] (9 out, 122 in, 5 within-target, activePartitionDigest=fe63f858...); all 53/53 historical (real bash -n/shfmt & QuickJS compile-only) and 40/40 live positive candidates pass L0 mod.verify_witness with 0 pipe & 0 separate-stderr PTY diffs, 7/7 faults rejected, and dynamic/require/ImportTypeNode AST drift + unique-edge cohesion >= 0.60 + scatter <= 2. (12-13) Replaced hardcoded host paths via scripts/verify/pi/env.ts, added CI deps, and verified 2-tier TS erasure + 64 KiB/16 MiB RPC quantiles.",
  metrics: (frozen_head_target_pool: 8585, active_v2_r11_target_pool: 8698, head_minus_active_calls: 9, active_minus_head_calls: 122, within_target_transitions: 5, live_positives_verified: 40, fault_injections_rejected: 7, review_findings_closed: 15),
)

#evidence(
  id: "EV-OSS-001",
  kind: "oss",
  goals: ("GOAL-001",),
  source: "Bloomberg ts-blank-space vs Node.js amaro/SWC stripTypeScriptTypes",
  summary: "ts-blank-space blanks intra-statement type annotations purely to spaces, inserts equal-width ';' exclusively across statement boundaries when ASI merging could occur, rejects precedence-shifting assertions, and explicitly documents Function.prototype.toString() whitespace retention.",
  metrics: (sourcemap_bytes: 0, native_deps: 0),
)

#evidence(
  id: "EV-OSS-002",
  kind: "oss",
  goals: ("GOAL-002",),
  source: "mvdan.cc/sh/v3 (shfmt --to-json), ripgrep 16 (--no-config --encoding=none), ShellCheck diff-fixes, and Biome/ESLint disjoint span-patch engines",
  summary: "Production AST autofixers enforce combinatorially verified closed flag/input grammars, disable implicit BOM transcoding/user config drift (--no-config --encoding=none), sort non-overlapping token spans, fail closed on parser/IPC/prover errors, and validate emitted shell syntax against bash -n and mvdan/sh.",
  metrics: (max_fix_passes: 1, required_overlap_rejections: 1),
)
