import ts from "typescript";
import { type DiagnosticCode, isDiagnosticCode } from "../codes.ts";
import { type Diagnostic, formatShellRepro, type SourceSpan } from "../diagnostics/diagnostic.ts";

const CODEMODE_EXEMPTABLE_CODES = new Set<DiagnosticCode>(["W203", "W204"]);
const PRAGMA_TRIGGER_RE = /^(cm-allow|cm-next)(?=$|[\s[:])/;
const PRAGMA_BODY_RE = /^(cm-allow|cm-next)\s*\[([^\]]*)\](?:\s*:(.*))?$/;

type ExemptCode = "W203" | "W204";

interface ScannedComment {
  readonly text: string;
  readonly span: SourceSpan;
  readonly standalone: boolean;
  nextTokenLine: number;
}

interface CodemodeExemptionRule {
  readonly code: ExemptCode;
  readonly kind: "script" | "line";
  readonly line: number | null;
}

interface ParsedCodemodePragmas {
  readonly rules: readonly CodemodeExemptionRule[];
  readonly errors: readonly Diagnostic[];
}

function makeCodemodePragmaDiag(
  code: "E001" | "E002" | "E003",
  span: SourceSpan,
  message: string,
  snippet: string,
  fix: string,
  repro: string,
): Diagnostic {
  return { code, severity: "error", span, message, snippet, fix, repro };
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

function scanCodemodeComments(code: string, sourceName: string): readonly ScannedComment[] {
  const sf = ts.createSourceFile(sourceName, code, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    false,
    ts.LanguageVariant.Standard,
    code,
  );
  const comments: ScannedComment[] = [];
  const pendingStandalone: ScannedComment[] = [];
  const templateBraceStack: number[] = [];

  while (true) {
    const tok = scanner.scan();
    if (tok === ts.SyntaxKind.EndOfFileToken) break;

    if (tok === ts.SyntaxKind.TemplateHead) {
      templateBraceStack.push(0);
    } else if (tok === ts.SyntaxKind.OpenBraceToken && templateBraceStack.length > 0) {
      const topIdx = templateBraceStack.length - 1;
      templateBraceStack[topIdx] = (templateBraceStack[topIdx] ?? 0) + 1;
    } else if (tok === ts.SyntaxKind.CloseBraceToken && templateBraceStack.length > 0) {
      const topIdx = templateBraceStack.length - 1;
      const depth = templateBraceStack[topIdx] ?? 0;
      if (depth === 0) {
        const rescan = scanner.reScanTemplateToken(false);
        if (rescan === ts.SyntaxKind.TemplateTail) {
          templateBraceStack.pop();
        }
        continue;
      }
      templateBraceStack[topIdx] = depth - 1;
    }

    if (!isTriviaToken(tok)) {
      if (pendingStandalone.length > 0) {
        const tokenLine = sf.getLineAndCharacterOfPosition(scanner.getTokenStart()).line + 1;
        let writeIdx = 0;
        for (const item of pendingStandalone) {
          if (tokenLine > item.span.startLine) {
            item.nextTokenLine = tokenLine;
          } else {
            pendingStandalone[writeIdx++] = item;
          }
        }
        pendingStandalone.length = writeIdx;
      }
      continue;
    }

    if (
      tok !== ts.SyntaxKind.SingleLineCommentTrivia &&
      tok !== ts.SyntaxKind.MultiLineCommentTrivia
    ) {
      continue;
    }

    const startOffset = scanner.getTokenStart();
    const endOffset = scanner.getTokenEnd();
    const raw = scanner.getTokenText();
    const text =
      tok === ts.SyntaxKind.SingleLineCommentTrivia
        ? raw.slice(2).trim()
        : raw.slice(2, Math.max(2, raw.length - 2)).trim();
    const startPos = sf.getLineAndCharacterOfPosition(startOffset);
    const endPos = sf.getLineAndCharacterOfPosition(endOffset);
    const lineNum = startPos.line + 1;
    const prevNl = code.lastIndexOf("\n", startOffset - 1);
    const lineStart = prevNl === -1 ? 0 : prevNl + 1;
    const standalone = /^[ \t]*$/.test(code.slice(lineStart, startOffset));
    const entry: ScannedComment = {
      text,
      span: {
        source: sourceName,
        startLine: lineNum,
        startCol: startPos.character + 1,
        endLine: endPos.line + 1,
        endCol: endPos.character + 1,
      },
      standalone,
      nextTokenLine: lineNum + 1,
    };
    comments.push(entry);
    if (standalone) {
      pendingStandalone.push(entry);
    }
  }

  return comments;
}

function parseCodemodePragmas(
  code: string,
  sourceName: string,
  allowToolPriorityExemption: boolean,
): ParsedCodemodePragmas {
  const comments = scanCodemodeComments(code, sourceName);
  const repro = formatShellRepro(code);
  const rules: CodemodeExemptionRule[] = [];
  const errors: Diagnostic[] = [];

  for (const comment of comments) {
    const trimmed = comment.text.trim();
    if (!PRAGMA_TRIGGER_RE.test(trimmed)) {
      continue;
    }

    const match = PRAGMA_BODY_RE.exec(trimmed);
    if (match === null) {
      errors.push(
        makeCodemodePragmaDiag(
          "E003",
          comment.span,
          "malformed codemode exemption pragma",
          trimmed,
          "use '// cm-allow[W203,W204]: <reason>'",
          repro,
        ),
      );
      continue;
    }

    const keyword = match[1] ?? "cm-allow";
    const codes = (match[2] ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (codes.length === 0) {
      errors.push(
        makeCodemodePragmaDiag(
          "E003",
          comment.span,
          `empty code list in ${keyword} pragma`,
          trimmed,
          "specify W203 and/or W204, e.g. '// cm-allow[W204]: <reason>'",
          repro,
        ),
      );
      continue;
    }

    const validCodes: ExemptCode[] = [];
    let hasInvalidOrForbidden = false;

    for (const rawCode of codes) {
      if (!isDiagnosticCode(rawCode)) {
        errors.push(
          makeCodemodePragmaDiag(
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

      if (!CODEMODE_EXEMPTABLE_CODES.has(rawCode)) {
        errors.push(
          makeCodemodePragmaDiag(
            "E002",
            comment.span,
            `diagnostic '${rawCode}' cannot be self-exempted in codemode`,
            trimmed,
            "remove exemption and fix the underlying policy violation",
            repro,
          ),
        );
        hasInvalidOrForbidden = true;
        continue;
      }

      if (!allowToolPriorityExemption) {
        errors.push(
          makeCodemodePragmaDiag(
            "E002",
            comment.span,
            `self-exemption for '${rawCode}' is disabled by policy`,
            trimmed,
            "remove '// cm-allow' and apply the reported tool fix",
            repro,
          ),
        );
        hasInvalidOrForbidden = true;
        continue;
      }

      validCodes.push(rawCode as ExemptCode);
    }

    if (hasInvalidOrForbidden) {
      continue;
    }

    const reason = (match[3] ?? "").trim();
    if (reason.length === 0) {
      const codeLabel = validCodes.join(",");
      errors.push(
        makeCodemodePragmaDiag(
          "E001",
          comment.span,
          `codemode exemption '${codeLabel}' requires a non-empty reason`,
          trimmed,
          `append ': <reason>' after '// ${keyword}[${codeLabel}]'`,
          repro,
        ),
      );
      continue;
    }

    for (const exemptCode of validCodes) {
      if (keyword === "cm-allow") {
        rules.push({ code: exemptCode, kind: "script", line: null });
      } else {
        const line = comment.standalone ? comment.nextTokenLine : comment.span.startLine;
        rules.push({ code: exemptCode, kind: "line", line });
      }
    }
  }

  return { rules, errors };
}

function collectScriptAllowCodes(rules: readonly CodemodeExemptionRule[]): ExemptCode[] {
  const out: ExemptCode[] = [];
  for (const r of rules) {
    if (r.kind === "script" && !out.includes(r.code)) {
      out.push(r.code);
    }
  }
  return out;
}

export function extractCodemodeAllowCodes(
  code: string,
  allowToolPriorityExemption: boolean,
): readonly ExemptCode[] {
  if (!allowToolPriorityExemption || (!code.includes("cm-allow") && !code.includes("cm-next"))) {
    return [];
  }
  const parsed = parseCodemodePragmas(code, "codemode.ts", allowToolPriorityExemption);
  if (parsed.errors.length > 0) {
    return [];
  }
  return collectScriptAllowCodes(parsed.rules);
}

export function applyCodemodePragmas(
  diagnostics: readonly Diagnostic[],
  code: string,
  sourceName: string,
  allowToolPriorityExemption: boolean,
): { readonly diagnostics: readonly Diagnostic[]; readonly propagateCodes: readonly ExemptCode[] } {
  if (!code.includes("cm-allow") && !code.includes("cm-next")) {
    return { diagnostics, propagateCodes: [] };
  }
  const parsed = parseCodemodePragmas(code, sourceName, allowToolPriorityExemption);
  if (parsed.rules.length === 0 && parsed.errors.length === 0) {
    return { diagnostics, propagateCodes: [] };
  }

  const kept: Diagnostic[] = [];
  for (const d of diagnostics) {
    const exempted = parsed.rules.some((r) => {
      if (r.code !== d.code) return false;
      if (r.kind === "script" || r.line === null) return true;
      return d.span.startLine <= r.line && d.span.endLine >= r.line;
    });
    if (!exempted) {
      kept.push(d);
    }
  }
  kept.push(...parsed.errors);
  return {
    diagnostics: kept,
    propagateCodes: parsed.errors.length > 0 ? [] : collectScriptAllowCodes(parsed.rules),
  };
}
