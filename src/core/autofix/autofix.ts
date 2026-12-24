import { eraseCodemodeTypes } from "../../frontends/ts/erasable.ts";
import { invokeDirect } from "../../interaction/host/direct.ts";
import type { Verdict } from "../diagnostics/diagnostic.ts";
import { evaluateCodemode, evaluateCommand } from "../engine.ts";
import { tokenizePosixOutputLiteral } from "./admission-lex.ts";
import {
  type AppliedFixRecord,
  type AutofixResult,
  type AutofixShellOptions,
  applyDisjointPatches,
  blockingCodes,
  buildLineOffsetTable,
  collectDisjointShellPatches,
  collectStaticToolsBashPatches,
  R_MANUAL,
  R_SAFETY,
  sameArgv,
  type TextPatch,
} from "./autofix-patches.ts";

export {
  type AppliedFixRecord,
  type AutofixResult,
  type AutofixShellOptions,
  applyDisjointPatches,
  buildLineOffsetTable,
  collectDisjointShellPatches,
  R_MANUAL,
  R_SAFETY,
  type TextPatch,
};

/** Optional certificate-gated direct bypass hook (returns 0 B byte-identical bypass when uncertified). */
export function probeDirectInteractionBypass(command: string, cwd: string): string {
  const res = invokeDirect(
    {
      certificate: null,
      runtime: {
        hostVersion: "cm-0.3.0",
        modelId: "uncertified",
        quant: "none",
        templateSha256: "none",
        kvCacheType: "none",
        probeRev: 1,
        domainId: "direct-shell",
        nowUtc: "20261224T000000Z",
      },
      domains: [],
      kTotal: 1,
    },
    {
      callId: "autofix-direct",
      action: "exec",
      input: { command },
      vetoCodes: [],
      activeScope: {
        scopeId: "direct-shell",
        actor: "cm",
        cwd,
        epoch: 0,
        permissions: new Set(["read", "exec"]),
        expiresAtUtc: "20261231T000000Z",
      },
      candidates: [],
      nowUtc: "20261224T000000Z",
      rawLines: [command],
      budgetBytes: Buffer.byteLength(command, "utf8") + 64,
    },
  );
  return res.mode === "bypass" ? command : res.outputText;
}

export function autofixShellCommand(
  command: string,
  opts: AutofixShellOptions,
  _depth = 0,
  initialVerdict?: Verdict,
): AutofixResult {
  const evalInput = (cmd: string) =>
    evaluateCommand(
      {
        command: cmd,
        cwd: opts.cwd,
        ...(opts.boundary !== undefined ? { boundary: opts.boundary } : {}),
        ...(opts.availableTools !== undefined ? { availableTools: opts.availableTools } : {}),
      },
      opts.hookConfig,
    );

  const safeCommand = probeDirectInteractionBypass(command, opts.cwd);
  const v0 = initialVerdict ?? evalInput(safeCommand);
  if (v0.ok) {
    return { ok: true, changed: false, rewritten: safeCommand, fixes: [], deferredW203: false };
  }
  const codes = blockingCodes(v0.diagnostics);
  const collected = collectDisjointShellPatches(safeCommand, codes, opts);
  if (!collected.ok || collected.patches.length === 0) {
    return {
      ok: false,
      changed: false,
      rewritten: safeCommand,
      fixes: [],
      deferredW203: false,
      reason: collected.reason ?? "no admissible patch",
    };
  }
  const rewritten = applyDisjointPatches(safeCommand, collected.patches);
  if (collected.expectedArgv !== undefined) {
    const reparsed = tokenizePosixOutputLiteral(rewritten);
    if (
      !reparsed.ok ||
      !sameArgv(reparsed.argv, collected.expectedArgv) ||
      reparsed.trailingComment !== (collected.trailingComment ?? "")
    ) {
      return {
        ok: false,
        changed: false,
        rewritten: safeCommand,
        fixes: [],
        deferredW203: false,
        reason: "post-splice output argv or comment mismatch",
      };
    }
  }
  const v1 = evalInput(rewritten);
  if (!v1.ok) {
    return {
      ok: false,
      changed: false,
      rewritten: safeCommand,
      fixes: [],
      deferredW203: false,
      reason: `residual diagnostics after autofix: ${[...blockingCodes(v1.diagnostics)].join(",")}`,
    };
  }
  const fixes: AppliedFixRecord[] = collected.patches.map((p) => ({
    code: p.code,
    startOffset: p.startOffset,
    endOffset: p.endOffset,
    before: safeCommand.slice(p.startOffset, p.endOffset),
    after: p.replacement,
  }));
  return { ok: true, changed: rewritten !== safeCommand, rewritten, fixes, deferredW203: false };
}

