import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  verifyAuthorizedRewritePreservation,
  verifyIndependentBashWitness,
  verifyIndependentCodemodeWitness,
} from "./rewrite-witness.ts";

export type BucketKey =
  | "allow"
  | "pure_e106"
  | "pure_w203"
  | "mixed_e106_w203"
  | "safety_redline"
  | "manual_w204"
  | "other_e2xx";

const SAFETY_CODES = new Set([
  "E001",
  "E002",
  "E003",
  "E004",
  "E101",
  "E102",
  "E103",
  "E104",
  "E105",
  "E301",
  "E302",
  "E303",
]);

export const PINNED_MANIFEST_HASHES: Readonly<Record<string, string>> = {
  "frozen-baseline-manifest.json":
    "20ef40bdb813c345602394fbb7d55d584041594bc5c13690f672986ab5b8c7b6",
  "frozen-baseline-manifest-v2-r10.json":
    "f54527fa6d6939ae3a77f2bef0f14046252088db5f43ed27cd5ccda24ba63a4c",
  "frozen-baseline-manifest-v2-r9.json":
    "d9560ad7c3683ba1f2b00d2a88b8a2536e7367d723aa673555139823a5d16095",
  "frozen-baseline-manifest-v2-r8.json":
    "2f0674da1cb59b39804ff319538738a119a113cfe5a3c6a9143e071b3bd04cdd",
  "frozen-baseline-manifest-v2-r7.json":
    "5d90ac8985f1cd1360343bc8f46375c63a90574e516ef44c741d0e466de52ff2",
  "frozen-baseline-manifest-v2-r6.json":
    "566da54c4566b35acef8119d44000e0896ccab8fd59338f20c66ca61e4782385",
};

export function sha256Buf(buf: Uint8Array): string {
  return createHash("sha256").update(buf).digest("hex");
}

export function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function classifyErrorCodesImpl(codes: readonly string[]): BucketKey {
  if (codes.length === 0) return "allow";
  if (codes.some((c) => SAFETY_CODES.has(c))) return "safety_redline";
  const hasE106 = codes.includes("E106");
  const hasW203 = codes.includes("W203");
  if (codes.includes("E201") || codes.includes("E202")) return "other_e2xx";
  if (codes.includes("W204")) return "manual_w204";
  if (hasE106 && hasW203) return "mixed_e106_w203";
  if (hasE106) return "pure_e106";
  if (hasW203) return "pure_w203";
  return "other_e2xx";
}

export function emptyToolCounts(): Record<BucketKey, number> {
  return {
    allow: 0,
    pure_e106: 0,
    pure_w203: 0,
    mixed_e106_w203: 0,
    safety_redline: 0,
    manual_w204: 0,
    other_e2xx: 0,
  };
}

export function sumTargetPool(
  counts: Record<"bash" | "codemode", Record<BucketKey, number>>,
): number {
  const sum = (r: Record<BucketKey, number>) => r.pure_e106 + r.pure_w203 + r.mixed_e106_w203;
  return sum(counts.bash) + sum(counts.codemode);
}

export function verifyPartitionSnapshotImpl(
  expectedDigest: string,
  actualDigest: string,
  expectedCounts: Readonly<Record<string, Readonly<Record<string, number>>>>,
  actualCounts: Readonly<Record<string, Readonly<Record<string, number>>>>,
): readonly string[] {
  const errors: string[] = [];
  if (actualDigest !== expectedDigest) {
    errors.push(`activePartitionDigest mismatch: got ${actualDigest}, expected ${expectedDigest}`);
  }
  for (const tool of ["bash", "codemode"] as const) {
    const expRow = expectedCounts[tool] ?? {};
    const actRow = actualCounts[tool] ?? {};
    for (const bucket of Object.keys(emptyToolCounts()) as BucketKey[]) {
      if ((actRow[bucket] ?? -1) !== (expRow[bucket] ?? -2)) {
        errors.push(
          `active partition count drift ${tool}.${bucket}: got ${actRow[bucket]} != ${expRow[bucket]}`,
        );
      }
    }
  }
  return errors;
}

export function extractCodesFromReason(reason: string): string[] {
  const codes: string[] = [];
  for (const line of reason.split("\n")) {
    if (line.trim().length === 0) continue;
    try {
      const obj = JSON.parse(line) as { code?: unknown };
      if (typeof obj.code === "string" && !codes.includes(obj.code)) codes.push(obj.code);
    } catch (err) {
      void err;
    }
  }
  return codes;
}

