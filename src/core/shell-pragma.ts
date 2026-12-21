import type { ShellComment } from "../frontends/shell/ast.ts";
import { type DiagnosticCode, isDiagnosticCode } from "./codes.ts";
import { type Diagnostic, formatShellRepro, type SourceSpan } from "./diagnostic.ts";

const SHELL_EXEMPTABLE_CODES = new Set<DiagnosticCode>(["W203", "W204"]);
const PRAGMA_TRIGGER_RE = /^(cm-allow|cm-next)(?=$|[\s[:])/;
const PRAGMA_BODY_RE = /^(cm-allow|cm-next)\s*\[([^\]]*)\](?:\s*:(.*))?$/;

interface ShellExemptionRule {
  readonly code: DiagnosticCode;
  readonly targetLine: number | null;
}

function makeShellPragmaDiag(
  code: "E001" | "E002" | "E003",
  span: SourceSpan,
  message: string,
  snippet: string,
  fix: string,
  repro: string,
): Diagnostic {
  return {
    code,
    severity: "error",
    span,
    message,
    snippet,
    fix,
    repro,
  };
}

function resolveTargetLine(comment: ShellComment, commandLines: readonly string[]): number {
  const commentLine = comment.span.startLine;
  if (!comment.standalone) {
    return commentLine;
  }
  for (let lineIdx = commentLine; lineIdx < commandLines.length; lineIdx++) {
    const trimmed = (commandLines[lineIdx] ?? "").trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      continue;
    }
    return lineIdx + 1;
  }
  return commentLine + 1;
}

export function applyShellPragmas(
  diagnostics: readonly Diagnostic[],
  comments: readonly ShellComment[],
  command: string,
  allowToolPriorityExemption: boolean,
): readonly Diagnostic[] {
  if (comments.length === 0) {
    return diagnostics;
  }

  const commandLines = command.split(/\r?\n/);
  const repro = formatShellRepro(command);
  const rules: ShellExemptionRule[] = [];
  const pragmaErrors: Diagnostic[] = [];

  for (const comment of comments) {
    const trimmed = comment.text.trim();
    if (!PRAGMA_TRIGGER_RE.test(trimmed)) {
      continue;
    }

    const match = PRAGMA_BODY_RE.exec(trimmed);
    if (match === null) {
      pragmaErrors.push(
        makeShellPragmaDiag(
          "E003",
          comment.span,
          "malformed shell exemption pragma",
          trimmed,
          "use '# cm-allow[W203]: <reason>' or '# cm-allow[W204]: <reason>'",
          repro,
        ),
      );
      continue;
    }

    const keyword = match[1] ?? "cm-allow";
    const rawList = (match[2] ?? "").split(",").map((s) => s.trim());
    const codes = rawList.filter((s) => s.length > 0);
    if (codes.length === 0) {
      pragmaErrors.push(
        makeShellPragmaDiag(
          "E003",
          comment.span,
          `empty code list in ${keyword} pragma`,
          trimmed,
          "specify W203 and/or W204, e.g. '# cm-allow[W204]: <reason>'",
          repro,
        ),
      );
      continue;
    }

    const validCodes: DiagnosticCode[] = [];
    let hasInvalidOrForbidden = false;

    for (const rawCode of codes) {
      if (!isDiagnosticCode(rawCode)) {
        pragmaErrors.push(
          makeShellPragmaDiag(
            "E003",
            comment.span,
            `unknown diagnostic code '${rawCode}' in ${keyword}`,
            trimmed,
            "use valid self-exemptable code W203 or W204",
            repro,
          ),
        );
        hasInvalidOrForbidden = true;
        continue;
      }

      if (!SHELL_EXEMPTABLE_CODES.has(rawCode)) {
        pragmaErrors.push(
          makeShellPragmaDiag(
            "E002",
            comment.span,
            `diagnostic '${rawCode}' cannot be self-exempted in shell`,
            trimmed,
            "remove exemption and fix the underlying policy violation",
            repro,
          ),
        );
        hasInvalidOrForbidden = true;
        continue;
      }

      if (!allowToolPriorityExemption) {
        pragmaErrors.push(
          makeShellPragmaDiag(
            "E002",
            comment.span,
            `self-exemption for '${rawCode}' is disabled by policy (toolPriority.hookGate=strict)`,
            trimmed,
            "remove '# cm-allow' and apply the reported tool fix",
            repro,
          ),
        );
        hasInvalidOrForbidden = true;
        continue;
      }

      validCodes.push(rawCode);
    }

    if (hasInvalidOrForbidden) {
      continue;
    }

    const reason = (match[3] ?? "").trim();
    if (reason.length === 0) {
      const codeLabel = validCodes.join(",");
      pragmaErrors.push(
        makeShellPragmaDiag(
          "E001",
          comment.span,
          `shell exemption '${codeLabel}' requires a non-empty reason`,
          trimmed,
          `append ': <reason>' after '# ${keyword}[${codeLabel}]'`,
          repro,
        ),
      );
      continue;
    }

    const targetLine = keyword === "cm-allow" ? null : resolveTargetLine(comment, commandLines);
    for (const code of validCodes) {
      rules.push({ code, targetLine });
    }
  }

  if (rules.length === 0 && pragmaErrors.length === 0) {
    return diagnostics;
  }

  const kept: Diagnostic[] = [];
  for (const d of diagnostics) {
    const exempted = rules.some(
      (r) => r.code === d.code && (r.targetLine === null || r.targetLine === d.span.startLine),
    );
    if (!exempted) {
      kept.push(d);
    }
  }
  kept.push(...pragmaErrors);
  return kept;
}
