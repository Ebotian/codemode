// PURE L0 LEAF WITNESS (mod.verify_witness)
// INVARIANT: Ce = 0 — imports ONLY `typescript` and `node:*`.
// ZERO direct or transitive imports from `src/**` or `integrations/**`.
import { createHash } from "node:crypto";
import ts from "typescript";

export interface WitnessFixRecord {
  readonly code: "E106" | "W203" | "TS_ERASE";
  readonly startOffset: number;
  readonly endOffset: number;
  readonly before: string;
  readonly after: string;
}

export interface WitnessClosedToken {
  readonly raw: string;
  readonly value: string;
  readonly form: "A" | "B" | "C";
}

export interface WitnessClosedScan {
  readonly ok: boolean;
  readonly tokens: readonly WitnessClosedToken[];
  readonly startOffset: number;
  readonly endOffset: number;
  readonly trailingComment: string;
  readonly reason?: string;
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
  readonly secondPassOutput: string;
  readonly exemptionsBefore?: readonly string[];
  readonly exemptionsAfter?: readonly string[];
  readonly syntaxOracleOk: boolean;
  readonly deferLayer1W203?: boolean;
}

const INPUT_FORM_A = /^[A-Za-z0-9_./:=+-]+$/;
const REQUIRED_RG_PREFIX = [
  "rg",
  "--no-config",
  "--encoding=none",
  "--color=never",
  "--no-heading",
] as const;

export function scanIndependentClosedW203(rawCmd: string): WitnessClosedScan {
  if (rawCmd.includes("\n") || rawCmd.includes("\r") || rawCmd.includes("\0")) {
    return {
      ok: false,
      tokens: [],
      startOffset: 0,
      endOffset: 0,
      trailingComment: "",
      reason: "command not single-line or contains NUL",
    };
  }
  const n = rawCmd.length;
  let i = 0;
  while (i < n && (rawCmd[i] === " " || rawCmd[i] === "\t")) i++;
  if (i >= n || rawCmd[i] === "#") {
    return {
      ok: false,
      tokens: [],
      startOffset: 0,
      endOffset: 0,
      trailingComment: "",
      reason: "empty or leading comment",
    };
  }
  const tokens: WitnessClosedToken[] = [];
  let endOffset = i;
  let trailingComment = "";

  while (i < n) {
    while (i < n && (rawCmd[i] === " " || rawCmd[i] === "\t")) i++;
    if (i >= n) break;
    if (rawCmd[i] === "#") {
      if (i === 0 || (rawCmd[i - 1] !== " " && rawCmd[i - 1] !== "\t")) {
        return {
          ok: false,
          tokens: [],
          startOffset: 0,
          endOffset: 0,
          trailingComment: "",
          reason: "comment touches token",
        };
      }
      trailingComment = rawCmd.slice(i);
      break;
    }
    const start = i;
    const ch = rawCmd[i] ?? "";
    if (ch === "'" || ch === '"') {
      const q = ch;
      i++;
      while (i < n && rawCmd[i] !== q) {
        const inner = rawCmd[i] ?? "";
        if (inner === "\r" || inner === "\n" || inner === "\0") {
          return {
            ok: false,
            tokens: [],
            startOffset: 0,
            endOffset: 0,
            trailingComment: "",
            reason: "control char in quoted token",
          };
        }
        if (q === '"' && (inner === "\\" || inner === "$" || inner === "`")) {
          return {
            ok: false,
            tokens: [],
            startOffset: 0,
            endOffset: 0,
            trailingComment: "",
            reason: "escape/expansion in Form C token",
          };
        }
        i++;
      }
      if (i >= n) {
        return {
          ok: false,
          tokens: [],
          startOffset: 0,
          endOffset: 0,
          trailingComment: "",
          reason: "unterminated quoted token",
        };
      }
      i++;
      if (i < n && rawCmd[i] !== " " && rawCmd[i] !== "\t") {
        return {
          ok: false,
          tokens: [],
          startOffset: 0,
          endOffset: 0,
          trailingComment: "",
          reason: "adjacent char after quoted token",
        };
      }
      const raw = rawCmd.slice(start, i);
      tokens.push({ raw, value: raw.slice(1, -1), form: q === "'" ? "B" : "C" });
      endOffset = i;
      continue;
    }
    while (i < n && rawCmd[i] !== " " && rawCmd[i] !== "\t") i++;
    const raw = rawCmd.slice(start, i);
    if (!INPUT_FORM_A.test(raw)) {
      return {
        ok: false,
        tokens: [],
        startOffset: 0,
        endOffset: 0,
        trailingComment: "",
        reason: `raw token outside Closed 3-Form grammar: ${raw.slice(0, 32)}`,
      };
    }
    tokens.push({ raw, value: raw, form: "A" });
    endOffset = i;
  }
  if (tokens.length === 0) {
    return {
      ok: false,
      tokens: [],
      startOffset: 0,
      endOffset: 0,
      trailingComment: "",
      reason: "no tokens",
    };
  }
  return {
    ok: true,
    tokens,
    startOffset: rawCmd.indexOf(tokens[0]?.raw ?? ""),
    endOffset,
    trailingComment,
  };
}

