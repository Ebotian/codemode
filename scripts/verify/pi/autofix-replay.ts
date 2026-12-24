// L7 mod.verify_replay — exact collapsed V_spec deps:
//   mod.verify_witness, mod.hook_pi_eval, mod.verify_oracles (Ce = 3)
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  evaluateParsedPiPayload,
  evaluatePiCallDiagnostics,
  type PiHookPolicy,
} from "../../../src/cli/hooks/pi/evaluate.ts";
import {
  type OracleSuiteResult,
  runAllOraclesAndDiffs,
  verifyQuickJsCompileOnly,
  verifyShellSyntaxOracles,
} from "./autofix-oracles.ts";
import {
  type BucketKey,
  classifyErrorCodesImpl,
  emptyToolCounts,
  extractCodesFromReason,
  type FrozenManifest,
  formatReplayReportImpl,
  type ManifestAdmittedCall,
  type ManifestSession,
  makePortablePartitionState,
  runSevenFaultInjectionTests,
  sha256Buf,
  sha256Text,
  sumTargetPool,
  verifyManifestFiles,
  verifyPartitionSnapshotImpl,
} from "./replay-faults.ts";
import { verifyAuthorizedRewritePreservation } from "./rewrite-witness.ts";

export type { FrozenManifest, ManifestAdmittedCall, ManifestSession };

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");
const MANIFEST_DIR = path.join(REPO_ROOT, "todo/20261223T053456Z-todo/scratch");
const MANIFEST_PATH = path.join(MANIFEST_DIR, "frozen-baseline-manifest.json");
const SESSIONS_ROOT = path.join(os.homedir(), ".pi/agent/sessions");
const GATED_NAMES = new Set(["bash", "codemode", "write", "edit"]);

export interface ExtractedCall {
  readonly callUid: string;
  readonly toolName: "bash" | "codemode";
  readonly activeKey: string;
  readonly rawText: string;
}

export interface PartitionResult {
  readonly manifest: FrozenManifest;
  readonly totalGatedCalls: number;
  readonly validBashCmCalls: number;
  readonly skippedInvalidLines: number;
  readonly frozenHeadTargetPool: number;
  readonly activeTargetPool: number;
  readonly activePartitionDigest: string;
  readonly admittedPayloads: readonly ExtractedCall[];
  readonly layer1Ms: number;
}

export interface CounterfactualResult {
  readonly admittedTotal: number;
  readonly sVerifiedCount: number;
  readonly liftPct: number;
  readonly faultInjectionsRejected: number;
  readonly livePositivesVerified: number;
  readonly errors: readonly string[];
}

export function classifyErrorCodes(codes: readonly string[]): BucketKey {
  return classifyErrorCodesImpl(codes);
}

export function verifyPartitionSnapshot(
  expectedDigest: string,
  actualDigest: string,
  expectedCounts: Readonly<Record<string, Readonly<Record<string, number>>>>,
  actualCounts: Readonly<Record<string, Readonly<Record<string, number>>>>,
): readonly string[] {
  return verifyPartitionSnapshotImpl(expectedDigest, actualDigest, expectedCounts, actualCounts);
}

export function loadAndVerifyFrozenManifest(): {
  readonly ok: boolean;
  readonly manifest?: FrozenManifest;
  readonly errors: readonly string[];
} {
  return verifyManifestFiles(REPO_ROOT, MANIFEST_DIR, MANIFEST_PATH);
}

