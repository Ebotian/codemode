import ts from "typescript";
import { eraseCodemodeTypes } from "../../frontends/ts/erasable.ts";
import { isHostToolsReference } from "../../frontends/ts/helpers.ts";
import type { BoundaryContext } from "../boundary.ts";
import type { DiagnosticCode } from "../codes.ts";
import type { ToolAvailabilityOverride } from "../config/tool-probe.ts";
import type { CmConfig } from "../config.ts";
import type { Diagnostic, Verdict } from "../diagnostics/diagnostic.ts";
import { evaluateCodemode, evaluateCommand } from "../engine.ts";
import { extractCodemodeAllowCodes } from "../pragma/codemode.ts";
import {
  checkAdmissibleW203,
  checkSinglePipelineE106Scope,
  isStaticallyDeferrableW203,
} from "./admission.ts";
import { tokenizePosixOutputLiteral } from "./admission-lex.ts";

export const R_SAFETY: ReadonlySet<DiagnosticCode> = new Set([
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

export const R_MANUAL: ReadonlySet<DiagnosticCode> = new Set(["W204", "E201", "E202"]);

export interface TextPatch {
  readonly startOffset: number;
  readonly endOffset: number;
  readonly replacement: string;
  readonly code: "E106" | "W203" | "TS_ERASE";
}

export interface AppliedFixRecord {
  readonly code: "E106" | "W203" | "TS_ERASE";
  readonly startOffset: number;
  readonly endOffset: number;
  readonly before: string;
  readonly after: string;
}

export interface AutofixShellOptions {
  readonly cwd: string;
  readonly cwdUncertain?: boolean;
  readonly boundary?: BoundaryContext;
  readonly hookConfig: CmConfig;
  readonly availableTools?: ToolAvailabilityOverride;
  readonly allowW203?: boolean;
  readonly env?: NodeJS.ProcessEnv;
}

export interface AutofixResult {
  readonly ok: boolean;
  readonly changed: boolean;
  readonly rewritten: string;
  readonly fixes: readonly AppliedFixRecord[];
  readonly deferredW203: boolean;
  readonly diagnostics?: readonly Diagnostic[];
  readonly reason?: string;
}

export function buildLineOffsetTable(source: string): number[] {
  const starts: number[] = [0];
  for (let i = 0; i < source.length; i++) {
    if (source[i] === "\n") starts.push(i + 1);
  }
  return starts;
}

export function applyDisjointPatches(source: string, patches: readonly TextPatch[]): string {
  if (patches.length === 0) return source;
  const sorted = [...patches].sort((a, b) => a.startOffset - b.startOffset);
  let prevEnd = 0;
  for (const p of sorted) {
    if (p.startOffset < prevEnd || p.endOffset < p.startOffset || p.endOffset > source.length) {
      throw new Error("overlapping or out-of-bounds patch span");
    }
    prevEnd = p.endOffset;
  }
  let out = source;
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    if (p === undefined) continue;
    out = `${out.slice(0, p.startOffset)}${p.replacement}${out.slice(p.endOffset)}`;
  }
  return out;
}

export function collectDisjointShellPatches(
  command: string,
  codes: ReadonlySet<DiagnosticCode>,
  opts: AutofixShellOptions,
): {
  readonly ok: boolean;
  readonly patches: readonly TextPatch[];
  readonly expectedArgv?: readonly string[];
  readonly trailingComment?: string;
  readonly reason?: string;
} {
  for (const c of codes) {
    if (R_SAFETY.has(c)) {
      return { ok: false, patches: [], reason: `blocked by safety redline ${c}` };
    }
  }
  for (const c of codes) {
    if (R_MANUAL.has(c)) {
      return { ok: false, patches: [], reason: `manual-only rule ${c}` };
    }
  }
  const hasE106 = codes.has("E106");
  const hasW203 = codes.has("W203");
  if (!hasE106 && !hasW203) return { ok: true, patches: [] };
  if (hasE106 && hasW203) {
    // Mixed single-command E106 + W203: only safe if standalone E106 prefix applies
    const e106 = checkSinglePipelineE106Scope(command, opts.env);
    if (!e106.admissible || e106.replacement === undefined) {
      return { ok: false, patches: [], reason: e106.reason ?? "mixed E106+W203 inadmissible" };
    }
    return {
      ok: true,
      patches: [
        {
          startOffset: 0,
          endOffset: command.length,
          replacement: e106.replacement,
          code: "E106",
        },
      ],
    };
  }
  if (hasE106) {
    const e106 = checkSinglePipelineE106Scope(command, opts.env);
    if (!e106.admissible || e106.replacement === undefined) {
      return { ok: false, patches: [], reason: e106.reason ?? "E106 inadmissible" };
    }
    return {
      ok: true,
      patches: [
        {
          startOffset: 0,
          endOffset: command.length,
          replacement: e106.replacement,
          code: "E106",
        },
      ],
    };
  }
  if (opts.allowW203 === false) {
    return { ok: false, patches: [], reason: "W203 autofix disabled in this layer" };
  }
  const w203 = checkAdmissibleW203(command, {
    cwd: opts.cwd,
    ...(opts.cwdUncertain === true ? { cwdUncertain: true } : {}),
    ...(opts.env !== undefined ? { env: opts.env } : {}),
  });
  if (
    !w203.admissible ||
    w203.startOffset === undefined ||
    w203.endOffset === undefined ||
    w203.replacement === undefined
  ) {
    return { ok: false, patches: [], reason: w203.reason ?? "W203 inadmissible" };
  }
  return {
    ok: true,
    patches: [
      {
        startOffset: w203.startOffset,
        endOffset: w203.endOffset,
        replacement: w203.replacement,
        code: "W203",
      },
    ],
    ...(w203.expectedArgv !== undefined ? { expectedArgv: w203.expectedArgv } : {}),
    ...(w203.trailingComment !== undefined ? { trailingComment: w203.trailingComment } : {}),
  };
}

function sameArgv(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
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

  const v0 = initialVerdict ?? evalInput(command);
  if (v0.ok) {
    return { ok: true, changed: false, rewritten: command, fixes: [], deferredW203: false };
  }
  const codes = new Set<DiagnosticCode>(v0.diagnostics.map((d) => d.code));
  const collected = collectDisjointShellPatches(command, codes, opts);
  if (!collected.ok || collected.patches.length === 0) {
    return {
      ok: false,
      changed: false,
      rewritten: command,
      fixes: [],
      deferredW203: false,
      reason: collected.reason ?? "no admissible patch",
    };
  }
  const rewritten = applyDisjointPatches(command, collected.patches);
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
        rewritten: command,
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
      rewritten: command,
      fixes: [],
      deferredW203: false,
      reason: `residual diagnostics after autofix: ${[...new Set(v1.diagnostics.map((d) => d.code))].join(",")}`,
    };
  }
  const fixes: AppliedFixRecord[] = collected.patches.map((p) => ({
    code: p.code,
    startOffset: p.startOffset,
    endOffset: p.endOffset,
    before: command.slice(p.startOffset, p.endOffset),
    after: p.replacement,
  }));
  return { ok: true, changed: rewritten !== command, rewritten, fixes, deferredW203: false };
}