export function verifyManifestFiles(
  repoRoot: string,
  manifestDir: string,
  manifestPath: string,
): {
  readonly ok: boolean;
  readonly manifest?: FrozenManifest;
  readonly errors: readonly string[];
} {
  const errors: string[] = [];
  for (const [name, expectedSha] of Object.entries(PINNED_MANIFEST_HASHES)) {
    const abs = path.join(manifestDir, name);
    const rel = path.relative(repoRoot, abs);
    const ls = Bun.spawnSync(["git", "ls-files", "--error-unmatch", rel], {
      cwd: repoRoot,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (ls.exitCode !== 0) errors.push(`manifest not tracked in Git index: ${rel}`);
    if (!existsSync(abs)) {
      errors.push(`missing pinned manifest: ${rel}`);
      continue;
    }
    const gotSha = sha256Buf(readFileSync(abs));
    if (gotSha !== expectedSha) {
      errors.push(`manifest sha256 mismatch for ${name}: got ${gotSha}, expected ${expectedSha}`);
    }
  }
  if (!existsSync(manifestPath)) {
    return { ok: false, errors: [...errors, `missing manifest: ${manifestPath}`] };
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as FrozenManifest;
  if (manifest.admissionRuleRev !== "v2-r11") {
    errors.push(`expected admissionRuleRev v2-r11, got ${manifest.admissionRuleRev}`);
  }
  if (manifest.sourceFileSha256 !== undefined) {
    for (const [relSrc, expectedSha] of Object.entries(manifest.sourceFileSha256)) {
      const absSrc = path.join(repoRoot, relSrc);
      if (!existsSync(absSrc)) {
        errors.push(`missing pinned classification source: ${relSrc}`);
        continue;
      }
      const gotSha = sha256Buf(readFileSync(absSrc));
      if (gotSha !== expectedSha) {
        errors.push(`classification source changed without manifest bump: ${relSrc}`);
      }
    }
  } else {
    errors.push("manifest missing sourceFileSha256 map");
  }
  return { ok: errors.length === 0, manifest, errors };
}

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
  readonly pinnedCwd?: string;
  readonly activePartitionDigest?: string;
  readonly sourceFileSha256?: Readonly<Record<string, string>>;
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
    readonly frozenHeadCommit: string;
    readonly frozenHeadTargetPoolTotal: number;
    readonly frozenHeadBlockedPartition: Readonly<Record<string, Readonly<Record<string, number>>>>;
    readonly activeTargetPoolTotal: number;
    readonly activeBlockedPartition: Readonly<Record<string, Readonly<Record<string, number>>>>;
    readonly frozenHeadMinusActiveCount: number;
    readonly activeMinusFrozenHeadCount: number;
    readonly withinTargetBucketTransitionCount: number;
  };
}

export function runSevenFaultInjectionTests(
  verifyBatchGate?: (
    records: readonly Parameters<typeof verifyAuthorizedRewritePreservation>[0][],
  ) => boolean,
): {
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

  // 2. tampered 'baz' W203 (WITHOUT precommittedExpected!) AND tampered rg pattern/file
  const tamperedSd = verifyIndependentBashWitness(
    "sed -i s/foo/bar/g notes.txt",
    "sd -F -- foo baz notes.txt",
    [
      {
        code: "W203",
        startOffset: 0,
        endOffset: 28,
        before: "sed -i s/foo/bar/g notes.txt",
        after: "sd -F -- foo baz notes.txt",
      },
    ],
  );
  const tamperedRg = verifyIndependentBashWitness(
    "grep -F foo a.txt",
    "rg --no-config --encoding=none --color=never --no-heading -N -I -F -- bar b.txt",
    [
      {
        code: "W203",
        startOffset: 0,
        endOffset: 17,
        before: "grep -F foo a.txt",
        after: "rg --no-config --encoding=none --color=never --no-heading -N -I -F -- bar b.txt",
      },
    ],
  );
  if (!tamperedSd.ok && !tamperedRg.ok) rejected++;
  else
    errors.push(
      "fault-injection #2 (tampered sd 'baz' / rg pat+file without expected) not rejected",
    );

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

  // 6. tampered outer tools.read path a->b AND dropped outer tools.read call in codemode
  const dropCall = verifyIndependentCodemodeWitness(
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
  );
  const alterOuter = verifyIndependentCodemodeWitness(
    'await tools.read({ path: "a" });\nawait tools.bash({ command: "g++ a.cpp | head" });',
    'await tools.read({ path: "b" });\nawait tools.bash({ command: "set -o pipefail; g++ a.cpp | head" });',
    [
      {
        code: "E106",
        startOffset: 61,
        endOffset: 77,
        before: "g++ a.cpp | head",
        after: "set -o pipefail; g++ a.cpp | head",
      },
    ],
  );
  const movedAllow = verifyIndependentCodemodeWitness(
    '// cm-allow[W204]: ok\nawait tools.bash({ command: "g++ a.cpp | head" });',
    'await tools.bash({ command: "set -o pipefail; g++ a.cpp | head" });\n// cm-allow[W204]: ok',
    [
      {
        code: "E106",
        startOffset: 51,
        endOffset: 67,
        before: "g++ a.cpp | head",
        after: "set -o pipefail; g++ a.cpp | head",
      },
    ],
  );
  if (!dropCall.ok && !alterOuter.ok && !movedAllow.ok) rejected++;
  else
    errors.push("fault-injection #6 (dropped/altered outer call or moved cm-allow) not rejected");

  // 7. whole batch of live W203 returned allowed unchanged (x' == x) must fail batch gate
  const unchangedBatch: Parameters<typeof verifyAuthorizedRewritePreservation>[0][] = [
    "grep -F foo a.txt",
    "grep -F -h foo a.txt",
    "sed -i s/foo/bar/g notes.txt",
  ].map((cmd) => ({
    toolName: "bash",
    rawInput: cmd,
    actualCandidate: cmd,
    appliedFixes: [],
    offBeforeDenied: true,
    offBeforeCodes: ["W203"],
    onAllowed: true,
    offAfterAllowed: true,
    secondPassAllowed: true,
    secondPassOutput: cmd,
    syntaxOracleOk: true,
  }));
  const batchRejected =
    verifyBatchGate !== undefined
      ? !verifyBatchGate(unchangedBatch)
      : unchangedBatch.every((r) => !verifyAuthorizedRewritePreservation(r).ok);
  if (batchRejected) rejected++;
  else errors.push("fault-injection #7 (all W203 unchanged batch x'==x) was not rejected");

  return { rejected, errors };
}

export function makePortablePartitionState(manifest: FrozenManifest) {
  return {
    ok: true as const,
    partition: {
      manifest,
      totalGatedCalls: 0,
      validBashCmCalls: 0,
      skippedInvalidLines: 0,
      frozenHeadTargetPool: manifest.dualBaselineSpec.frozenHeadTargetPoolTotal,
      activeTargetPool: manifest.dualBaselineSpec.activeTargetPoolTotal,
      activePartitionDigest: "portable-skipped",
      admittedPayloads: [] as const,
      layer1Ms: 0,
    },
    errors: [] as const,
  };
}

export function formatReplayReportImpl(
  ok: boolean,
  partition: {
    readonly manifest: FrozenManifest;
    readonly frozenHeadTargetPool: number;
    readonly activeTargetPool: number;
    readonly activePartitionDigest: string;
    readonly layer1Ms: number;
  },
  cf: {
    readonly admittedTotal: number;
    readonly sVerifiedCount: number;
    readonly liftPct: number;
    readonly faultInjectionsRejected: number;
    readonly livePositivesVerified: number;
  },
  oracles: {
    readonly liveW203Pairs: number;
    readonly ptyGrepCombos: number;
    readonly e106Pairs: number;
    readonly negativeFixtures: number;
    readonly pipeByteDiffs: number;
    readonly ptyByteDiffs: number;
    readonly drift: { readonly ok: boolean; readonly witnessSrcImports: number };
  },
  layer2Ms: number,
  layer3Ms: number,
  errors: readonly string[],
): string {
  return JSON.stringify(
    {
      ok,
      ruleRev: partition.manifest.admissionRuleRev,
      frozenHeadTargetPool: partition.frozenHeadTargetPool,
      activeTargetPool: partition.activeTargetPool,
      activePartitionDigest: partition.activePartitionDigest,
      sVerified: `${cf.sVerifiedCount}/${cf.admittedTotal}`,
      liftPct: Number(cf.liftPct.toFixed(2)),
      livePositivesVerified: cf.livePositivesVerified,
      faultInjectionsRejected: cf.faultInjectionsRejected,
      liveW203Pairs: oracles.liveW203Pairs,
      ptyGrepCombos: oracles.ptyGrepCombos,
      e106Pairs: oracles.e106Pairs,
      negativeFixtures: oracles.negativeFixtures,
      pipeByteDiffs: oracles.pipeByteDiffs,
      ptyByteDiffs: oracles.ptyByteDiffs,
      driftOk: oracles.drift.ok,
      witnessSrcImports: oracles.drift.witnessSrcImports,
      timingsMs: {
        layer1: Number(partition.layer1Ms.toFixed(1)),
        layer2: Number(layer2Ms.toFixed(1)),
        layer3: Number(layer3Ms.toFixed(1)),
        total: Number((partition.layer1Ms + layer2Ms + layer3Ms).toFixed(1)),
      },
      errors,
    },
    null,
    2,
  );
}