export function partitionBaselineCorpus(manifest: FrozenManifest): {
  readonly ok: boolean;
  readonly partition: PartitionResult;
  readonly errors: readonly string[];
} {
  const t0 = performance.now();
  const errors: string[] = [];
  const admittedMap = new Map(manifest.admittedCalls.map((c) => [c.callUid, c]));
  const knownBad = new Set(
    manifest.knownInvalidJsonLines.map(
      (k) => `${k.sessionRelPath}#L${k.physicalLineNumber}:${k.lineSha256}`,
    ),
  );
  const evalCwd = manifest.pinnedCwd ?? REPO_ROOT;
  const offPolicy: PiHookPolicy = { ...manifest.pinnedPolicy, autofix: "off" };
  const activeCounts: Record<"bash" | "codemode", Record<BucketKey, number>> = {
    bash: emptyToolCounts(),
    codemode: emptyToolCounts(),
  };
  const digestLines: string[] = [];
  let totalGatedCalls = 0,
    validBashCmCalls = 0,
    skippedInvalidLines = 0;
  const admittedPayloads: ExtractedCall[] = [];

  for (const s of manifest.sessions) {
    const abs = path.join(SESSIONS_ROOT, s.relPath);
    if (!existsSync(abs)) {
      errors.push(`missing local session snapshot: ${s.relPath}`);
      continue;
    }
    const full = readFileSync(abs);
    if (full.byteLength < s.byteLength) {
      errors.push(`session truncated below pinned byteLength: ${s.relPath}`);
      continue;
    }
    const prefix = full.subarray(0, s.byteLength);
    if (sha256Buf(prefix) !== s.sha256) {
      errors.push(`session sha256 mismatch: ${s.relPath}`);
      continue;
    }
    const lines = prefix.toString("utf8").split("\n");
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li] ?? "";
      if (line.length === 0) continue;
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(line) as Record<string, unknown>;
      } catch (err) {
        void err;
        if (knownBad.has(`${s.relPath}#L${li + 1}:${sha256Text(line)}`)) {
          skippedInvalidLines++;
          continue;
        }
        errors.push(`unregistered invalid JSONL line: ${s.relPath}#L${li + 1}`);
        continue;
      }
      const msg = obj.message as { content?: unknown } | undefined;
      if (!Array.isArray(msg?.content)) continue;
      let rawIdx = 0,
        gatedIdx = 0;
      for (const item of msg.content) {
        const part = item as { type?: unknown; name?: unknown; arguments?: unknown };
        if (part?.type !== "toolCall") continue;
        const curRaw = rawIdx++;
        if (typeof part.name !== "string" || !GATED_NAMES.has(part.name)) continue;
        const curGated = gatedIdx++;
        totalGatedCalls++;
        if (part.name !== "bash" && part.name !== "codemode") continue;
        const args = part.arguments as Record<string, unknown> | undefined;
        const activeKey =
          part.name === "bash"
            ? typeof args?.command === "string"
              ? "command"
              : typeof args?.cmd === "string"
                ? "cmd"
                : ""
            : typeof args?.code === "string"
              ? "code"
              : typeof args?.script === "string"
                ? "script"
                : "";
        const rawText = activeKey.length > 0 ? String(args?.[activeKey] ?? "") : "";
        if (rawText.trim().length === 0) continue;
        validBashCmCalls++;
        const callUid = `${s.relPath}#L${li + 1}:g${curGated}:r${curRaw}`;
        const diagRes = evaluatePiCallDiagnostics({
          cwd: evalCwd,
          toolName: part.name,
          input: { [activeKey]: rawText },
          policy: offPolicy,
        });
        const bucket = classifyErrorCodes(diagRes.codes);
        activeCounts[part.name][bucket]++;
        digestLines.push(`${callUid}\t${part.name}\t${bucket}\t${diagRes.codes.join(",")}`);
        if (admittedMap.has(callUid))
          admittedPayloads.push({ callUid, toolName: part.name, activeKey, rawText });
      }
    }
  }

  digestLines.sort();
  const activePartitionDigest = sha256Text(digestLines.join("\n"));
  const activeTargetPool = sumTargetPool(activeCounts);
  const db = manifest.dualBaselineSpec;
  if (totalGatedCalls !== manifest.totals.totalCalls)
    errors.push(`totalGatedCalls ${totalGatedCalls} != ${manifest.totals.totalCalls}`);
  if (validBashCmCalls !== manifest.totals.validBashCmCalls)
    errors.push(`validBashCmCalls ${validBashCmCalls} != ${manifest.totals.validBashCmCalls}`);
  if (skippedInvalidLines !== manifest.totals.skippedKnownInvalidJsonLines)
    errors.push(
      `skippedInvalidLines ${skippedInvalidLines} != ${manifest.totals.skippedKnownInvalidJsonLines}`,
    );
  if (activeTargetPool !== db.activeTargetPoolTotal)
    errors.push(`recomputed activeTargetPool ${activeTargetPool} != ${db.activeTargetPoolTotal}`);
  if (
    db.frozenHeadTargetPoolTotal - db.frozenHeadMinusActiveCount + db.activeMinusFrozenHeadCount !==
    db.activeTargetPoolTotal
  ) {
    errors.push(
      `partition conservation violated: ${db.frozenHeadTargetPoolTotal}-${db.frozenHeadMinusActiveCount}+${db.activeMinusFrozenHeadCount} != ${db.activeTargetPoolTotal}`,
    );
  }
  errors.push(
    ...verifyPartitionSnapshot(
      manifest.activePartitionDigest ?? "",
      activePartitionDigest,
      db.activeBlockedPartition,
      activeCounts,
    ),
  );
  if (admittedPayloads.length !== manifest.totals.admittedTotal)
    errors.push(`admittedPayloads ${admittedPayloads.length} != ${manifest.totals.admittedTotal}`);

  return {
    ok: errors.length === 0,
    partition: {
      manifest,
      totalGatedCalls,
      validBashCmCalls,
      skippedInvalidLines,
      frozenHeadTargetPool: db.frozenHeadTargetPoolTotal,
      activeTargetPool,
      activePartitionDigest,
      admittedPayloads,
      layer1Ms: performance.now() - t0,
    },
    errors,
  };
}

