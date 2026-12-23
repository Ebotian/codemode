#import "../lib/schema.typ": algo

= Algorithms, Complexity & 4-Prior Evaluation

#algo(
  id: "ALGO-TS-ERASE-01",
  name: "AST-Isomorphic Inter-Statement-Guarded UTF-16 Blankable TS Eraser",
  domain: "TypeScript AST (E_blank) -> QuickJS ES2025 Source",
  formula: true,
  complexity: (time: "O(N)", space: "O(N)", ast_passes: "2"),
  error-bound: "0 UTF-16 code-unit drift, 0 parseDiagnostics/TS1294/QuickJS-3.6.2 capability mismatch, 0 NLTH/Directive-Prologue drift, 0 intra-statement ';' injection, 0 recursive runtime AST tree/precedence mismatch, and 0 value error vs nested-compilerOptions ts.transpileModule on controlled E_blank fixtures (non-TS1294 contextual/semantic tsc diagnostics reported separately)",
  evidence: ("EV-CODE-001", "EV-PAPER-001", "EV-PROBE-001", "EV-PROBE-003", "EV-PROBE-004", "EV-PROBE-005", "EV-PROBE-006", "EV-PROBE-007", "EV-PROBE-009", "EV-PROBE-010", "EV-PROBE-011", "EV-OSS-001"),
  priors: (
    parallel: (
      mode: "deviated",
      spec: "Single-thread AST walk + post-erasure recursive JS AST isomorphism check inside cm hook pi --serve",
      basis: "probe",
      evidence: ("EV-PROBE-001",),
      justification: "Measured ts.createSourceFile p50=12 us and p99=827 us on real codemode scripts; worker-thread spawn/IPC costs exceed single-script erasure by > 10x.",
    ),
    probabilistic: (
      mode: "deviated",
      spec: "Exact TypeScript AST parser (parseDiagnostics == empty), TS1294 + QuickJS-3.6.2 rejection gates, inter-statement-only equal-width ';' ASI guard, Directive Prologue equality, and post-erasure ScriptKind.JS recursive runtime AST tree isomorphism",
      basis: "invariant",
      evidence: ("EV-PAPER-001", "EV-PROBE-005", "EV-PROBE-006", "EV-PROBE-007", "EV-PROBE-009", "EV-OSS-001"),
      justification: "Token-only ';' rules broke intra-statement annotations, flat spans missed precedence flips (9 -> 7) and (x):\\n T => NLTH breaks, and TS1294/QuickJS-3.6.2 reject <T>x, @decorators, and class accessor.",
    ),
    rolling: (
      mode: "adopted",
      spec: "Single forward cursor over sorted disjoint type-only spans [a_i, b_i) emitting verbatim slices, inter-statement equal-width ';', and terminator-preserving ASCII spaces",
      basis: "",
      evidence: (),
      justification: "Streams input UTF-16 code units once without constructing sourcemap tables; preserves CR, LF, U+2028, and U+2029 identically.",
    ),
    continuous: (
      mode: "deviated",
      spec: "Discrete blankable subset E_blank vs TS1294/QuickJS/NLTH/precedence-reassociating rejection and discrete AST tree isomorphism",
      basis: "invariant",
      evidence: ("EV-PAPER-001", "EV-PROBE-006", "EV-PROBE-007", "EV-PROBE-009"),
      justification: "ECMAScript statement boundaries, operator precedence trees, [no LineTerminator here] productions, TS1294 --erasableSyntaxOnly, and QuickJS 3.6.2 grammar are strictly discrete syntactic invariants.",
    ),
  ),
  body: [
    Given raw script $S$ (optional line-1 `// @options:` header $H$ split via Pi Codemode 1.10.0 `source.js:78-97` keeping leading LF on $B$) of length $N$ UTF-16 code units and line-terminator set $T_4 = {"CR", "LF", "U+2028", "U+2029"}$:
    1. *Exact Pi Wrapper & Pre-Parse Gate*: wrap body as $W = "(async () => {" + B + "\n})"$ (`vm.js:274`, exact prefix length `14` UTF-16 units) and parse with `ts.createSourceFile(..., ScriptKind.TS)`. If `tsSf.parseDiagnostics != emptyset`, abort without rewriting. Coordinate inverse: $"pos"_S = "pos"_W - 14 + |H|$, mapped to 1-based `(line, UTF-16 col)` across $T_4$ (with multi-line `nodeToSpan` clamping `endCol` *only* when `endLine == startLine`).
    2. *Blankable Subset* $E_"blank"$ (*4-criterion syntactic erasure scope: `0` `parseDiagnostics` + `TS1294` prohibition compliance + QuickJS 3.6.2 limits + `ts.transpileModule` runtime value parity; non-`TS1294` contextual/semantic `tsc --noEmit` diagnostics such as `TS1184`/`TS1235`/`TS2703`/`TS2304` do NOT block erasure and are logged separately*): walk `tsSf` once to collect:
       - Non-erasable / QuickJS-unsupported rejection set $R_"rej"$: runtime `enum` / `const enum` without `declare`, runtime-instantiated `namespace` / `module` (note `declare enum`, `declare namespace`, and uninstantiated type-only `namespace` contain zero runtime value declarations and *are* erasable in `TS1294`), prefix angle-bracket `<T>x` `TypeAssertionExpression` (forbidden by `TS1294`), constructor parameter properties, `import =` / `export =`, *all* `@decorator` nodes (both legacy and ES Stage-3, unsupported by `quickjs-wasi@3.6.2`), and class `accessor` auto-accessor modifiers (`SyntaxKind.AccessorKeyword`, unsupported by `quickjs-wasi@3.6.2`);
       - Line-broken `[no LineTerminator here]` rejection set $R_"nlth"$: any erased span bridging a `LineTerminator` across an ECMAScript NLTH boundary — specifically (a) arrow or async-arrow return-type annotation `: RetType` containing a `LineTerminator` before `=>` (`(x: number):\n number => x + 1`, `async (x):\n Promise<number> => x`), (b) generic type parameter list `<T>` containing a `LineTerminator` between `async` and `(...) =>` (`async <T>\n(x: T) => x`), or (c) postfix `!` / `as T` / `satisfies T` bridging `expr [LT] ++/--`;
       - Unparenthesized precedence-reassociating assertion set $R_"group"$: unparenthesized `x as T`, `x satisfies T`, or `x!` whose inner expression has lower JS operator precedence than its outer parent operator (`1 + 2 as number * 3`, `1 + 2 satisfies number * 3`);
       - Sorted disjoint erasable spans $P = ([a_1, b_1), dots, [a_k, b_k))$ with $b_i <= a_(i+1)$ (erasing `interface`, `type`, `declare` ambient statements/enums/namespaces, uninstantiated type-only `namespace`, ambient `declare`/`abstract` class fields/methods, function `this:` parameters, overload signatures, type annotations/arguments, `as T`, `satisfies T`, and postfix `!`). If $R_"rej" union R_"nlth" union R_"group" != emptyset$, abort without rewriting and emit deterministic 1-based `(line, UTF-16 col)` diagnostics.
    3. *Inter-Element-Only Hazard Equal-Width `;` ASI Guard*: emit $S'$ with $|S'|_"UTF-16" = |S|_"UTF-16"$ and exact terminator index-set identity ${i : S'[i] in T_4} = {i : S[i] in T_4}$.
       - *Intra-element invariant*: any span $[a_i, b_i)$ lying strictly within a single surviving runtime `Statement` or `ClassElement` (e.g. `: number` in `const n: number = 1;` or ` as number` in `return (1 + 2) as number * 3;`) *MUST NEVER* receive `;` and is blanked purely to ASCII spaces + original line terminators.
       - *Inter-element boundary criterion*: across an erased gap separating two *distinct consecutive surviving runtime elements* $S_"prev" != S_"next"$ in the same enclosing statement/member list $L$ (`SourceFile`, `Block`, `ModuleBlock`, `CaseOrDefaultClause`, or `ClassLike.members`), emit *at most one* `;` (at the last non-terminator unit of $S_"prev"$'s trailing erased assertion, or at $a_i$ of the first erased declaration between $S_"prev"$ and $S_"next"$) *if and only if*: (i) $S_"prev"$ exists in $L$ (preserving leading `'use strict'` prologues), (ii) the final surviving runtime token $t_"prev"$ of $S_"prev"$ is not `";"` and $S_"prev"$ does not end with a declaration/control-flow `Block` `}` (note `ObjectLiteralExpression` `}` in `const x = {}` *is* continuable and eligible), and (iii) the first surviving runtime token $t_"next"$ of $S_"next"$ begins with an ASI-continuation starter (`(`, `[`, #raw("`"), single `+` [not `++`], single `-` [not `--`], `/`, `/=`, `*`, `.`, `?.`, `<`, `=`, `,`, `?`, `:`, `&`, `|`, `^`, `in`, `instanceof`).
    4. *Full Recursive Runtime AST Isomorphism + First-Token + Directive-Prologue Gate*: re-parse $W'$ as `ScriptKind.JS` (`parseDiagnostics == emptyset`). Project the TS AST by unwrapping *only* `AsExpression`, `SatisfiesExpression`, `NonNullExpression`, and `ExpressionWithTypeArguments` and dropping erased type nodes/modifiers/ambient declarations while *retaining* every `ParenthesizedExpression` (preserving JS Reference Records `(obj.get as Fn)()` `this == obj`, `delete (obj.x as unknown)`, `typeof (undeclared as unknown)`); project the JS AST by dropping *only* recorded guard `EmptyStatement` / `SemicolonClassElement` offsets. Assert: (a) 1:1 recursive runtime AST tree isomorphism, (b) 1:1 `("SyntaxKind", "firstRuntimeTokenStart")` statement/member alignment, and (c) 1:1 effective Directive Prologue equality at every scope. On controlled fixtures (including `class C { x: number; } return Object.hasOwn(new C(), "x");` $->$ `true`), runtime evaluation in `quickjs-wasi@3.6.2` matches `ts.transpileModule(W, { compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext } }).outputText` (never top-level `target`); historical corpus scripts undergo compilation verification only.
  ],
)

#algo(
  id: "ALGO-SH-AUTOFIX-01",
  name: "Closed-Lexeme Raw-Offset Shell Auto-Corrector",
  domain: "POSIX/Bash AST, Single-Line Closed-3-Form Raw Lexemes & Static tools.bash Literals",
  formula: true,
  complexity: (time: "O(M + K log K)", space: "O(M + K)", max_passes: "1"),
  error-bound: "0 safety-redline/sd-@RO/async-roCache escapes, 0 intra-codemode file-state TOCTOU mismatches, 0 ANSI-C/glob/brace/tilde/multiline-comment wrong-file writes, 0 Turkic-locale or pipe/PTY (--no-heading) mismatches across 35+ cases, 0 positional-help E106 false negatives, and 0 post-patch residual error diagnostics",
  evidence: ("EV-CODE-001", "EV-CODE-002", "EV-PAPER-002", "EV-PROBE-002", "EV-PROBE-003", "EV-PROBE-004", "EV-PROBE-005", "EV-PROBE-006", "EV-PROBE-007", "EV-PROBE-008", "EV-PROBE-009", "EV-PROBE-010", "EV-PROBE-011", "EV-OSS-002"),
  priors: (
    parallel: (
      mode: "deviated",
      spec: "Sequential single-command patch synthesis and fixed-point check",
      basis: "probe",
      evidence: ("EV-PROBE-002",),
      justification: "Individual bash commands average < 1 KiB inside persistent cm hook pi --serve; parallelism is reserved for the batch replay verifier over 23,653 calls.",
    ),
    probabilistic: (
      mode: "deviated",
      spec: "Deterministic Closed 3-Form Raw-Lexeme single-line scanner + standalone foreground root admission predicate Phi_admit",
      basis: "invariant",
      evidence: ("EV-CODE-002", "EV-PROBE-005", "EV-PROBE-006", "EV-PROBE-007", "EV-PROBE-008", "EV-PROBE-009", "EV-OSS-002"),
      justification: "Relying on dynamic==false or clamped multi-line makeSpan caused silent wrong-file writes on $'\\x61.txt', ?.txt, and no\\\\\\ntes.txt # KEEP-THIS-COMMENT; closed raw lexemes and 0-based UTF-16 offsets eliminate all decoding and span ambiguity.",
    ),
    rolling: (
      mode: "adopted",
      spec: "Single right-to-left splice pass over disjoint 0-based UTF-16 character-offset spans [startOffset, endOffset) verified disjoint from # comment spans",
      basis: "",
      evidence: (),
      justification: "Direct 0-based UTF-16 character offsets avoid multi-line (line, col) clamping errors and preserve earlier offsets in O(M + K).",
    ),
    continuous: (
      mode: "deviated",
      spec: "Discrete veto partition (R_safety vs R_manual), discrete Closed 3-Form Raw-Lexeme grammar, and discrete rewrite eligibility rules",
      basis: "invariant",
      evidence: ("EV-PAPER-002", "EV-CODE-002", "EV-PROBE-009"),
      justification: "Allow/mutate/deny decisions, raw lexeme forms, TTY-safe flags, BOM-free raw-byte matching, and pipefail exit statuses operate on discrete POSIX invariants.",
    ),
  ),
  body: [
    Harden foundation shell lexing & rules: (a) `src/frontends/shell/lexer/{cursor,quotes}.ts` clamps `makeSpan` `endCol` *only* when `endLine == startLine` and decodes full Bash ANSI-C `$'...'` escapes; (b) `src/rules/shell/hygiene.ts` `isPureToolInfoQuery` scans left-to-right stopping at `"--"` and at the first script operand on `node`/`python`/`python3`/`bun`/`Rscript`/`julia` (and rejects `rustc <file.rs> --print`), so `node missing.js --help | tail -1` emits `E106` while genuine tool `--help`/`--version`/`--list`/`rustc --print target-list` stay exempted; (c) `src/rules/shell/boundary.ts` `extractMutatedFileTargets` extracts non-preview `sd` file operands `pos.slice(2)` identically to `sed -i`, and `evaluatePiHookInputAsync` fails closed on any `roCache` miss. Partition non-autofixable codes into disjoint sets $R_"safety" = {"E001", "E002", "E003", "E004", "E101", "E102", "E103", "E104", "E105", "E301", "E302", "E303"}$ (never exempted, never mutated) and $R_"manual" = {"W204", "E201", "E202"}$ (never mutated; `W204` allows only under valid `soft`/`off` exemption), with $R_"safety" inter R_"manual" = emptyset$. For command $C$ with pre-truncation diagnostics $D(C)$:
    1. *Veto Lattice Non-Escape & Two-Layer Codemode File-State Deferral*: if $D(C) inter R_"safety" != emptyset$ or unexempted $D(C) inter R_"manual" != emptyset$, abort mutation and return fail-closed JSONL denial (retaining original input veto authority even before candidate checks). In outer Layer-1 `codemode` (`autofixCodemodeScript`), apply *only* filesystem-independent `ALGO-TS-ERASE-01` and static `E106` prefixing, *deferring all file-state-dependent `W203` (`sed -> sd`, `grep -> rg`) decisions to inner Layer-2 execution-time `bash` invocations* (keeping raw `sed`/`grep` literals intact so live post-`tools.write`/`mv`/symlink/`cwd`/locale state is verified right before execution; when `policy.autofix == "off"`, Layer-1 preserves baseline `W203` block).
    2. *Closed-Lexeme Raw-Offset Admission* $Phi_"admit"$:
       - *Global Shell-State, Encoding & Wrapper Preconditions (enforced across BOTH `E106` and `W203`)*: `0` `\0` (`0x00`) or `\r` (`0x0D`) code units in $C$, `0` `$'` (ANSI-C quote) or `$"` (locale quote) substrings anywhere in $C$, parsed AST has `0` issues (`issues == emptyset`), `0` `$(...)`/backticks/process-substitutions `<(...)` `>(...)`/subshells/command-groups/functions anywhere in $C$, and `0` references anywhere in $C$ to Bash state/reflection variables (`BASH_EXECUTION_STRING`, `SHELLOPTS`, `PIPESTATUS`, `$_`, `${_...}`, `BASHOPTS`, `BASH_COMMAND`, `BASH_ARGV`, `BASH_ARGC`, `LINENO`, `$-`).
       - `E106`: admit *only* when `!C.trimStart().startsWith("#")` (preventing line-1 standalone `# cm-next` demotion), unwrapped root (`while list.items.len == 1 and op != "&"`) is a single standalone foreground non-negated `Pipeline` (`>= 2` stages, all stages `SimpleCommand`), `!process.env.SHELLOPTS` in live mode, and `0` command heads in `{"set", "shopt", "eval", "source", ".", "bash", "sh", "zsh", "trap", "history", "fc", "caller", "declare", "typeset", "local", "export", "readonly", "compgen", "env", "printenv"}`. Emit exact prefix `"set -o pipefail; " + C`.
       - *Single-Line Closed 3-Form Raw-Lexeme Precondition for ALL `W203` (`scanClosedSingleLineSimpleCommand`, independent of `quotes.ts` & `makeSpan`)*: raw command $C$ MUST contain `0` `\n` (`0x0A`) code units (strictly single-line; all multi-line `\<LF>` continuations such as `no\\\ntes.txt # KEEP-THIS-COMMENT` are rejected!), consist solely of optional leading spaces/tabs $[0, a)$, whitespace-separated raw tokens $w_0, dots, w_r$ spanning exact 0-based UTF-16 offsets $[a, b)$ (`C.slice(a, b)` starts with `w_0.raw` and ends with `w_r.raw`), and optional trailing `[ \t]*(#.*)?` suffix $[b, |C|)$ (`0` redirects, `0` pipes/operators, `[a, b)` strictly disjoint from any `#` comment span, and if `#` is present in $C[b..|C|)$, $C[b]$ MUST be `" "` or `"\t"` so trailing comments stay separated!). Every raw token `w_j.raw` MUST match *one of 3 closed raw forms* (never trusting `dynamic == false`):
         - *Form A (bare safe ASCII atom)*: `/^[A-Za-z0-9_./:=+-]+$/` (`w_0` MUST be Form A `"sed"` or `"grep"`; `0` `$`, `\`, `'`, `"`, #raw("`"), `~`, `*`, `?`, `[`, `]`, `{`, `}`, `!`, `#`) $->$ decoded value `w_j.raw`;
         - *Form B (pure POSIX single-quoted literal)*: `/^'[^'\r\n\0]*'$/` (`0` `$'...'`, `0` adjacent concatenated quotes `'a''b'` or `'file'#comment`) $->$ decoded value `w_j.raw.slice(1, -1)`;
         - *Form C (pure escape-free double-quoted literal)*: #raw("/^\"[^\"\\\\$`\\r\\n\\0]*\"$/") (`0` `$"..."`, `0` `\`, `$`, #raw("`")) $->$ decoded value `w_j.raw.slice(1, -1)`.
         Emit arguments via `quoteLiteralShellArg` (`/^[A-Za-z0-9_./:=+-]+$/` unquoted, else `'...'` escaping `'` as `'\''` — *never* leaving leading `~` unquoted!).
       - `W203 sed -> sd`: single-line Closed-3-Form standalone root `SimpleCommand` (`w_0.raw == "sed"`), `!cwdUncertain`, exact decoded argv `("-i" | "--in-place", ["--"], s<d>from<d>to<d>g, file_1..file_m)` ($m >= 1$, no `file_k` starting with `"-"`, no virtual `/proc`|`/sys`|`/dev` paths; `<d>` in `{'/', '|', ':', '#', '@', '%', ',', '!'}`; zero extra/combined flags `-n`, `-e`, `-f`, `-r`, `-E`, `-ni`, `-i.bak`; `|from| >= 1` with `0` `<d>`/`\`/`.`, `*`, `^`, `$`, `[`; `to` with `0` `<d>`/`&`/`$`/`\`; sole flag `g`), AND live `lstatSync` + `realpathSync` + `accessSync` proving every target is an existing readable/writable regular non-symlink file in a writable dir (`isFile() && !isSymbolicLink()`, `nlink == 1`, `realpath == abs`). Replace $C[a..b)$ with `sd -F -- <from> <to> <files...>`.
       - `W203 grep -> rg` (*direct Layer-2 `bash` execution-time ONLY*): single-line Closed-3-Form standalone root `SimpleCommand` (`w_0.raw == "grep"`; `egrep`/`fgrep` and *all* `stdin`/pipeline/compound `grep` excluded/deferred), `!process.env.GREP_OPTIONS`, `!cwdUncertain`, closed flag prefix `(flag)* (("-e", pat) | ("--", pat) | pat_non_dash) file_1..file_m` with `flag` in `{-F/--fixed-strings, -E/--extended-regexp, -G/--basic-regexp, -i/--ignore-case, -v/--invert-match, -x/--line-regexp, -n/--line-number, -H/--with-filename, -h/--no-filename, -l/--files-with-matches, -q/--quiet/--silent, -o/--only-matching, -a/--text}` (*excluding `-w`/`--word-regexp`, `-c`, `-L`, `-s`, `-r`, `-R`, `-A`, `-B`, `-C`, `-NUM`, `-f`, multi-`-e`, and post-operand flags*), pairwise exclusions (`<= 1` matcher `{-F, -E, -G}`; `<= 1` mode `{-q, -l, -o}`; reject `-o + -v`), non-empty pattern `pat` (if `-F` active: any single-line NUL-free string; if `-F` absent: `/^[A-Za-z0-9_ /:=-]+$/` and emit `-F`), $m >= 1$ explicit non-`"-"` regular files (not under `/proc`|`/sys`|`/dev`, bounded `readSync <= 16 MiB` proving `isFile()` and `-a` OR [`0` NUL bytes & fatal UTF-8]), AND under `-i`/`--ignore-case`: 7-bit ASCII pattern + file bytes *plus* POSIX effective locale check (`eff = firstNonEmpty(LC_ALL, LC_CTYPE, LANG) ?? "C"` must be `"C"`, `"POSIX"`, `C.UTF-8`, or `<lang>[_<TERR>].UTF-8[@mod]` whose primary language subtag `lang.split(/[_-]/)[0].toLowerCase()` is valid 2–3 letter ASCII and `notin {"tr", "az"}`; reject `tr_TR.UTF-8`, `az_AZ.UTF-8`, `tr-TR`, non-UTF8, or unparseable locales!). *ALWAYS* emit pipe- and PTY-invariant `rg --no-config --encoding=none --color=never --no-heading [-j1 if m>1] [-n|-N unless -q|-l] [-H|-I unless -q|-l] <mappedFlags> -- <pat> <files...>` into $C[a..b)$.
       - `W203 find -> fd` and `W203 stdin/compound/multiline/ANSI-C grep|sed`: excluded/deferred from silent auto-mutation (preserve `W203` block).
    3. *Disjoint Right-to-Left Splice, Distinct Output-Literal Re-Tokenization & Idempotence*: apply disjoint 0-based UTF-16 spans $[a_i, b_i)$ from $k$ down to $1$ (preserving multi-line template-literal newlines on `NoSubstitutionTemplateLiteral` `tools.bash` patches); for `W203`, re-tokenize emitted $C'$ using an *output POSIX literal-quote tokenizer* (accepting bare `/^[A-Za-z0-9_./:=+-]+$/` AND concatenated single-quoted escaped-apostrophe tokens `(?:'[^'\r\n\0]*'|\\')+` such as `'it'\''s'` emitted from Input Form-C `"it's"`, rather than re-applying Input 3-Form limits to output!) to assert exact final `argv` and byte-identical trailing `#...` comment preservation; re-verify `@RO` boundary (covering `sd` targets!) and commit iff $D_"err"(C') = emptyset$ and $f(f(C)) = f(C)$.
  ],
)

#algo(
  id: "ALGO-REPLAY-VERIFY-01",
  name: "3-Layer Pure-Leaf 7-Conjunction Witness, Z3 FV, Pipe+PTY Oracles & Bash set-- Argv Verifier",
  domain: "Git-Tracked Pi Manifest + Pure L0 Witness + Z3 FV + QuickJS/transpileModule + bash -n + shfmt + Pipe & PTY Sandbox + AST Drift",
  formula: true,
  complexity: (work: "O(T)", span: "O(T * t_eval + (T / B) * t_ipc)", space: "O(1) rolling counters", batch_size: "64"),
  error-bound: "0 shared-parser or transitive-shell-import leaks, 0 untracked-manifest releases, 0 sat/unknown/0-query FV escapes, 0 command-drop/arg-tamper/comment-swallow/missing---no-heading inflation, 0 pipe-or-PTY byte diffs, and 0 IPC fail-open/10s-hang paths",
  evidence: ("EV-PROBE-001", "EV-PROBE-002", "EV-PROBE-003", "EV-PROBE-004", "EV-PROBE-005", "EV-PROBE-006", "EV-PROBE-007", "EV-PROBE-008", "EV-PROBE-009", "EV-PROBE-010", "EV-PROBE-011", "EV-OSS-001", "EV-OSS-002"),
  priors: (
    parallel: (
      mode: "adopted",
      spec: "Batched NDJSON hook replay (B = 64 concurrent in-flight requests) and parallel oracle checks",
      basis: "",
      evidence: (),
      justification: "Amortizes pipe/WASM/subprocess latency across 23,653 tool calls; logs actual concurrency and per-layer elapsed ms.",
    ),
    probabilistic: (
      mode: "deviated",
      spec: "Exhaustive 100% dual-baseline replay over Git-tracked byteLength-pinned 65-session frozen local Pi JSONL manifest",
      basis: "budget",
      evidence: ("EV-PROBE-002", "EV-PROBE-010", "EV-PROBE-011"),
      justification: "Full 23,653-call corpus fits within the 3.0 s Layer-1 budget (total 3-layer suite <= 10.0 s); exhaustive pre-truncation replay leaves zero sampled blind spots.",
    ),
    rolling: (
      mode: "adopted",
      spec: "Streaming per-session byteLength-bounded JSONL scan classifying strictly from pre-truncation Verdict.diagnostics across Frozen HEAD (8,703) and Active (8,697) rules",
      basis: "",
      evidence: (),
      justification: "Avoids retaining all raw tool call payloads in memory while preventing formatBlockedJsonl 8-item truncation distortion.",
    ),
    continuous: (
      mode: "deviated",
      spec: "Strict boolean release gates (git ls-files tracked manifests, 15 named Z3 unsat queries, 0 escapes, L6->L7->L0 7-conjunction S_verified on all historical AND live positive cases, 7 fault-injection rejections, Ce <= 3, cohesion >= 0.60, scatter <= 2)",
      basis: "invariant",
      evidence: ("EV-OSS-002", "EV-PROBE-010", "EV-PROBE-011"),
      justification: "Dual-baseline reproducibility, pure-leaf AST witness isolation, dual-transport pipe+PTY parity, and topology invariants are binary pass/fail release gates.",
    ),
  ),
  body: [
    Given Git-index-tracked dual-baseline frozen manifest `scratch/frozen-baseline-manifest.json` (`rule rev v2-r10`, `sha256=f54527fa6d6939ae3a77f2bef0f14046252088db5f43ed27cd5ccda24ba63a4c`, `65` `byteLength`-pinned session prefix snapshots, `23,653` total gated calls, reconciling Frozen `HEAD 075da2a` `targetPoolTotal = 8,703` [`3,788 + 4,098 + 817`] AND Active `v2-r10` `activeTargetPoolTotal = 8,697` [`3,782 + 4,102 + 813`] via pre-truncation `Verdict.diagnostics` with complete `:g:r` `callUid` symmetric-diff tables `8` `head->allow` + `2` `safety->active` + `6` `mixed->pure_w203`, `|B_admit| = 53` `pure_e106`, `knownInvalidJsonLines = 1` [`sessions[50]#L4914`], tracked alongside archived `v2-r9..v2-r6`) processed with in-flight cap $B = 64$:
    1. *Fail-Closed Z3 FV Runner & 15 Named Queries (`mod.verify_fv`, prerequisite `TODO-000`)*: runs `fv-z3.ts <file.smt2> --expect-unsat <Q>` across 6 proof files totaling *15 named invariant + negated-counterexample `(check-sat)` queries* (`ts-erasure-invariants.smt2`: 3; `ts-wrapper-coords.smt2`: 2; `disjoint-patch-splice.smt2`: 3; `veto-lattice-non-escape.smt2`: 2; `topology-dag-bounds.smt2`: 2; `replay-partition-and-pipefail.smt2`: 3), plus branch-specific negative fixtures (`sat` on `(assert true)`, `unknown` on `:rlimit 1` nonlinear integer constraint, `0`-query, count mismatch, `stderr` error, extra stdout) verifying exact rejection reason.
    2. *Layer 1 (Dual-Baseline Pre-Truncation Replay & Pure-Leaf L0 7-Conjunction `S_verified`, `<= 3.0 s`)*: assert `git ls-files --error-unmatch` and SHA-256 on all 5 tracked manifests (`v2-r10` + `v2-r9..v2-r6`), read pinned `manifest.sessions` via `buf.subarray(0, s.byteLength)` (`sha256 == s.sha256`), classify strictly from pre-formatting `Verdict.diagnostics` (never truncated `formatBlockedJsonl`), report both `HEAD` (`8,703`) and active (`8,697`) partitions & `:g:r` symmetric diff, and enforce `|S_verified|/53 >= 95%` (`>= 51/53`, denominator shrinking forbidden) where $u in S_"verified"$ *iff all 7 conjunctions hold* (evaluated statically on historical calls via `L0` `mod.verify_witness::verifyAuthorizedRewritePreservation`, which parses inputs via Closed 3-Form Raw-Lexemes and re-parses emitted `W203` outputs via the POSIX escaped-apostrophe output literal tokenizer so `"it's"` $->$ `'it'\''s'` is verified cleanly!). Run *7 mandatory fault-injection negative tests* (`":"` command-drop `E106`; tampered `baz` `W203`; fake-decoded `x61.txt` `W203`; comment-swallowing `notes.txtMMENT` `W203`; missing `--no-heading` `W203`; moved `// cm-allow` or dropped outer `tools.read` `codemode`; AND *all live `W203` positive fixtures returned allowed unchanged `x' == x`* -> all 7 MUST fail the verification suite!).
    3. *Layer 2 (4-Criterion Nested-`compilerOptions` TS, Syntax & Quantile Benchmarks, `<= 4.0 s`)*: require `quickjs-wasi@3.6.2`, `bash`, `/usr/bin/shfmt` (`v3.14.1`), and `/usr/bin/z3` (`4.16.0`) (`0` silent skips). Compare controlled $E_"blank"$ positive fixtures (including `class C { x: number; } return Object.hasOwn(new C(), "x"); -> true`, `(obj.get as () => number)() -> 42`, `delete (obj.x as unknown) -> true`, `typeof (undeclared as unknown) -> "undefined"`, `declare enum`, uninstantiated `namespace`, `using`, `'use strict'`, ASI `[1]`) against `ts.transpileModule(W, { compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext } }).outputText` (logging non-`TS1294` contextual/semantic `tsc` diagnostics separately); verify `GOAL-001` (`p50 <= 0.05 ms, p99 <= 1.50 ms` on `N <= 16 KiB`) and `GOAL-002` warm persistent RPC quantiles (`p50 <= 0.25 ms, p99 <= 2.50 ms` on AST & `<= 64 KiB` file `W203`; `64 KiB..16 MiB` file-scan tier `p99 <= 8.0 ms`).
    4. *Layer 3 (Capability Preflight + `L6 -> L7 -> L0` 7-Conjunction Live Positives + TOCTOU/Locale/RO Negatives + Pipe & PTY 4-Tuple + Drift, `<= 3.0 s`)*:
       - *Environment capability preflight*: verify `AF_UNIX` socket bind, subprocess pipes, and `Bun.Terminal` PTY before running live suites (emitting explicit fail-closed `ENV_CAPABILITY_BLOCKED` attribution if restricted by an external container).
       - *Whole-command & 2-layer negative rejection fixtures* ($Phi_"admit" = "false"$): `>= 32` fixtures asserting `0` mutations, block preserved, `0` executions/side effects across all v1..v8 counterexamples PLUS: `node missing.js --help | tail -1` / `rustc missing.rs --print cfg | head -20` (`E106` emitted), intra-codemode TOCTOU (`tools.write("bar\0foo\n")` before `grep -F -q -x`, rename, symlink swap, `cwd` change), `@RO` protected/mixed-file `sed -i` & `sd` (`allowed.txt + protected.txt` untouched), Turkic locales (`tr_TR.UTF-8`, `az_AZ.UTF-8`, `tr-TR`, `LC_ALL=""` fallback to `LC_CTYPE=tr_TR.UTF-8`), and co-existing `sleep 1 | head -1` (`E101 + E106` -> deny).
       - *2-line `/bin/bash` raw-lexeme `argv` oracle (`verifyBashRawArgvOracle`)*: run `set -- <rawFixtureCmd>\n(( $# > 0 )) && printf '%s\0' "$@"` strictly on pre-audited operator-free static fixtures (never historical commands).
       - *Full 7-conjunction + pre-committed expected target + dual-transport (pipe AND real `Bun.Terminal` PTY) positive differentials*: `L6` (`Ce = 3`) executes each positive fixture from identical fresh sandbox clones and returns `(rawInput, precommittedExpected, actualCandidate, appliedFixes, offBefore, offAfter, secondPass)` to `L7`, which verifies *all 7 `S_verified` conjunctions via `L0` `mod.verify_witness` + exact pre-committed target match* across `>= 12` explicit-file `W203` pairs (including `"it's"` $->$ `'it'\''s'` & `# KEEP-THIS-COMMENT`), `>= 24` 1-file/2-file `grep`/`rg --no-heading` combos, AND `>= 4` `E106` pairs (including multi-stage simultaneous failures `exit 3 | exit 7 | tail -1 -> exit 7`). Compare `snapshotSandboxTree` (`relPath`, kind, `mode & 0o7777`, `nlink`, `readlink`, `size`, content `sha256` — excluding `ino`/`dev`/timestamps), separate raw `stdout`+`stderr` bytes on pipes, raw `Bun.Terminal` `stdout` bytes (preserving blank lines and CR) + separate `stderr` pipe on PTY, exact 4-tuple equality for `W203`, and 3-tuple equality + POSIX rightmost non-zero stage exit status for `E106`.
       - *AST Drift*: verify 11-module `E_collapsed(V_spec) == E_spec`, `0` cross-IPC edges, `0` direct/transitive `src/**` or `integrations/**` imports in `mod.verify_witness`, full-repo acyclicity, `Ce <= 3`, `cohesion >= 0.60`, `scatter <= 2`, and `max_file_loc <= 500`.
  ],
)
