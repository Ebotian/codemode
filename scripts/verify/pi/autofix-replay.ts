// L7 mod.verify_replay — exact collapsed V_spec deps:
//   mod.verify_witness, mod.hook_pi_eval, mod.verify_oracles (Ce = 3)
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { evaluateParsedPiPayload, type PiHookPolicy } from "../../../src/cli/hooks/pi/evaluate.ts";
import { type OracleSuiteResult, runAllOraclesAndDiffs } from "./autofix-oracles.ts";
import {
  type FrozenManifest,
  type ManifestAdmittedCall,
  type ManifestSession,
  runSevenFaultInjectionTests,
} from "./replay-faults.ts";
import { verifyAuthorizedRewritePreservation } from "./rewrite-witness.ts";

export type { FrozenManifest, ManifestAdmittedCall, ManifestSession };

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");
const MANIFEST_DIR = path.join(REPO_ROOT, "20261223T053456Z-todo/scratch");
const MANIFEST_PATH = path.join(MANIFEST_DIR, "frozen-baseline-manifest.json");
const SESSIONS_ROOT = path.join(os.homedir(), ".pi/agent/sessions");
const GATED_NAMES = new Set(["bash", "codemode", "write", "edit"]);

const TRACKED_MANIFESTS = [
  "frozen-baseline-manifest.json",
  "frozen-baseline-manifest-v2-r9.json",
  "frozen-baseline-manifest-v2-r8.json",
  "frozen-baseline-manifest-v2-r7.json",
  "frozen-baseline-manifest-v2-r6.json",
] as const;

const EXPECTED_V2R10_SHA256 = "f54527fa6d6939ae3a77f2bef0f14046252088db5f43ed27cd5ccda24ba63a4c";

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

function sha256Buf(buf: Uint8Array): string {
  return createHash("sha256").update(buf).digest("hex");
}