export async function replayCorpusCounterfactual(
  partition: PartitionResult,
  oracles: OracleSuiteResult,
  skipHistorical = false,
): Promise<CounterfactualResult> {
  const errors: string[] = [];
  const { manifest, admittedPayloads } = partition;
  const offPolicy: PiHookPolicy = { ...manifest.pinnedPolicy, autofix: "off" };
  const onPolicy: PiHookPolicy = { ...manifest.pinnedPolicy, autofix: "on" };
  const metaByUid = new Map(manifest.admittedCalls.map((c) => [c.callUid, c]));

  let sVerifiedCount = 0;
  if (!skipHistorical) {
    const evalRows = admittedPayloads.map((call) => {
      const offBefore = evaluateParsedPiPayload({
        cwd: REPO_ROOT,
        toolName: call.toolName,
        input: { [call.activeKey]: call.rawText },
        policy: offPolicy,
      });
      const onRes = evaluateParsedPiPayload({
        cwd: REPO_ROOT,
        toolName: call.toolName,
        input: { [call.activeKey]: call.rawText },
        policy: onPolicy,
      });
      const candidate =
        onRes.decision === "allow" && onRes.rewrite !== undefined
          ? onRes.rewrite.value
          : call.rawText;
      const fixes =
        onRes.decision === "allow" && onRes.rewrite !== undefined ? onRes.rewrite.fixes : [];
      const offAfter = evaluateParsedPiPayload({
        cwd: REPO_ROOT,
        toolName: call.toolName,
        input: { [call.activeKey]: candidate },
        policy: offPolicy,
      });
      const secondPass = evaluateParsedPiPayload({
        cwd: REPO_ROOT,
        toolName: call.toolName,
        input: { [call.activeKey]: candidate },
        policy: onPolicy,
      });
      const secondOut =
        secondPass.decision === "allow" && secondPass.rewrite !== undefined
          ? secondPass.rewrite.value
          : candidate;
      return { call, offBefore, onRes, candidate, fixes, offAfter, secondPass, secondOut };
    });

    const bashCmds = evalRows.filter((r) => r.call.toolName === "bash").map((r) => r.candidate);
    const cmScripts = evalRows
      .filter((r) => r.call.toolName === "codemode")
      .map((r) => r.candidate);
    const bashSyn = verifyShellSyntaxOracles(bashCmds);
    const cmSyn = await verifyQuickJsCompileOnly(cmScripts);
    errors.push(...bashSyn.errors, ...cmSyn.errors);
    let bIdx = 0;
    let cIdx = 0;

    for (const row of evalRows) {
      const synOk =
        row.call.toolName === "bash"
          ? (bashSyn.results[bIdx++] ?? false)
          : (cmSyn.results[cIdx++] ?? false);
      const meta = metaByUid.get(row.call.callUid);
      const exBefore = row.offBefore.decision === "allow" ? (row.offBefore.exemptCodes ?? []) : [];
      const exAfter = row.onRes.decision === "allow" ? (row.onRes.exemptCodes ?? []) : [];
      const wRes = verifyAuthorizedRewritePreservation({
        toolName: row.call.toolName,
        rawInput: row.call.rawText,
        actualCandidate: row.candidate,
        appliedFixes: row.fixes,
        ...(meta !== undefined
          ? { expectedInputSha256: meta.inputSha256, expectedDenyCodes: meta.codes }
          : {}),
        offBeforeDenied: row.offBefore.decision === "deny",
        offBeforeCodes:
          row.offBefore.decision === "deny" ? extractCodesFromReason(row.offBefore.reason) : [],
        onAllowed: row.onRes.decision === "allow",
        offAfterAllowed: row.offAfter.decision === "allow",
        secondPassAllowed: row.secondPass.decision === "allow",
        secondPassOutput: row.secondOut,
        exemptionsBefore: exBefore,
        exemptionsAfter: exAfter,
        syntaxOracleOk: synOk,
      });
      if (wRes.ok) sVerifiedCount++;
      else {
        errors.push(
          `historical S_verified fail ${row.call.callUid}: c${wRes.failedConjunction} ${wRes.reason}`,
        );
      }
    }
  }

  let livePositivesVerified = 0;
  for (const pos of oracles.positiveCandidates) {
    const wRes = verifyAuthorizedRewritePreservation({
      toolName: pos.toolName,
      rawInput: pos.rawInput,
      actualCandidate: pos.actualCandidate,
      precommittedExpected: pos.precommittedExpected,
      appliedFixes: pos.appliedFixes,
      offBeforeDenied: pos.offBeforeDenied,
      offBeforeCodes: pos.offBeforeCodes,
      onAllowed: pos.onAllowed,
      offAfterAllowed: pos.offAfterAllowed,
      secondPassAllowed: pos.secondPassAllowed,
      secondPassOutput: pos.secondPassOutput,
      syntaxOracleOk: pos.syntaxOracleOk,
    });
    if (wRes.ok) livePositivesVerified++;
    else {
      errors.push(
        `live positive witness fail (${pos.name}): c${wRes.failedConjunction} ${wRes.reason}`,
      );
    }
  }

  const verifyBatchGate = (
    records: readonly Parameters<typeof verifyAuthorizedRewritePreservation>[0][],
  ): boolean =>
    records.length > 0 && records.every((rec) => verifyAuthorizedRewritePreservation(rec).ok);
  const faults = runSevenFaultInjectionTests(verifyBatchGate);
  errors.push(...faults.errors);

  const admittedTotal = skipHistorical ? 0 : admittedPayloads.length;
  const liftPct = admittedTotal > 0 ? (sVerifiedCount / admittedTotal) * 100 : 0;
  return {
    admittedTotal,
    sVerifiedCount,
    liftPct,
    faultInjectionsRejected: faults.rejected,
    livePositivesVerified,
    errors,
  };
}

