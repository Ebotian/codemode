// PURE L0 LEAF WITNESS (mod.verify_witness)
// INVARIANT: Ce = 0 — imports ONLY `typescript` and `node:*`.
// ZERO direct or transitive imports from `src/**` or `integrations/**`.
import { createHash } from "node:crypto";
import ts from "typescript";
import {
  buildExpectedGrepArgv,
  buildExpectedSedArgv,
  sameStringList,
  scanIndependentClosedW203Impl,
  tokenizePosixOutputCommand,
  type WitnessClosedScan,
  type WitnessClosedToken,
} from "./witness-argv.ts";

export type { WitnessClosedScan, WitnessClosedToken };

export interface WitnessFixRecord {
  readonly code: "E106" | "W203" | "TS_ERASE";
  readonly startOffset: number;
  readonly endOffset: number;
  readonly before: string;
  readonly after: string;
}

export interface WitnessCheckResult {
  readonly ok: boolean;
  readonly failedConjunction?: number;
  readonly reason?: string;
}

export interface RewriteVerificationRecord {
  readonly toolName: "bash" | "codemode";
  readonly rawInput: string;
  readonly actualCandidate: string;
  readonly precommittedExpected?: string;
  readonly appliedFixes: readonly WitnessFixRecord[];
  readonly expectedInputSha256?: string;
  readonly expectedDenyCodes?: readonly string[];
  readonly offBeforeDenied: boolean;
  readonly offBeforeCodes: readonly string[];
  readonly onAllowed: boolean;
  readonly offAfterAllowed: boolean;
  readonly secondPassAllowed?: boolean;
  readonly secondPassOutput: string;
  readonly exemptionsBefore?: readonly string[];
  readonly exemptionsAfter?: readonly string[];
  readonly syntaxOracleOk: boolean;
  readonly deferLayer1W203?: boolean;
}

export function scanIndependentClosedW203(rawCmd: string): WitnessClosedScan {
  return scanIndependentClosedW203Impl(rawCmd);
}

export function verifyIndependentBashWitness(
  rawCmd: string,
  candidateCmd: string,
  appliedFixes: readonly WitnessFixRecord[],
): WitnessCheckResult {
  if (appliedFixes.length !== 1) {
    return { ok: false, failedConjunction: 7, reason: "expected exactly 1 bash fix record" };
  }
  const fix = appliedFixes[0];
  if (
    fix === undefined ||
    !Number.isSafeInteger(fix.startOffset) ||
    !Number.isSafeInteger(fix.endOffset) ||
    fix.startOffset < 0 ||
    fix.endOffset < fix.startOffset ||
    fix.endOffset > rawCmd.length ||
    rawCmd.slice(fix.startOffset, fix.endOffset) !== fix.before
  ) {
    return { ok: false, failedConjunction: 7, reason: "fix span invalid or mismatches rawCmd" };
  }
  const spliced = `${rawCmd.slice(0, fix.startOffset)}${fix.after}${rawCmd.slice(fix.endOffset)}`;
  if (spliced !== candidateCmd) {
    return { ok: false, failedConjunction: 7, reason: "fix splice does not reconstruct candidate" };
  }
  if (fix.code === "E106") {
    const expected = `set -o pipefail; ${rawCmd}`;
    if (candidateCmd !== expected || fix.startOffset !== 0 || fix.endOffset !== rawCmd.length) {
      return {
        ok: false,
        failedConjunction: 7,
        reason: "E106 mismatch: expected exact 'set -o pipefail; ' + rawCmd",
      };
    }
    return { ok: true };
  }
  if (fix.code === "W203") {
    const inScan = scanIndependentClosedW203(rawCmd);
    if (!inScan.ok) {
      return {
        ok: false,
        failedConjunction: 7,
        reason: `input W203 rejected by independent witness: ${inScan.reason ?? "invalid"}`,
      };
    }
    if (fix.startOffset !== inScan.startOffset || fix.endOffset !== inScan.endOffset) {
      return { ok: false, failedConjunction: 7, reason: "W203 fix span != token bounds" };
    }
    const outTok = tokenizePosixOutputCommand(candidateCmd);
    if (!outTok.ok) {
      return {
        ok: false,
        failedConjunction: 7,
        reason: "output W203 failed POSIX literal-quote re-tokenization",
      };
    }
    if (outTok.trailingComment !== inScan.trailingComment) {
      return {
        ok: false,
        failedConjunction: 7,
        reason: `trailing comment drift: '${inScan.trailingComment}' vs '${outTok.trailingComment}'`,
      };
    }
    const inVals = inScan.tokens.map((t) => t.value);
    const inHead = inVals[0] ?? "";
    const expectedArgv =
      inHead === "grep"
        ? buildExpectedGrepArgv(inVals)
        : inHead === "sed"
          ? buildExpectedSedArgv(inVals)
          : null;
    if (expectedArgv === null) {
      return { ok: false, failedConjunction: 7, reason: `invalid W203 command '${inHead}'` };
    }
    if (!sameStringList(outTok.argv, expectedArgv)) {
      return {
        ok: false,
        failedConjunction: 7,
        reason: `W203 argv mismatch: expected ${JSON.stringify(expectedArgv)}, got ${JSON.stringify(outTok.argv)}`,
      };
    }
    return { ok: true };
  }
  return { ok: false, failedConjunction: 7, reason: "unrecognized bash fix code" };
}

