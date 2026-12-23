import ts from "typescript";
import { type DiagnosticCode, getDiagnosticSpec, isDiagnosticCode } from "../codes.ts";
import { type Diagnostic, formatFileRepro, type SourceSpan } from "../diagnostics/diagnostic.ts";

export interface SuppressionEntry {
  readonly code: DiagnosticCode;
  readonly reason: string;
  readonly span: SourceSpan;
  readonly startLine: number;
  readonly endLine: number;
  used: boolean;
}

export interface PragmaParseResult {
  readonly entries: readonly SuppressionEntry[];
  readonly diagnostics: readonly Diagnostic[];
}

interface PendingNext {
  readonly code: DiagnosticCode;
  readonly reason: string;
  readonly span: SourceSpan;
  readonly pragmaLine: number;
}

interface PushFrame {
  readonly span: SourceSpan;
  readonly activeSkips: SuppressionEntry[];
}

function makeMetaDiag(
  code: "E001" | "E002" | "E003",
  span: SourceSpan,
  message: string,
  snippet: string,
  fix: string,
): Diagnostic {
  return {
    code,
    severity: "error",
    span,
    message,
    snippet,
    fix,
    repro: formatFileRepro(span.source, code),
  };
}

function parseTargetedDirective(
  body: string,
  keyword: "cm-next" | "cm-skip",
  span: SourceSpan,
  diagnostics: Diagnostic[],
): { readonly code: DiagnosticCode; readonly reason: string } | null {
  const after = body.slice(keyword.length).trimStart();
  const match = /^\[([^\]]*)\](?:\s*:(.*))?$/.exec(after);
  if (match === null) {
    diagnostics.push(
      makeMetaDiag(
        "E003",
        span,
        `malformed ${keyword} pragma`,
        body,
        `use '// ${keyword}[CODE]: <reason>'`,
      ),
    );
    return null;
  }
  const rawCode = (match[1] ?? "").trim();
  if (!isDiagnosticCode(rawCode)) {
    diagnostics.push(
      makeMetaDiag(
        "E003",
        span,
        `unknown diagnostic code '${rawCode}' in ${keyword}`,
        body,
        "specify a valid code such as E401",
      ),
    );
    return null;
  }
  const spec = getDiagnosticSpec(rawCode);
  if (!spec.suppressible) {
    diagnostics.push(
      makeMetaDiag(
        "E002",
        span,
        `diagnostic '${rawCode}' is non-suppressible`,
        body,
        "remove suppression and fix the underlying violation",
      ),
    );
    return null;
  }
  const reason = (match[2] ?? "").trim();
  if (reason.length === 0) {
    diagnostics.push(
      makeMetaDiag(
        "E001",
        span,
        `suppression '${rawCode}' requires a non-empty reason`,
        body,
        `append ': <reason>' after '// ${keyword}[${rawCode}]'`,
      ),
    );
    return null;
  }
  return { code: rawCode, reason };
}

function isTriviaToken(tok: ts.SyntaxKind): boolean {
  return (
    tok === ts.SyntaxKind.WhitespaceTrivia ||
    tok === ts.SyntaxKind.NewLineTrivia ||
    tok === ts.SyntaxKind.SingleLineCommentTrivia ||
    tok === ts.SyntaxKind.MultiLineCommentTrivia ||
    tok === ts.SyntaxKind.ShebangTrivia ||
    tok === ts.SyntaxKind.ConflictMarkerTrivia
  );
}