function tokenizePosixOutputCommand(cmd: string): {
  readonly ok: boolean;
  readonly argv: readonly string[];
  readonly trailingComment: string;
} {
  if (cmd.includes("\n") || cmd.includes("\r") || cmd.includes("\0")) {
    return { ok: false, argv: [], trailingComment: "" };
  }
  const argv: string[] = [];
  let trailingComment = "";
  let i = 0;
  const n = cmd.length;
  while (i < n) {
    while (i < n && (cmd[i] === " " || cmd[i] === "\t")) i++;
    if (i >= n) break;
    if (cmd[i] === "#") {
      trailingComment = cmd.slice(i);
      break;
    }
    let val = "";
    while (i < n && cmd[i] !== " " && cmd[i] !== "\t") {
      const ch = cmd[i] ?? "";
      if (ch === "'") {
        i++;
        while (i < n && cmd[i] !== "'") {
          val += cmd[i] ?? "";
          i++;
        }
        if (i >= n) return { ok: false, argv: [], trailingComment: "" };
        i++;
      } else if (ch === "\\") {
        if (i + 1 >= n) return { ok: false, argv: [], trailingComment: "" };
        val += cmd[i + 1] ?? "";
        i += 2;
      } else if (/[A-Za-z0-9_./:=+-]/.test(ch)) {
        val += ch;
        i++;
      } else {
        return { ok: false, argv: [], trailingComment: "" };
      }
    }
    argv.push(val);
  }
  return { ok: true, argv, trailingComment };
}

export function verifyIndependentBashWitness(
  rawCmd: string,
  candidateCmd: string,
  appliedFixes: readonly WitnessFixRecord[],
): WitnessCheckResult {
  if (appliedFixes.length === 0) {
    return { ok: false, failedConjunction: 7, reason: "no applied fixes recorded" };
  }
  const hasE106 = appliedFixes.some((f) => f.code === "E106");
  const hasW203 = appliedFixes.some((f) => f.code === "W203");
  if (hasE106 && !hasW203) {
    const expected = `set -o pipefail; ${rawCmd}`;
    if (candidateCmd !== expected) {
      return {
        ok: false,
        failedConjunction: 7,
        reason: `E106 mismatch: expected exact 'set -o pipefail; ' + rawCmd`,
      };
    }
    return { ok: true };
  }
  if (hasW203) {
    const inScan = scanIndependentClosedW203(rawCmd);
    if (!inScan.ok) {
      return {
        ok: false,
        failedConjunction: 7,
        reason: `input W203 rejected by independent witness: ${inScan.reason ?? "invalid"}`,
      };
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
    const inHead = inScan.tokens[0]?.value ?? "";
    if (inHead === "grep") {
      if (outTok.argv.length < REQUIRED_RG_PREFIX.length) {
        return { ok: false, failedConjunction: 7, reason: "rg output missing required flags" };
      }
      for (let i = 0; i < REQUIRED_RG_PREFIX.length; i++) {
        if (outTok.argv[i] !== REQUIRED_RG_PREFIX[i]) {
          return {
            ok: false,
            failedConjunction: 7,
            reason: `rg output missing invariant flag '${REQUIRED_RG_PREFIX[i]}'`,
          };
        }
      }
      return { ok: true };
    }
    if (inHead === "sed") {
      if (outTok.argv[0] !== "sd" || outTok.argv[1] !== "-F" || outTok.argv[2] !== "--") {
        return { ok: false, failedConjunction: 7, reason: "sd output missing 'sd -F --' prefix" };
      }
      // Verify file operands match exact input tail
      const inVals = inScan.tokens.map((t) => t.value);
      const exprIdx = inVals[2] === "--" ? 3 : 2;
      const expectedFiles = inVals.slice(exprIdx + 1);
      const actualFiles = outTok.argv.slice(5);
      if (
        expectedFiles.length !== actualFiles.length ||
        expectedFiles.some((f, idx) => f !== actualFiles[idx])
      ) {
        return { ok: false, failedConjunction: 7, reason: "sd target file list mismatch" };
      }
      return { ok: true };
    }
    return { ok: false, failedConjunction: 7, reason: `unexpected W203 head '${inHead}'` };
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
  const rawAllows = extractCmAllowOffsets(rawCode);
  const candAllows = extractCmAllowOffsets(candidateCode);
  if (rawAllows.length !== candAllows.length) {
    return { ok: false, failedConjunction: 7, reason: "cm-allow comment count altered" };
  }
  for (let i = 0; i < rawAllows.length; i++) {
    const rawText = rawAllows[i]?.split(":").slice(1).join(":") ?? "";
    const candText = candAllows[i]?.split(":").slice(1).join(":") ?? "";
    if (rawText !== candText) {
      return { ok: false, failedConjunction: 7, reason: "cm-allow comment text altered" };
    }
  }
  const rawCalls = extractToolsCalls(rawCode, true);
  const candCalls = extractToolsCalls(candidateCode, false);
  if (rawCalls.length !== candCalls.length || rawCalls.some((c, i) => c !== candCalls[i])) {
    return { ok: false, failedConjunction: 7, reason: "outer tools.* call order/count altered" };
  }
  for (const f of appliedFixes) {
    if (f.code === "E106") {
      if (f.after !== `set -o pipefail; ${f.before}`) {
        return { ok: false, failedConjunction: 7, reason: "codemode E106 fix not exact prefix" };
      }
      if (!candidateCode.includes(f.after)) {
        return { ok: false, failedConjunction: 7, reason: "codemode E106 fix missing in output" };
      }
    }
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
  // Conjunction 4: 1-step idempotence
  if (rec.secondPassOutput !== rec.actualCandidate) {
    return { ok: false, failedConjunction: 4, reason: "rewrite is not idempotent" };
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