function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function extractCodesFromReason(reason: string): string[] {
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

export function loadAndVerifyFrozenManifest(): {
  readonly ok: boolean;
  readonly manifest?: FrozenManifest;
  readonly errors: readonly string[];
} {
  const errors: string[] = [];
  for (const name of TRACKED_MANIFESTS) {
    const abs = path.join(MANIFEST_DIR, name);
    const rel = path.relative(REPO_ROOT, abs);
    const ls = Bun.spawnSync(["git", "ls-files", "--error-unmatch", rel], {
      cwd: REPO_ROOT,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (ls.exitCode !== 0) errors.push(`manifest not tracked in Git index: ${rel}`);
  }
  if (!existsSync(MANIFEST_PATH)) {
    return { ok: false, errors: [...errors, `missing manifest: ${MANIFEST_PATH}`] };
  }
  const rawBytes = readFileSync(MANIFEST_PATH);
  const digest = sha256Buf(rawBytes);
  if (digest !== EXPECTED_V2R10_SHA256) {
    errors.push(`v2-r10 manifest sha256 mismatch: got ${digest}`);
  }
  const manifest = JSON.parse(rawBytes.toString("utf8")) as FrozenManifest;
  if (manifest.admissionRuleRev !== "v2-r10") {
    errors.push(`expected admissionRuleRev v2-r10, got ${manifest.admissionRuleRev}`);
  }
  return { ok: errors.length === 0, manifest, errors };
}

export function partitionBaselineCorpus(manifest: FrozenManifest): {
  readonly ok: boolean;
  readonly partition: PartitionResult;
  readonly errors: readonly string[];
} {
  const t0 = performance.now();
  const errors: string[] = [];
  const admittedMap = new Map<string, ManifestAdmittedCall>();
  for (const c of manifest.admittedCalls) admittedMap.set(c.callUid, c);
  const knownBad = new Set(
    manifest.knownInvalidJsonLines.map(
      (k) => `${k.sessionRelPath}#L${k.physicalLineNumber}:${k.lineSha256}`,
    ),
  );

  let totalGatedCalls = 0;
  let validBashCmCalls = 0;
  let skippedInvalidLines = 0;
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
        const key = `${s.relPath}#L${li + 1}:${sha256Text(line)}`;
        if (knownBad.has(key)) {
          skippedInvalidLines++;
          continue;
        }
        errors.push(`unregistered invalid JSONL line: ${s.relPath}#L${li + 1}`);
        continue;
      }
      const msg = obj.message as { content?: unknown } | undefined;
      if (!Array.isArray(msg?.content)) continue;
      let rawIdx = 0;
      let gatedIdx = 0;
      for (const item of msg.content) {
        const part = item as { type?: unknown; name?: unknown; arguments?: unknown };
        if (part?.type !== "toolCall") continue;
        const curRaw = rawIdx++;
        if (typeof part.name !== "string" || !GATED_NAMES.has(part.name)) continue;
        const curGated = gatedIdx++;
        totalGatedCalls++;
        const args = part.arguments as Record<string, unknown> | undefined;
        if (part.name === "bash" || part.name === "codemode") {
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
          if (rawText.trim().length > 0) {
            validBashCmCalls++;
            const callUid = `${s.relPath}#L${li + 1}:g${curGated}:r${curRaw}`;
            if (admittedMap.has(callUid)) {
              admittedPayloads.push({ callUid, toolName: part.name, activeKey, rawText });
            }
          }
        }
      }
    }
  }

  const db = manifest.dualBaselineSpec;
  if (totalGatedCalls !== manifest.totals.totalCalls) {
    errors.push(`totalGatedCalls ${totalGatedCalls} != ${manifest.totals.totalCalls}`);
  }
  if (validBashCmCalls !== manifest.totals.validBashCmCalls) {
    errors.push(`validBashCmCalls ${validBashCmCalls} != ${manifest.totals.validBashCmCalls}`);
  }
  if (skippedInvalidLines !== manifest.totals.skippedKnownInvalidJsonLines) {
    errors.push(
      `skippedInvalidLines ${skippedInvalidLines} != ${manifest.totals.skippedKnownInvalidJsonLines}`,
    );
  }
  if (db.frozenHeadTargetPoolTotal !== 8703 || db.activeTargetPoolTotal !== 8697) {
    errors.push("dual-baseline targetPool totals diverged from 8703/8697");
  }
  if (
    db.frozenHeadMinusActiveCount !== 8 ||
    db.activeMinusFrozenHeadCount !== 2 ||
    db.withinTargetBucketTransitionCount !== 6
  ) {
    errors.push("dual-baseline symmetric diff counts diverged from 8/2/6");
  }
  if (admittedPayloads.length !== 53) {
    errors.push(`admittedPayloads ${admittedPayloads.length} != 53`);
  }

  const layer1Ms = performance.now() - t0;
  return {
    ok: errors.length === 0,
    partition: {
      manifest,
      totalGatedCalls,
      validBashCmCalls,
      skippedInvalidLines,
      admittedPayloads,
      layer1Ms,
    },
    errors,
  };
}