export function assertReplayAndTimingGates(
  cf: CounterfactualResult,
  oracles: OracleSuiteResult,
  layer1Ms: number,
  layer2Ms: number,
  layer3Ms: number,
  portable = false,
): { readonly ok: boolean; readonly errors: readonly string[] } {
  const errors: string[] = [...cf.errors, ...oracles.errors];
  if (!portable && cf.sVerifiedCount < 51) {
    errors.push(`S_verified ${cf.sVerifiedCount}/${cf.admittedTotal} < 51 floor (95%)`);
  }
  if (cf.faultInjectionsRejected !== 7) {
    errors.push(`faultInjectionsRejected ${cf.faultInjectionsRejected} != 7`);
  }
  if (oracles.liveW203Pairs < 12) errors.push(`liveW203Pairs ${oracles.liveW203Pairs} < 12`);
  if (oracles.ptyGrepCombos < 24) errors.push(`ptyGrepCombos ${oracles.ptyGrepCombos} < 24`);
  if (oracles.e106Pairs < 4) errors.push(`e106Pairs ${oracles.e106Pairs} < 4`);
  if (oracles.negativeFixtures < 32) {
    errors.push(`negativeFixtures ${oracles.negativeFixtures} < 32`);
  }
  if (cf.livePositivesVerified !== oracles.positiveCandidates.length) {
    errors.push(
      `livePositivesVerified ${cf.livePositivesVerified} != ${oracles.positiveCandidates.length}`,
    );
  }
  if (oracles.pipeByteDiffs !== 0 || oracles.ptyByteDiffs !== 0) {
    errors.push(`byte diffs detected: pipe=${oracles.pipeByteDiffs} pty=${oracles.ptyByteDiffs}`);
  }
  const totalMs = layer1Ms + layer2Ms + layer3Ms;
  if (layer1Ms > 6000) errors.push(`Layer 1 budget exceeded: ${layer1Ms.toFixed(1)}ms > 6000ms`);
  if (layer2Ms > 4000) errors.push(`Layer 2 budget exceeded: ${layer2Ms.toFixed(1)}ms > 4000ms`);
  if (layer3Ms > 3000) errors.push(`Layer 3 budget exceeded: ${layer3Ms.toFixed(1)}ms > 3000ms`);
  if (totalMs > 12000) errors.push(`Total budget exceeded: ${totalMs.toFixed(1)}ms > 12000ms`);
  return { ok: errors.length === 0, errors };
}