function extractCmAllowOffsets(code: string): readonly string[] {
  const out: string[] = [];
  const re = /\/\/\s*cm-(?:allow|next)\[[^\]]+\]:[^\r\n]*/g;
  let m = re.exec(code);
  while (m !== null) {
    out.push(`${m.index}:${m[0]}`);
    m = re.exec(code);
  }
  return out;
}

function extractToolsCalls(code: string, isTs: boolean): readonly string[] {
  const sf = ts.createSourceFile(
    isTs ? "c.ts" : "c.js",
    code,
    ts.ScriptTarget.ESNext,
    true,
    isTs ? ts.ScriptKind.TS : ts.ScriptKind.JS,
  );
  const calls: string[] = [];
  const visit = (n: ts.Node): void => {
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      ts.isIdentifier(n.expression.expression) &&
      n.expression.expression.text === "tools"
    ) {
      calls.push(n.expression.name.text);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return calls;
}

export function verifyIndependentCodemodeWitness(
  rawCode: string,
  candidateCode: string,
  appliedFixes: readonly WitnessFixRecord[],
): WitnessCheckResult {
  const rawOpt = /^\/\/\s*@options:[^\r\n]*/.exec(rawCode)?.[0] ?? "";
  const candOpt = /^\/\/\s*@options:[^\r\n]*/.exec(candidateCode)?.[0] ?? "";
  if (rawOpt !== candOpt) {
    return { ok: false, failedConjunction: 7, reason: "line-1 // @options: header altered" };
  }
  if (appliedFixes.length === 0) {
    return { ok: false, failedConjunction: 7, reason: "no codemode fix records" };
  }
  // Exact stage-ordered reconstruction proving all outer bytes remain untouched
  let rebuilt = rawCode;
  let idx = 0;
  const first = appliedFixes[0];
  if (first !== undefined && first.code === "TS_ERASE") {
    if (
      first.startOffset !== 0 ||
      first.endOffset !== rawCode.length ||
      first.before !== rawCode ||
      first.after.length !== rawCode.length
    ) {
      return { ok: false, failedConjunction: 7, reason: "invalid TS_ERASE fix span/length" };
    }
    rebuilt = first.after;
    idx = 1;
  }
  const e106Fixes = appliedFixes.slice(idx);
  const sorted = [...e106Fixes].sort((a, b) => a.startOffset - b.startOffset);
  let prevEnd = 0;
  for (const f of sorted) {
    if (f.code !== "E106") {
      return { ok: false, failedConjunction: 7, reason: `unexpected codemode fix ${f.code}` };
    }
    if (
      !Number.isSafeInteger(f.startOffset) ||
      !Number.isSafeInteger(f.endOffset) ||
      f.startOffset < prevEnd ||
      f.endOffset < f.startOffset ||
      f.endOffset > rebuilt.length ||
      rebuilt.slice(f.startOffset, f.endOffset) !== f.before ||
      f.after !== `set -o pipefail; ${f.before}`
    ) {
      return { ok: false, failedConjunction: 7, reason: "codemode E106 fix span/content invalid" };
    }
    prevEnd = f.endOffset;
  }
  for (let i = sorted.length - 1; i >= 0; i--) {
    const f = sorted[i];
    if (f !== undefined) {
      rebuilt = `${rebuilt.slice(0, f.startOffset)}${f.after}${rebuilt.slice(f.endOffset)}`;
    }
  }
  if (rebuilt !== candidateCode) {
    return {
      ok: false,
      failedConjunction: 7,
      reason: "codemode candidate diverges from patch reconstruction (outer bytes altered)",
    };
  }
  const rawAllows = extractCmAllowOffsets(rawCode);
  const candAllows = extractCmAllowOffsets(candidateCode);
  if (rawAllows.length !== candAllows.length) {
    return { ok: false, failedConjunction: 7, reason: "cm-allow comment count altered" };
  }
  for (let i = 0; i < rawAllows.length; i++) {
    const rawParts = (rawAllows[i] ?? "").split(":");
    const candParts = (candAllows[i] ?? "").split(":");
    const rawOff = Number.parseInt(rawParts[0] ?? "-1", 10);
    const candOff = Number.parseInt(candParts[0] ?? "-1", 10);
    const rawText = rawParts.slice(1).join(":");
    const candText = candParts.slice(1).join(":");
    if (rawText !== candText) {
      return { ok: false, failedConjunction: 7, reason: "cm-allow comment text altered" };
    }
    let expectedShift = 0;
    for (const f of sorted) {
      if (f.endOffset <= rawOff) expectedShift += f.after.length - f.before.length;
    }
    if (candOff !== rawOff + expectedShift) {
      return { ok: false, failedConjunction: 7, reason: "cm-allow comment offset shifted" };
    }
  }
  const rawCalls = extractToolsCalls(rawCode, true);
  const candCalls = extractToolsCalls(candidateCode, false);
  if (rawCalls.length !== candCalls.length || rawCalls.some((c, i) => c !== candCalls[i])) {
    return { ok: false, failedConjunction: 7, reason: "outer tools.* call order/count altered" };
  }
  return { ok: true };
}

export function verifyAuthorizedRewritePreservation(
  rec: RewriteVerificationRecord,
): WitnessCheckResult {
  // Conjunction 1: offBefore denied with matching input hash & expected code(s)
  if (!rec.offBeforeDenied) {
    return { ok: false, failedConjunction: 1, reason: "offBefore did not deny raw input" };
  }
  if (rec.expectedInputSha256 !== undefined) {
    const actualHash = createHash("sha256").update(rec.rawInput, "utf8").digest("hex");
    if (actualHash !== rec.expectedInputSha256) {
      return { ok: false, failedConjunction: 1, reason: "input sha256 mismatch" };
    }
  }
  if (rec.expectedDenyCodes?.some((c) => !rec.offBeforeCodes.includes(c))) {
    return { ok: false, failedConjunction: 1, reason: "expected deny code missing in offBefore" };
  }
  // Conjunction 2: on allowed with non-empty changed candidate & >= 1 fix record
  if (!rec.onAllowed) {
    return { ok: false, failedConjunction: 2, reason: "autofix=on did not allow candidate" };
  }
  if (!rec.deferLayer1W203) {
    if (
      rec.actualCandidate.length === 0 ||
      rec.actualCandidate === rec.rawInput ||
      rec.appliedFixes.length < 1
    ) {
      return {
        ok: false,
        failedConjunction: 2,
        reason: "candidate empty, unchanged (x' == x), or missing appliedFixes",
      };
    }
  }
  // Conjunction 3: offAfter re-check passes
  if (!rec.offAfterAllowed) {
    return { ok: false, failedConjunction: 3, reason: "offAfter re-check failed" };
  }
  // Conjunction 4: 1-step idempotence (second pass MUST be allowed and unchanged)
  if (rec.secondPassAllowed === false || rec.secondPassOutput !== rec.actualCandidate) {
    return {
      ok: false,
      failedConjunction: 4,
      reason: "rewrite is not idempotent or second pass was denied",
    };
  }
  // Conjunction 5: exemptions untouched
  if (rec.exemptionsBefore !== undefined && rec.exemptionsAfter !== undefined) {
    if (
      rec.exemptionsBefore.length !== rec.exemptionsAfter.length ||
      rec.exemptionsBefore.some((e, i) => e !== rec.exemptionsAfter?.[i])
    ) {
      return { ok: false, failedConjunction: 5, reason: "exemption comments altered" };
    }
  }
  // Conjunction 6: syntax oracle valid
  if (!rec.syntaxOracleOk) {
    return { ok: false, failedConjunction: 6, reason: "syntax oracle failed" };
  }
  // Conjunction 7: independent patch-preservation witness + pre-committed expected target
  if (rec.precommittedExpected !== undefined && rec.actualCandidate !== rec.precommittedExpected) {
    return {
      ok: false,
      failedConjunction: 7,
      reason: `candidate diverged from pre-committed expected string`,
    };
  }
  if (rec.deferLayer1W203) return { ok: true };
  return rec.toolName === "bash"
    ? verifyIndependentBashWitness(rec.rawInput, rec.actualCandidate, rec.appliedFixes)
    : verifyIndependentCodemodeWitness(rec.rawInput, rec.actualCandidate, rec.appliedFixes);
}
