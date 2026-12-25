import { readFileSync } from "node:fs";
import path from "node:path";
import { unwrapShellScript } from "../frontends/shell/unwrap.ts";
import { evaluateShellBoundary } from "../rules/shell/boundary.ts";
import { evaluateShellHygiene } from "../rules/shell/hygiene.ts";
import { evaluateShellToolchain } from "../rules/shell/toolchain.ts";
import { evaluateCodeFile, evaluateCodeSnippet } from "../rules/ts/code.ts";
import { type BoundaryContext, buildBoundaryContext, checkWriteBoundary } from "./boundary.ts";
import type { DiagnosticCode } from "./codes.ts";
import type { ToolAvailabilityOverride } from "./config/tool-probe.ts";
import { type CmConfig, type ContractEditMode, resolveEffectiveSeverity } from "./config.ts";
import {
  type Diagnostic,
  formatFileRepro,
  formatShellRepro,
  makeVerdict,
  type SourceSpan,
  type Verdict,
} from "./diagnostics/diagnostic.ts";
import { applyShellPragmas } from "./pragma/shell.ts";

export interface CommandEvalInput {
  readonly command: string;
  readonly cwd: string;
  readonly only?: DiagnosticCode;
  readonly strict?: boolean;
  readonly boundary?: BoundaryContext;
  readonly availableTools?: ToolAvailabilityOverride;
}

export interface FileEvalInput {
  readonly filePath: string;
  readonly content?: string;
  readonly cwd: string;
  readonly only?: DiagnosticCode;
  readonly strict?: boolean;
}

export interface CodemodeEvalInput {
  readonly code: string;
  readonly sourceName?: string;
  readonly cwd: string;
  readonly only?: DiagnosticCode;
  readonly strict?: boolean;
  readonly boundary?: BoundaryContext;
  readonly availableTools?: ToolAvailabilityOverride;
  readonly allowDynamicShell?: boolean;
  readonly checkStaticPathWrites?: boolean;
}

export interface PathWriteEvalInput {
  readonly filePath: string;
  readonly cwd: string;
  readonly only?: DiagnosticCode;
  readonly strict?: boolean;
  readonly mode?: ContractEditMode;
  readonly boundary?: BoundaryContext;
}

function finalizeDiagnostics(
  raw: readonly Diagnostic[],
  config: CmConfig,
  strict: boolean,
  only?: DiagnosticCode,
): Verdict {
  const out: Diagnostic[] = [];
  for (const d of raw) {
    if (only !== undefined && d.code !== only) {
      continue;
    }
    const effective = resolveEffectiveSeverity(d.code, config, strict);
    if (effective === "off") {
      continue;
    }
    out.push({
      ...d,
      severity: effective,
    });
  }
  return makeVerdict(out);
}

function resolveBoundaryOrFail(
  cwd: string,
  config: CmConfig,
  provided?: BoundaryContext,
):
  | { readonly ok: true; readonly boundary: BoundaryContext }
  | { readonly ok: false; readonly error: string } {
  if (provided !== undefined) {
    return { ok: true, boundary: provided };
  }
  return buildBoundaryContext(cwd, config.readonly, config.tddmathcheck);
}

function evaluateCommandRaw(
  command: string,
  cwd: string,
  config: CmConfig,
  boundary: BoundaryContext,
  only: DiagnosticCode | undefined,
  sourceName: string,
  availableTools?: ToolAvailabilityOverride,
  allowDynamicShell = false,
): readonly Diagnostic[] {
  const unwrapped = unwrapShellScript(command, cwd, sourceName);
  const diagnostics: Diagnostic[] = [];
  let cachedRepro: string | undefined;
  const getRepro = (): string => {
    if (cachedRepro === undefined) {
      cachedRepro = formatShellRepro(command);
    }
    return cachedRepro;
  };

  for (const issue of unwrapped.issues) {
    diagnostics.push({
      code: issue.code,
      severity: "error",
      span: issue.span,
      message: issue.message,
      snippet: issue.snippet,
      fix: "fix unmatched quotes, subshells, or heredoc delimiters",
      repro: getRepro(),
    });
  }

  const shellDiags = applyShellPragmas(
    [
      ...evaluateShellHygiene(unwrapped.commands, unwrapped.inlineScripts, command),
      ...evaluateShellToolchain(unwrapped.commands, config, command, only, availableTools),
      ...evaluateShellBoundary(unwrapped.commands, boundary, command),
    ],
    unwrapped.comments,
    command,
    config.toolPriority.hookGate !== "strict",
  );
  diagnostics.push(...shellDiags);

  for (const script of unwrapped.inlineScripts) {
    if (script.lang !== "ts") continue;
    const inlineDiags = evaluateCodeSnippet({
      sourceName: `${sourceName}:inline`,
      code: script.code,
      config,
      ...(allowDynamicShell ? { allowDynamicShell: true } : {}),
      checkEmbeddedCommand: (embeddedCmd, _span) =>
        evaluateCommandRaw(
          embeddedCmd,
          script.cwd,
          config,
          boundary,
          only,
          sourceName,
          availableTools,
          allowDynamicShell,
        ),
    });
    for (const d of inlineDiags) {
      diagnostics.push({
        ...d,
        span: script.span,
        repro: getRepro(),
      });
    }
  }

  return diagnostics;
}

