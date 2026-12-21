export type DiagnosticGroup = "meta" | "shell" | "toolchain" | "boundary" | "code";

export type DefaultSeverity = "hard-error" | "error" | "warn";

export interface DiagnosticSpec {
  readonly code: DiagnosticCode;
  readonly group: DiagnosticGroup;
  readonly defaultSeverity: DefaultSeverity;
  readonly suppressible: boolean;
  readonly summary: string;
  readonly rationale: string;
  readonly badExample: string;
  readonly goodExample: string;
}

const REGISTRY_ITEMS = {
  E001: {
    code: "E001",
    group: "meta",
    defaultSeverity: "hard-error",
    suppressible: false,
    summary: "Suppression pragma missing non-empty reason",
    rationale:
      "Every inline suppression must record an explicit justification in git diff so reviewers and audits can verify intent.",
    badExample: "// cm-next[E401]\ntry { f(); } catch {}",
    goodExample: "// cm-next[E401]: close() throws when already closed\ntry { f(); } catch {}",
  },
  E002: {
    code: "E002",
    group: "meta",
    defaultSeverity: "hard-error",
    suppressible: false,
    summary: "Attempt to suppress non-suppressible hard error",
    rationale:
      "Meta and boundary hard errors protect system integrity and cannot be bypassed via inline comments.",
    badExample: "// cm-next[E301]: allow config edit",
    goodExample: "Escalate policy or config changes to an explicit human review.",
  },
  E003: {
    code: "E003",
    group: "meta",
    defaultSeverity: "hard-error",
    suppressible: false,
    summary: "Malformed or unmatched suppression pragma",
    rationale:
      "Unpaired cm-push/cm-pop blocks or unknown diagnostic codes leave suppression scope ambiguous.",
    badExample: "// cm-push\n// cm-skip[E402]: legacy\nconst x = y as any;",
    goodExample: "// cm-push\n// cm-skip[E402]: legacy\nconst x = y as any;\n// cm-pop",
  },
  E004: {
    code: "E004",
    group: "meta",
    defaultSeverity: "error",
    suppressible: false,
    summary: "Unparseable shell syntax (fail-closed parse guard)",
    rationale:
      "Malformed shell syntax such as unclosed quotes or heredocs prevents reliable static inspection and fails closed.",
    badExample: 'echo "unterminated',
    goodExample: 'echo "terminated"',
  },
  W001: {
    code: "W001",
    group: "meta",
    defaultSeverity: "warn",
    suppressible: false,
    summary: "Unused suppression pragma",
    rationale:
      "Stale suppression directives pollute code and obscure where real exceptions remain.",
    badExample: "// cm-next[E401]: unused\ntry { f(); } catch (err) { log(err); }",
    goodExample: "try { f(); } catch (err) { log(err); }",
  },
  E101: {
    code: "E101",
    group: "shell",
    defaultSeverity: "error",
    suppressible: true,
    summary: "Blind sleep or busy-wait polling",
    rationale:
      "Fixed-duration sleeps and busy-wait loops introduce flakiness and waste agent turn budgets; use deterministic readiness checks.",
    badExample: "sleep 5 && curl http://127.0.0.1:8080/health",
    goodExample: "wait for readiness condition or exit event instead of sleeping",
  },
  E102: {
    code: "E102",
    group: "shell",
    defaultSeverity: "error",
    suppressible: false,
    summary: "Git safety bypass flag",
    rationale:
      "Skipping hooks (--no-verify) or blind force-pushing (--force/-f) destroys commit verification and peer history.",
    badExample: "git commit --no-verify -m 'wip'",
    goodExample: "git commit -m 'wip' (or git push --force-with-lease)",
  },
  E103: {
    code: "E103",
    group: "shell",
    defaultSeverity: "hard-error",
    suppressible: false,
    summary: "Destructive filesystem or repository reset command",
    rationale:
      "Recursive force deletion of root/home/workspace or hard resets can destroy unrecoverable state.",
    badExample: "rm -rf . || git reset --hard",
    goodExample: "Target specific disposable paths or commit/stash changes first.",
  },
  E104: {
    code: "E104",
    group: "shell",
    defaultSeverity: "hard-error",
    suppressible: false,
    summary: "Dynamic shell invocation inside codemode script",
    rationale:
      "Constructing shell strings with template interpolation or variables bypasses static command inspection.",
    badExample: "await bash(`sleep ${seconds}`)",
    goodExample: "Pass a static command literal or call a typed host primitive.",
  },
  E105: {
    code: "E105",
    group: "shell",
    defaultSeverity: "error",
    suppressible: false,
    summary: "Shell escape forbidden in strict codemode",
    rationale:
      "When codemode.forbidShell is enabled, orchestration scripts must use typed primitives instead of raw shell calls.",
    badExample: "await bash('ls -la')",
    goodExample: "Use typed filesystem/search primitives exposed by the runtime.",
  },
  E106: {
    code: "E106",
    group: "shell",
    defaultSeverity: "error",
    suppressible: false,
    summary: "Pipeline masks upstream command exit status without pipefail",
    rationale:
      "Piping a fallible build/test/script command into head, tail, or tee discards non-zero exit codes unless set -o pipefail is active.",
    badExample: "g++ -O3 main.cpp -o main 2>&1 | head -20 && echo BUILD_OK",
    goodExample: "set -o pipefail; g++ -O3 main.cpp -o main 2>&1 | head -20 && echo BUILD_OK",
  },
  E201: {
    code: "E201",
    group: "toolchain",
    defaultSeverity: "error",
    suppressible: false,
    summary: "Use uv instead of pip/pip3 in uv-managed workspace",
    rationale:
      "Project declares uv toolchain; invoking pip bypasses lockfile resolution and reproducibility.",
    badExample: "pip install requests",
    goodExample: "uv add requests",
  },
  E202: {
    code: "E202",
    group: "toolchain",
    defaultSeverity: "error",
    suppressible: false,
    summary: "Use bun/bunx instead of npm/npx/yarn/pnpm in bun-managed workspace",
    rationale: "Project declares bun toolchain; invoking npm/yarn/pnpm causes lockfile drift.",
    badExample: "npm install zod",
    goodExample: "bun add zod",
  },
  W203: {
    code: "W203",
    group: "toolchain",
    defaultSeverity: "warn",
    suppressible: true,
    summary: "Prefer available modern CLI tool (rg/fd/sd) over legacy grep/find/sed",
    rationale:
      "When installed on the host, rg, fd, and sd respect ignore rules, avoid quoting pitfalls, and reduce noisy output; legacy tools remain allowed as silent fallbacks when absent.",
    badExample: "grep -rn 'foo' src/",
    goodExample: "rg -n 'foo' src/",
  },
  W204: {
    code: "W204",
    group: "toolchain",
    defaultSeverity: "warn",
    suppressible: true,
    summary:
      "Prefer available syntax/schema-aware tool (ast-grep/jq/yq/duckdb/mlr) for AST or structured files",
    rationale:
      "Files with AST-parseable or structured data extensions benefit from syntax- and schema-aware tools when installed; text tools remain allowed as silent fallbacks.",
    badExample: "rg -n 'evaluateCommand' src/core/engine.ts",
    goodExample: "ast-grep run -p 'evaluateCommand' src/core/engine.ts",
  },
  E301: {
    code: "E301",
    group: "boundary",
    defaultSeverity: "hard-error",
    suppressible: false,
    summary: "Attempt to modify gatekeeper or hook configuration",
    rationale: "Agents must not weaken or delete cm configuration or host hook definitions.",
    badExample: "echo '{}' > cm.config.json",
    goodExample: "Request explicit human review to adjust cm.config.json.",
  },
  E302: {
    code: "E302",
    group: "boundary",
    defaultSeverity: "hard-error",
    suppressible: false,
    summary: "Attempt to modify read-only contract or protected path",
    rationale:
      "Protected contracts, specs, tests, and sealed evidence directories are read-only during implementation.",
    badExample: "echo '# skip' >> tests/spec.test.ts",
    goodExample: "Modify only allowed subject source files.",
  },
  E303: {
    code: "E303",
    group: "boundary",
    defaultSeverity: "hard-error",
    suppressible: false,
    summary: "Attempt to self-approve contract pins via tddmathcheck/mathcheck approve",
    rationale:
      "Policy pin approval is reserved for explicit human review and cannot be executed by an agent.",
    badExample: "tddmathcheck approve local",
    goodExample: "Leave contract pins untouched and ask a human reviewer to approve.",
  },
  E401: {
    code: "E401",
    group: "code",
    defaultSeverity: "error",
    suppressible: true,
    summary: "Empty catch block swallows errors silently",
    rationale: "Swallowing exceptions hides root causes and breaks fail-fast diagnostics.",
    badExample: "try { work(); } catch (err) {}",
    goodExample: "try { work(); } catch (err) { handleOrRethrow(err); }",
  },
  E402: {
    code: "E402",
    group: "code",
    defaultSeverity: "error",
    suppressible: true,
    summary: "Unsafe 'as any' type assertion",
    rationale:
      "'as any' disables compile-time type verification and propagates unchecked runtime defects.",
    badExample: "const data = raw as any;",
    goodExample: "Validate unknown input via type guards or narrow interfaces.",
  },
  E403: {
    code: "E403",
    group: "code",
    defaultSeverity: "error",
    suppressible: true,
    summary: "Unchecked '@ts-ignore' or '@ts-nocheck' directive",
    rationale:
      "'@ts-ignore' silently suppresses arbitrary type errors without verifying an error actually occurs.",
    badExample: "// @ts-ignore\nfn(badArg);",
    goodExample: "Fix the type mismatch or use '@ts-expect-error <reason>'.",
  },
  W404: {
    code: "W404",
    group: "code",
    defaultSeverity: "warn",
    suppressible: true,
    summary: "Suspicious numeric delay in setTimeout or setInterval",
    rationale: "Long timer delays often mask missing event or promise synchronization.",
    badExample: "setTimeout(poll, 2000);",
    goodExample: "Await completion events or signal-driven notifications.",
  },
  W405: {
    code: "W405",
    group: "code",
    defaultSeverity: "warn",
    suppressible: true,
    summary: "Oversized source file encourages flat coding",
    rationale:
      "Large single files accumulate unrelated concerns; split cohesive modules along semantic boundaries.",
    badExample: "Single 900-line src/app.ts mixing parser, rules, and CLI.",
    goodExample: "Split cohesive modules under maxFileLines threshold.",
  },
} as const;

export type DiagnosticCode = keyof typeof REGISTRY_ITEMS;

export const DIAGNOSTIC_REGISTRY: Readonly<Record<DiagnosticCode, DiagnosticSpec>> = REGISTRY_ITEMS;

export const ALL_DIAGNOSTIC_CODES = Object.keys(REGISTRY_ITEMS) as readonly DiagnosticCode[];

export const ALL_DIAGNOSTIC_GROUPS: readonly DiagnosticGroup[] = [
  "meta",
  "shell",
  "toolchain",
  "boundary",
  "code",
];

export function isDiagnosticCode(value: string): value is DiagnosticCode {
  return Object.hasOwn(REGISTRY_ITEMS, value);
}

export function isDiagnosticGroup(value: string): value is DiagnosticGroup {
  return (ALL_DIAGNOSTIC_GROUPS as readonly string[]).includes(value);
}

export function getDiagnosticSpec(code: DiagnosticCode): DiagnosticSpec {
  return DIAGNOSTIC_REGISTRY[code];
}
