import type { CmConfig } from "../../core/config.ts";
import type { Diagnostic, SourceSpan } from "../../core/diagnostics/diagnostic.ts";
import { applyCodemodePragmas } from "../../core/pragma/codemode.ts";
import { applySuppressions, parsePragmas } from "../../core/pragma/ts.ts";
import { analyzeTypeScript } from "../../frontends/ts/analyzer.ts";

export interface LintFileInput {
  readonly filePath: string;
  readonly content: string;
  readonly config: CmConfig;
}

export interface LintCodemodeInput {
  readonly sourceName: string;
  readonly code: string;
  readonly config: CmConfig;
  readonly allowDynamicShell?: boolean;
  readonly checkEmbeddedCommand: (command: string, span: SourceSpan) => readonly Diagnostic[];
  readonly checkEmbeddedPathWrite?: (filePath: string, span: SourceSpan) => readonly Diagnostic[];
}

export function evaluateCodeFile(input: LintFileInput): readonly Diagnostic[] {
  const pragmas = parsePragmas(input.filePath, input.content);
  const raw = analyzeTypeScript({
    filePath: input.filePath,
    code: input.content,
    mode: "file",
    maxFileLines: input.config.maxFileLines,
    forbidShell: input.config.codemode.forbidShell,
  });
  return applySuppressions(raw, pragmas);
}

export function evaluateCodeSnippet(input: LintCodemodeInput): readonly Diagnostic[] {
  const raw = analyzeTypeScript({
    filePath: input.sourceName,
    code: input.code,
    mode: "codemode",
    maxFileLines: input.config.maxFileLines,
    forbidShell: input.config.codemode.forbidShell,
    ...(input.allowDynamicShell !== undefined
      ? { allowDynamicShell: input.allowDynamicShell }
      : {}),
    checkEmbeddedCommand: input.checkEmbeddedCommand,
    ...(input.checkEmbeddedPathWrite !== undefined
      ? { checkEmbeddedPathWrite: input.checkEmbeddedPathWrite }
      : {}),
  });
  return applyCodemodePragmas(
    raw,
    input.code,
    input.sourceName,
    input.config.toolPriority.hookGate !== "strict",
  ).diagnostics;
}