const BASH_PROP_KEYS = new Set(["command", "cmd", "CommandLine"]);

function collectStaticToolsBashPatches(
  code: string,
  opts: AutofixShellOptions,
): {
  readonly ok: boolean;
  readonly patches: readonly TextPatch[];
  readonly deferredLines: ReadonlySet<number>;
  readonly diagnostics?: readonly Diagnostic[];
  readonly reason?: string;
} {
  const sf = ts.createSourceFile(
    "codemode.js",
    code,
    ts.ScriptTarget.ESNext,
    true,
    ts.ScriptKind.JS,
  );
  const patches: TextPatch[] = [];
  const deferredLines = new Set<number>();
  const outerAllow = new Set<string>(
    extractCodemodeAllowCodes(code, opts.hookConfig.toolPriority.hookGate !== "strict"),
  );
  let failReason: string | undefined;
  let failDiags: readonly Diagnostic[] | undefined;

  const visit = (node: ts.Node): void => {
    if (failReason !== undefined) return;
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "bash" &&
      isHostToolsReference(sf, node.expression.expression) &&
      node.arguments.length >= 1
    ) {
      const arg0 = node.arguments[0];
      if (arg0 !== undefined && ts.isObjectLiteralExpression(arg0)) {
        for (const prop of arg0.properties) {
          if (!ts.isPropertyAssignment(prop)) continue;
          const pName =
            ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : "";
          if (!BASH_PROP_KEYS.has(pName)) continue;
          const init = prop.initializer;
          if (!ts.isStringLiteral(init) && !ts.isNoSubstitutionTemplateLiteral(init)) continue;
          const cmd = init.text;
          const v = evaluateCommand(
            {
              command: cmd,
              cwd: opts.cwd,
              ...(opts.boundary !== undefined ? { boundary: opts.boundary } : {}),
              ...(opts.availableTools !== undefined ? { availableTools: opts.availableTools } : {}),
            },
            opts.hookConfig,
          );
          if (v.ok) continue;
          const codes = new Set<DiagnosticCode>(v.diagnostics.map((d) => d.code));
          for (const c of codes) {
            if (R_SAFETY.has(c) || (R_MANUAL.has(c) && !outerAllow.has(c))) {
              failReason = `codemode tools.bash blocked by ${c}`;
              failDiags = v.diagnostics;
              return;
            }
          }
          if (codes.has("E106")) {
            const e106 = checkSinglePipelineE106Scope(cmd, opts.env);
            if (!e106.admissible || e106.replacement === undefined) {
              failReason = e106.reason ?? "codemode E106 inadmissible";
              failDiags = v.diagnostics;
              return;
            }
            const rawStart = init.getStart(sf) + 1;
            const rawEnd = init.getEnd() - 1;
            patches.push({
              startOffset: rawStart,
              endOffset: rawEnd,
              replacement: `set -o pipefail; ${code.slice(rawStart, rawEnd)}`,
              code: "E106",
            });
          } else if (codes.has("W203") && !outerAllow.has("W203")) {
            // Only defer file-state-dependent W203 candidates; reject static exclusions immediately
            if (!isStaticallyDeferrableW203(cmd, opts.env)) {
              failReason = "static W203 command inside tools.bash is inadmissible";
              failDiags = v.diagnostics;
              return;
            }
            deferredLines.add(sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  if (failReason !== undefined) {
    return {
      ok: false,
      patches: [],
      deferredLines,
      ...(failDiags !== undefined ? { diagnostics: failDiags } : {}),
      reason: failReason,
    };
  }
  return { ok: true, patches, deferredLines };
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
  const v0Codes = new Set<DiagnosticCode>(v0.diagnostics.map((d) => d.code));
  for (const c of v0Codes) {
    if (R_SAFETY.has(c)) {
      return {
        ok: false,
        changed: false,
        rewritten: code,
        fixes: [],
        deferredW203: false,
        diagnostics: v0.diagnostics,
        reason: `codemode blocked by safety redline ${c}`,
      };
    }
    if (R_MANUAL.has(c)) {
      return {
        ok: false,
        changed: false,
        rewritten: code,
        fixes: [],
        deferredW203: false,
        diagnostics: v0.diagnostics,
        reason: `codemode blocked by manual rule ${c}`,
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
    (d) => !(d.code === "W203" && staticCollected.deferredLines.has(d.span.startLine)),
  );
  const deferredW203 = v1.diagnostics.some(
    (d) => d.code === "W203" && staticCollected.deferredLines.has(d.span.startLine),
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