export function replayCorpusCounterfactual(
  partition: PartitionResult,
  oracles: OracleSuiteResult,
): CounterfactualResult {
  const errors: string[] = [];
  const { manifest, admittedPayloads } = partition;
  const offPolicy: PiHookPolicy = { ...manifest.pinnedPolicy, autofix: "off" };
  const onPolicy: PiHookPolicy = { ...manifest.pinnedPolicy, autofix: "on" };
  const metaByUid = new Map(manifest.admittedCalls.map((c) => [c.callUid, c]));

  let sVerifiedCount = 0;
  for (const call of admittedPayloads) {
    const meta = metaByUid.get(call.callUid);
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

    const wRes = verifyAuthorizedRewritePreservation({
      toolName: call.toolName,
      rawInput: call.rawText,
      actualCandidate: candidate,
      appliedFixes: fixes,
      ...(meta !== undefined
        ? { expectedInputSha256: meta.inputSha256, expectedDenyCodes: meta.codes }
        : {}),
      offBeforeDenied: offBefore.decision === "deny",
      offBeforeCodes: offBefore.decision === "deny" ? extractCodesFromReason(offBefore.reason) : [],
      onAllowed: onRes.decision === "allow",
      offAfterAllowed: offAfter.decision === "allow",
      secondPassOutput: secondOut,
      syntaxOracleOk: true,
    });
    if (wRes.ok) sVerifiedCount++;
    else {
      errors.push(
        `historical S_verified fail ${call.callUid}: c${wRes.failedConjunction} ${wRes.reason}`,
      );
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

  const faults = runSevenFaultInjectionTests();
  errors.push(...faults.errors);

  const admittedTotal = admittedPayloads.length;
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
): { readonly ok: boolean; readonly errors: readonly string[] } {
  const errors: string[] = [...cf.errors, ...oracles.errors];
  if (cf.sVerifiedCount < 51) errors.push(`S_verified ${cf.sVerifiedCount}/53 < 51 floor (95%)`);
  if (cf.faultInjectionsRejected !== 7) {
    errors.push(`faultInjectionsRejected ${cf.faultInjectionsRejected} != 7`);
  }
  if (oracles.liveW203Pairs < 12) errors.push(`liveW203Pairs ${oracles.liveW203Pairs} < 12`);
  if (oracles.ptyGrepCombos < 24) errors.push(`ptyGrepCombos ${oracles.ptyGrepCombos} < 24`);
  if (oracles.e106Pairs < 4) errors.push(`e106Pairs ${oracles.e106Pairs} < 4`);
  if (oracles.negativeFixtures < 32) {
    errors.push(`negativeFixtures ${oracles.negativeFixtures} < 32`);
  }
  if (oracles.pipeByteDiffs !== 0 || oracles.ptyByteDiffs !== 0) {
    errors.push(`byte diffs detected: pipe=${oracles.pipeByteDiffs} pty=${oracles.ptyByteDiffs}`);
  }
  const totalMs = layer1Ms + layer2Ms + layer3Ms;
  if (layer1Ms > 3000) errors.push(`Layer 1 budget exceeded: ${layer1Ms.toFixed(1)}ms > 3000ms`);
  if (layer2Ms > 4000) errors.push(`Layer 2 budget exceeded: ${layer2Ms.toFixed(1)}ms > 4000ms`);
  if (layer3Ms > 3000) errors.push(`Layer 3 budget exceeded: ${layer3Ms.toFixed(1)}ms > 3000ms`);
  if (totalMs > 10000) errors.push(`Total budget exceeded: ${totalMs.toFixed(1)}ms > 10000ms`);
  return { ok: errors.length === 0, errors };
}

export function formatReplayReport(
  ok: boolean,
  cf: CounterfactualResult,
  oracles: OracleSuiteResult,
  layer1Ms: number,
  layer2Ms: number,
  layer3Ms: number,
  errors: readonly string[],
): string {
  return JSON.stringify(
    {
      ok,
      ruleRev: "v2-r10",
      frozenHeadTargetPool: 8703,
      activeTargetPool: 8697,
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
        layer1: Number(layer1Ms.toFixed(1)),
        layer2: Number(layer2Ms.toFixed(1)),
        layer3: Number(layer3Ms.toFixed(1)),
        total: Number((layer1Ms + layer2Ms + layer3Ms).toFixed(1)),
      },
      errors,
    },
    null,
    2,
  );
}

export async function runAutofixVerificationSuite(): Promise<number> {
  const loaded = loadAndVerifyFrozenManifest();
  if (!loaded.ok || loaded.manifest === undefined) {
    process.stderr.write(`${JSON.stringify({ ok: false, errors: loaded.errors })}\n`);
    return 1;
  }
  const part = partitionBaselineCorpus(loaded.manifest);
  const tLayer2 = performance.now();
  const oracles = await runAllOraclesAndDiffs();
  const layer2Ms = performance.now() - tLayer2;
  const tLayer3 = performance.now();
  const cf = replayCorpusCounterfactual(part.partition, oracles);
  const layer3Ms = performance.now() - tLayer3;
  const gate = assertReplayAndTimingGates(cf, oracles, part.partition.layer1Ms, layer2Ms, layer3Ms);
  const allErrors = [...part.errors, ...gate.errors];
  const ok = part.ok && gate.ok;
  process.stdout.write(
    `${formatReplayReport(ok, cf, oracles, part.partition.layer1Ms, layer2Ms, layer3Ms, allErrors)}\n`,
  );
  return ok ? 0 : 1;
}

if (import.meta.main) {
  runAutofixVerificationSuite().then((code) => process.exit(code));
}
