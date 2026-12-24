import ts from "typescript";
import { isHostToolsReference } from "../../frontends/ts/helpers.ts";
import type { BoundaryContext } from "../boundary.ts";
import type { DiagnosticCode } from "../codes.ts";
import type { ToolAvailabilityOverride } from "../config/tool-probe.ts";
import type { CmConfig } from "../config.ts";
import type { Diagnostic } from "../diagnostics/diagnostic.ts";
import { evaluateCommand } from "../engine.ts";
import { extractCodemodeAllowCodes } from "../pragma/codemode.ts";
import {
  checkAdmissibleW203,
  checkSinglePipelineE106Scope,
  isStaticallyDeferrableW203,
} from "./admission.ts";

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

export function blockingCodes(diags: readonly Diagnostic[]): Set<DiagnosticCode> {
  return new Set(diags.filter((d) => d.severity === "error").map((d) => d.code));
}

export function sameArgv(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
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

const BASH_PROP_KEYS = new Set(["command", "cmd", "CommandLine"]);

export function collectStaticToolsBashPatches(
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
          const codes = blockingCodes(v.diagnostics);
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