export function autofixCodemodeScript(
  code: string,
  opts: AutofixShellOptions,
  hasRoConstraint = false,
  initialVerdict?: Verdict,
): AutofixResult {
  const evalCode = (src: string) =>
    evaluateCodemode(
      {
        code: src,
        sourceName: "codemode.js",
        cwd: opts.cwd,
        allowDynamicShell: true,
        checkStaticPathWrites: hasRoConstraint,
        ...(opts.boundary !== undefined ? { boundary: opts.boundary } : {}),
        ...(opts.availableTools !== undefined ? { availableTools: opts.availableTools } : {}),
      },
      opts.hookConfig,
    );

  const v0 = initialVerdict ?? evalCode(code);
  const v0Codes = blockingCodes(v0.diagnostics);
  for (const c of v0Codes) {
    if (R_SAFETY.has(c) || R_MANUAL.has(c)) {
      const kindLabel = R_SAFETY.has(c) ? "safety redline" : "manual rule";
      return {
        ok: false,
        changed: false,
        rewritten: code,
        fixes: [],
        deferredW203: false,
        diagnostics: v0.diagnostics,
        reason: `codemode blocked by ${kindLabel} ${c}`,
      };
    }
  }

  const fixes: AppliedFixRecord[] = [];
  let cur = code;

  // Step 1: TS type erasure (filesystem-independent)
  const erased = eraseCodemodeTypes(cur, "codemode.ts");
  if (!erased.ok) {
    return {
      ok: false,
      changed: false,
      rewritten: code,
      fixes: [],
      deferredW203: false,
      diagnostics: erased.diagnostics,
      reason: erased.diagnostics[0]?.message ?? "TS erasure rejected",
    };
  }
  if (erased.changed) {
    fixes.push({
      code: "TS_ERASE",
      startOffset: 0,
      endOffset: cur.length,
      before: cur,
      after: erased.code,
    });
    cur = erased.code;
  }

  // Step 2: Static E106 prefixing on confirmed host tools.bash literals; defer admissible W203 only
  const staticCollected = collectStaticToolsBashPatches(cur, opts);
  if (!staticCollected.ok) {
    return {
      ok: false,
      changed: false,
      rewritten: code,
      fixes: [],
      deferredW203: false,
      ...(staticCollected.diagnostics !== undefined
        ? { diagnostics: staticCollected.diagnostics }
        : {}),
      reason: staticCollected.reason ?? "codemode static patch rejected",
    };
  }
  if (staticCollected.patches.length > 0) {
    for (const p of staticCollected.patches) {
      fixes.push({
        code: p.code,
        startOffset: p.startOffset,
        endOffset: p.endOffset,
        before: cur.slice(p.startOffset, p.endOffset),
        after: p.replacement,
      });
    }
    cur = applyDisjointPatches(cur, staticCollected.patches);
  }

  const v1 = evalCode(cur);
  const residualBlocking = v1.diagnostics.filter(
    (d) =>
      d.severity === "error" &&
      !(d.code === "W203" && staticCollected.deferredLines.has(d.span.startLine)),
  );
  const deferredW203 = v1.diagnostics.some(
    (d) =>
      d.severity === "error" &&
      d.code === "W203" &&
      staticCollected.deferredLines.has(d.span.startLine),
  );
  if (residualBlocking.length > 0) {
    return {
      ok: false,
      changed: false,
      rewritten: code,
      fixes: [],
      deferredW203: false,
      diagnostics: residualBlocking,
      reason: `residual diagnostics in codemode: ${[...new Set(residualBlocking.map((d) => d.code))].join(",")}`,
    };
  }
  return { ok: true, changed: cur !== code, rewritten: cur, fixes, deferredW203 };
}
