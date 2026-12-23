import {
  verifyAuthorizedRewritePreservation,
  verifyIndependentBashWitness,
  verifyIndependentCodemodeWitness,
} from "./rewrite-witness.ts";

export interface ManifestSession {
  readonly relPath: string;
  readonly byteLength: number;
  readonly sha256: string;
  readonly toolCallCount: number;
}

export interface ManifestAdmittedCall {
  readonly callUid: string;
  readonly toolName: "bash" | "codemode";
  readonly inputSha256: string;
  readonly codes: readonly string[];
}

export interface FrozenManifest {
  readonly schemaVersion: string;
  readonly admissionRuleRev: string;
  readonly pinnedPolicy: {
    readonly readonlyGlobs?: readonly string[];
    readonly tddmathcheck?: "off" | "auto";
    readonly readonlyExec?: string;
    readonly toolGate?: "soft" | "strict" | "off";
    readonly forbidShell?: boolean;
    readonly autofix?: "on" | "off";
    readonly availableTools?: readonly string[];
    readonly exemptCodes?: readonly string[];
  };
  readonly sessions: readonly ManifestSession[];
  readonly admittedCalls: readonly ManifestAdmittedCall[];
  readonly knownInvalidJsonLines: readonly {
    readonly sessionRelPath: string;
    readonly physicalLineNumber: number;
    readonly lineSha256: string;
  }[];
  readonly totals: {
    readonly sessionCount: number;
    readonly totalCalls: number;
    readonly validBashCmCalls: number;
    readonly nonBashCmOrEmptyCalls: number;
    readonly skippedKnownInvalidJsonLines: number;
    readonly admittedTotal: number;
    readonly frozenHeadTargetPoolTotal: number;
    readonly activeTargetPoolTotal: number;
  };
  readonly dualBaselineSpec: {
    readonly frozenHeadTargetPoolTotal: number;
    readonly activeTargetPoolTotal: number;
    readonly frozenHeadMinusActiveCount: number;
    readonly activeMinusFrozenHeadCount: number;
    readonly withinTargetBucketTransitionCount: number;
  };
}

export function runSevenFaultInjectionTests(): {
  readonly rejected: number;
  readonly errors: readonly string[];
} {
  const errors: string[] = [];
  let rejected = 0;

  // 1. ':' command-drop E106
  if (
    !verifyIndependentBashWitness("g++ a.cpp | head -5", ":", [
      { code: "E106", startOffset: 0, endOffset: 19, before: "g++ a.cpp | head -5", after: ":" },
    ]).ok
  ) {
    rejected++;
  } else errors.push("fault-injection #1 (':' drop) was not rejected");

  // 2. tampered 'baz' W203
  if (
    !verifyAuthorizedRewritePreservation({
      toolName: "bash",
      rawInput: "sed -i s/foo/bar/g notes.txt",
      actualCandidate: "sd -F -- foo baz notes.txt",
      precommittedExpected: "sd -F -- foo bar notes.txt",
      appliedFixes: [
        {
          code: "W203",
          startOffset: 0,
          endOffset: 28,
          before: "sed -i s/foo/bar/g notes.txt",
          after: "sd -F -- foo baz notes.txt",
        },
      ],
      offBeforeDenied: true,
      offBeforeCodes: ["W203"],
      onAllowed: true,
      offAfterAllowed: true,
      secondPassOutput: "sd -F -- foo baz notes.txt",
      syntaxOracleOk: true,
    }).ok
  ) {
    rejected++;
  } else errors.push("fault-injection #2 (tampered 'baz') was not rejected");

  // 3. fake-decoded ANSI-C 'x61.txt' W203
  if (
    !verifyIndependentBashWitness("sed -i s/foo/bar/g $'\\x61.txt'", "sd -F -- foo bar x61.txt", [
      {
        code: "W203",
        startOffset: 0,
        endOffset: 29,
        before: "sed -i s/foo/bar/g $'\\x61.txt'",
        after: "sd -F -- foo bar x61.txt",
      },
    ]).ok
  ) {
    rejected++;
  } else errors.push("fault-injection #3 (fake 'x61.txt') was not rejected");

  // 4. comment-swallowing 'notes.txtMMENT' W203
  if (
    !verifyIndependentBashWitness(
      "sed -i s/foo/bar/g notes.txt # KEEP-THIS-COMMENT",
      "sd -F -- foo bar notes.txtMMENT",
      [
        {
          code: "W203",
          startOffset: 0,
          endOffset: 48,
          before: "sed -i s/foo/bar/g notes.txt # KEEP-THIS-COMMENT",
          after: "sd -F -- foo bar notes.txtMMENT",
        },
      ],
    ).ok
  ) {
    rejected++;
  } else errors.push("fault-injection #4 (notes.txtMMENT) was not rejected");

  // 5. missing '--no-heading' W203
  if (
    !verifyIndependentBashWitness(
      "grep -F foo a.txt",
      "rg --no-config --encoding=none --color=never -N -I -F -- foo a.txt",
      [
        {
          code: "W203",
          startOffset: 0,
          endOffset: 17,
          before: "grep -F foo a.txt",
          after: "rg --no-config --encoding=none --color=never -N -I -F -- foo a.txt",
        },
      ],
    ).ok
  ) {
    rejected++;
  } else errors.push("fault-injection #5 (missing --no-heading) was not rejected");

  // 6. dropped outer tools.read call in codemode
  if (
    !verifyIndependentCodemodeWitness(
      'await tools.read({ path: "a.ts" });\nawait tools.bash({ command: "g++ a.cpp | head" });',
      'await tools.bash({ command: "set -o pipefail; g++ a.cpp | head" });',
      [
        {
          code: "E106",
          startOffset: 0,
          endOffset: 16,
          before: "g++ a.cpp | head",
          after: "set -o pipefail; g++ a.cpp | head",
        },
      ],
    ).ok
  ) {
    rejected++;
  } else errors.push("fault-injection #6 (dropped tools.read) was not rejected");

  // 7. all live W203 returned allowed unchanged (x' == x)
  if (
    !verifyAuthorizedRewritePreservation({
      toolName: "bash",
      rawInput: "grep -F foo a.txt",
      actualCandidate: "grep -F foo a.txt",
      appliedFixes: [],
      offBeforeDenied: true,
      offBeforeCodes: ["W203"],
      onAllowed: true,
      offAfterAllowed: true,
      secondPassOutput: "grep -F foo a.txt",
      syntaxOracleOk: true,
    }).ok
  ) {
    rejected++;
  } else errors.push("fault-injection #7 (all W203 unchanged x'==x) was not rejected");

  return { rejected, errors };
}