export function evaluateCommand(input: CommandEvalInput, config: CmConfig): Verdict {
  const bRes = resolveBoundaryOrFail(input.cwd, config, input.boundary);
  if (!bRes.ok) {
    const span: SourceSpan = { source: "bash", startLine: 1, startCol: 1, endLine: 1, endCol: 1 };
    return finalizeDiagnostics(
      [
        {
          code: "E302",
          severity: "error",
          span,
          message: bRes.error,
          repro: formatShellRepro(input.command),
        },
      ],
      config,
      input.strict ?? false,
      input.only,
    );
  }
  const raw = evaluateCommandRaw(
    input.command,
    input.cwd,
    config,
    bRes.boundary,
    input.only,
    "bash",
    input.availableTools,
  );
  return finalizeDiagnostics(raw, config, input.strict ?? false, input.only);
}

export function evaluateFile(input: FileEvalInput, config: CmConfig): Verdict {
  const absPath = path.resolve(input.cwd, input.filePath);
  const displayPath = path.relative(input.cwd, absPath) || input.filePath;
  const content = input.content ?? readFileSync(absPath, "utf8");
  const raw = evaluateCodeFile({
    filePath: displayPath,
    content,
    config,
  });
  return finalizeDiagnostics(raw, config, input.strict ?? false, input.only);
}

export function evaluateCodemode(input: CodemodeEvalInput, config: CmConfig): Verdict {
  const bRes = resolveBoundaryOrFail(input.cwd, config, input.boundary);
  if (!bRes.ok) {
    const src = input.sourceName ?? "codemode.ts";
    return finalizeDiagnostics(
      [
        {
          code: "E302",
          severity: "error",
          span: { source: src, startLine: 1, startCol: 1, endLine: 1, endCol: 1 },
          message: bRes.error,
          repro: formatShellRepro(input.code),
        },
      ],
      config,
      input.strict ?? false,
      input.only,
    );
  }
  const src = input.sourceName ?? "codemode.ts";
  const raw = evaluateCodeSnippet({
    sourceName: src,
    code: input.code,
    config,
    ...(input.allowDynamicShell !== undefined
      ? { allowDynamicShell: input.allowDynamicShell }
      : {}),
    checkEmbeddedCommand: (embeddedCmd, innerSpan) => {
      const diags = evaluateCommandRaw(
        embeddedCmd,
        input.cwd,
        config,
        bRes.boundary,
        input.only,
        src,
        input.availableTools,
        input.allowDynamicShell === true,
      );
      return diags.map((d) => ({
        ...d,
        span: innerSpan,
      }));
    },
    ...(input.checkStaticPathWrites === true
      ? {
          checkEmbeddedPathWrite: (filePath, innerSpan) =>
            evaluatePathWrite(
              {
                filePath,
                cwd: input.cwd,
                boundary: bRes.boundary,
                ...(input.strict !== undefined ? { strict: input.strict } : {}),
                ...(input.only !== undefined ? { only: input.only } : {}),
                mode: config.boundary.contractEdit,
              },
              config,
            ).diagnostics.map((d) => ({
              ...d,
              span: innerSpan,
            })),
        }
      : {}),
  });
  return finalizeDiagnostics(raw, config, input.strict ?? false, input.only);
}

export function evaluatePathWrite(input: PathWriteEvalInput, config: CmConfig): Verdict {
  const bRes = resolveBoundaryOrFail(input.cwd, config, input.boundary);
  const span: SourceSpan = {
    source: input.filePath,
    startLine: 1,
    startCol: 1,
    endLine: 1,
    endCol: 1,
  };
  if (!bRes.ok) {
    return finalizeDiagnostics(
      [
        {
          code: "E302",
          severity: "error",
          span,
          message: bRes.error,
          repro: formatFileRepro(input.filePath, "E302"),
        },
      ],
      config,
      input.strict ?? false,
      input.only,
    );
  }
  const hit = checkWriteBoundary(input.filePath, input.cwd, bRes.boundary);
  if (hit === null) {
    return makeVerdict([]);
  }
  const effectiveMode: ContractEditMode =
    input.strict === true ? "strict" : (input.mode ?? config.boundary.contractEdit);
  if (hit.tier === "contract" && effectiveMode === "sidecar") {
    if (input.only !== undefined && input.only !== hit.code) {
      return makeVerdict([]);
    }
    return makeVerdict([
      {
        code: hit.code,
        severity: "warn",
        span,
        message: `contract path '${hit.normalizedPath}' modified (sidecar-audited)`,
        notes: [
          hit.reason,
          "audited via git diff and tddmathcheck pin drift; run 'cm audit' to review",
        ],
        fix: `review with 'git diff -- ${hit.normalizedPath}' or revert with 'git restore -- ${hit.normalizedPath}'`,
        repro: "cm audit",
      },
    ]);
  }
  return finalizeDiagnostics(
    [
      {
        code: hit.code,
        severity: "error",
        span,
        message: `write to protected path '${hit.normalizedPath}' is forbidden`,
        notes: [hit.reason],
        fix: "modify only allowed subject paths",
        repro: formatFileRepro(hit.normalizedPath, hit.code),
      },
    ],
    config,
    input.strict ?? false,
    input.only,
  );
}