export function parsePragmas(filePath: string, content: string): PragmaParseResult {
  const sf = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, false);
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    false,
    ts.LanguageVariant.Standard,
    content,
  );
  const totalLines = content.length === 0 ? 0 : content.split(/\r?\n/).length;

  const entries: SuppressionEntry[] = [];
  const diagnostics: Diagnostic[] = [];
  const stack: PushFrame[] = [];
  const pendingNext: PendingNext[] = [];

  while (true) {
    const tok = scanner.scan();
    if (tok === ts.SyntaxKind.EndOfFileToken) break;

    if (!isTriviaToken(tok)) {
      if (pendingNext.length > 0) {
        const tokenLine = sf.getLineAndCharacterOfPosition(scanner.getTokenStart()).line + 1;
        const stillPending: PendingNext[] = [];
        for (const p of pendingNext) {
          if (tokenLine > p.pragmaLine) {
            entries.push({
              code: p.code,
              reason: p.reason,
              span: p.span,
              startLine: tokenLine,
              endLine: tokenLine,
              used: false,
            });
          } else {
            stillPending.push(p);
          }
        }
        pendingNext.length = 0;
        pendingNext.push(...stillPending);
      }
      continue;
    }

    if (tok !== ts.SyntaxKind.SingleLineCommentTrivia) {
      continue;
    }

    const startOffset = scanner.getTokenStart();
    const endOffset = scanner.getTokenEnd();
    const startPos = sf.getLineAndCharacterOfPosition(startOffset);
    const endPos = sf.getLineAndCharacterOfPosition(endOffset);
    const lineNum = startPos.line + 1;
    const body = scanner.getTokenText().slice(2).trim();
    const span: SourceSpan = {
      source: filePath,
      startLine: lineNum,
      startCol: startPos.character + 1,
      endLine: endPos.line + 1,
      endCol: endPos.character + 1,
    };

    if (body === "cm-push" || body.startsWith("cm-push ") || body.startsWith("cm-push:")) {
      if (body !== "cm-push") {
        diagnostics.push(
          makeMetaDiag(
            "E003",
            span,
            "unexpected trailing text after cm-push",
            body,
            "write '// cm-push' alone",
          ),
        );
      } else {
        stack.push({ span, activeSkips: [] });
      }
      continue;
    }

    if (body === "cm-pop" || body.startsWith("cm-pop ") || body.startsWith("cm-pop:")) {
      if (body !== "cm-pop") {
        diagnostics.push(
          makeMetaDiag(
            "E003",
            span,
            "unexpected trailing text after cm-pop",
            body,
            "write '// cm-pop' alone",
          ),
        );
        continue;
      }
      const frame = stack.pop();
      if (frame === undefined) {
        diagnostics.push(
          makeMetaDiag(
            "E003",
            span,
            "unmatched cm-pop without preceding cm-push",
            body,
            "remove unmatched '// cm-pop' or add '// cm-push'",
          ),
        );
      } else {
        for (const s of frame.activeSkips) {
          entries.push({ ...s, endLine: lineNum });
        }
      }
      continue;
    }

    if (body.startsWith("cm-next")) {
      const parsed = parseTargetedDirective(body, "cm-next", span, diagnostics);
      if (parsed !== null) {
        pendingNext.push({ code: parsed.code, reason: parsed.reason, span, pragmaLine: lineNum });
      }
      continue;
    }

    if (body.startsWith("cm-skip")) {
      const top = stack[stack.length - 1];
      if (top === undefined) {
        diagnostics.push(
          makeMetaDiag(
            "E003",
            span,
            "cm-skip must be enclosed within cm-push / cm-pop",
            body,
            "wrap with '// cm-push' and '// cm-pop' or use '// cm-next[CODE]: <reason>'",
          ),
        );
        continue;
      }
      const parsed = parseTargetedDirective(body, "cm-skip", span, diagnostics);
      if (parsed !== null) {
        top.activeSkips.push({
          code: parsed.code,
          reason: parsed.reason,
          span,
          startLine: lineNum,
          endLine: totalLines,
          used: false,
        });
      }
    }
  }

  for (const p of pendingNext) {
    entries.push({
      code: p.code,
      reason: p.reason,
      span: p.span,
      startLine: totalLines + 1,
      endLine: totalLines + 1,
      used: false,
    });
  }

  for (const unclosed of stack) {
    diagnostics.push(
      makeMetaDiag(
        "E003",
        unclosed.span,
        "unclosed cm-push block missing matching cm-pop",
        "cm-push",
        "add matching '// cm-pop'",
      ),
    );
  }

  return { entries, diagnostics };
}

export function applySuppressions(
  diagnostics: readonly Diagnostic[],
  pragmas: PragmaParseResult,
): readonly Diagnostic[] {
  const kept: Diagnostic[] = [...pragmas.diagnostics];
  for (const d of diagnostics) {
    const match = pragmas.entries.find(
      (entry) =>
        entry.code === d.code &&
        d.span.startLine >= entry.startLine &&
        d.span.startLine <= entry.endLine,
    );
    if (match !== undefined) {
      match.used = true;
    } else {
      kept.push(d);
    }
  }

  for (const entry of pragmas.entries) {
    if (!entry.used) {
      kept.push({
        code: "W001",
        severity: "warn",
        span: entry.span,
        message: `unused suppression for '${entry.code}'`,
        snippet: entry.code,
        fix: "remove unused suppression directive",
        repro: formatFileRepro(entry.span.source, "W001"),
      });
    }
  }

  return kept;
}