export function formatReplayReport(
  ok: boolean,
  partition: PartitionResult,
  cf: CounterfactualResult,
  oracles: OracleSuiteResult,
  layer2Ms: number,
  layer3Ms: number,
  errors: readonly string[],
): string {
  return formatReplayReportImpl(ok, partition, cf, oracles, layer2Ms, layer3Ms, errors);
}

export async function runAutofixVerificationSuite(portable = false): Promise<number> {
  const loaded = loadAndVerifyFrozenManifest();
  if (!loaded.ok || loaded.manifest === undefined) {
    process.stderr.write(`${JSON.stringify({ ok: false, errors: loaded.errors })}\n`);
    return 1;
  }
  const part = portable
    ? makePortablePartitionState(loaded.manifest)
    : partitionBaselineCorpus(loaded.manifest);
  const tLayer2 = performance.now();
  const oracles = await runAllOraclesAndDiffs();
  const layer2Ms = performance.now() - tLayer2;
  const tLayer3 = performance.now();
  const cf = await replayCorpusCounterfactual(part.partition, oracles, portable);
  const layer3Ms = performance.now() - tLayer3;
  const gate = assertReplayAndTimingGates(
    cf,
    oracles,
    part.partition.layer1Ms,
    layer2Ms,
    layer3Ms,
    portable,
  );
  const allErrors = [...part.errors, ...gate.errors];
  const ok = part.ok && gate.ok;
  process.stdout.write(
    `${formatReplayReport(ok, part.partition, cf, oracles, layer2Ms, layer3Ms, allErrors)}\n`,
  );
  return ok ? 0 : 1;
}

if (import.meta.main) {
  const portable = process.argv.includes("--portable");
  runAutofixVerificationSuite(portable).then((code) => process.exit(code));
}
