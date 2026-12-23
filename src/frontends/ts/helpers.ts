import ts from "typescript";
import {
  type Diagnostic,
  formatFileRepro,
  type SourceSpan,
} from "../../core/diagnostics/diagnostic.ts";

export function getScriptKind(filePath: string): ts.ScriptKind {
  if (filePath.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (filePath.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (filePath.endsWith(".js") || filePath.endsWith(".mjs") || filePath.endsWith(".cjs")) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

export function nodeToSpan(sf: ts.SourceFile, node: ts.Node): SourceSpan {
  const startOffset = node.getStart(sf);
  const endOffset = Math.max(startOffset, node.getEnd());
  const start = sf.getLineAndCharacterOfPosition(startOffset);
  const end = sf.getLineAndCharacterOfPosition(endOffset);
  return {
    source: sf.fileName,
    startLine: start.line + 1,
    startCol: start.character + 1,
    endLine: end.line + 1,
    endCol:
      end.line === start.line
        ? Math.max(start.character + 1, end.character + 1)
        : end.character + 1,
  };
}

export function unwrapParens(expr: ts.Expression): ts.Expression {
  let cur = expr;
  while (ts.isParenthesizedExpression(cur)) {
    cur = cur.expression;
  }
  return cur;
}

export function getCallCalleeName(expr: ts.Expression): string | null {
  const inner = unwrapParens(expr);
  if (ts.isIdentifier(inner)) return inner.text;
  if (ts.isPropertyAccessExpression(inner)) {
    const obj = unwrapParens(inner.expression);
    if (ts.isIdentifier(obj)) return `${obj.text}.${inner.name.text}`;
    return inner.name.text;
  }
  return null;
}

export function containsCallTo(
  node: ts.Node,
  targets: ReadonlySet<string>,
): ts.CallExpression | null {
  let found: ts.CallExpression | null = null;
  const walk = (n: ts.Node): void => {
    if (found !== null) return;
    if (ts.isCallExpression(n)) {
      const name = getCallCalleeName(n.expression);
      if (name !== null && targets.has(name)) {
        found = n;
        return;
      }
    }
    ts.forEachChild(n, walk);
  };
  walk(node);
  return found;
}

export function isStaticString(expr: ts.Expression): string | null {
  const inner = unwrapParens(expr);
  if (ts.isStringLiteral(inner) || ts.isNoSubstitutionTemplateLiteral(inner)) {
    return inner.text;
  }
  return null;
}

const SHELL_CMD_OBJ_KEYS = new Set(["command", "cmd", "CommandLine"]);
const PATH_OBJ_KEYS = new Set(["path", "filePath", "Path"]);

function extractObjectPropArg(
  argExpr: ts.Expression | undefined,
  keys: ReadonlySet<string>,
  fallbackToExpr: boolean,
): ts.Expression | undefined {
  if (argExpr === undefined) return undefined;
  const inner = unwrapParens(argExpr);
  if (!ts.isObjectLiteralExpression(inner)) {
    return fallbackToExpr ? argExpr : undefined;
  }
  for (const prop of inner.properties) {
    if (ts.isPropertyAssignment(prop)) {
      const key = ts.isIdentifier(prop.name)
        ? prop.name.text
        : ts.isStringLiteral(prop.name)
          ? prop.name.text
          : null;
      if (key !== null && keys.has(key)) {
        return prop.initializer;
      }
    } else if (ts.isShorthandPropertyAssignment(prop) && keys.has(prop.name.text)) {
      return prop.name;
    }
  }
  return undefined;
}

export function extractShellCommandArg(
  argExpr: ts.Expression | undefined,
): ts.Expression | undefined {
  return extractObjectPropArg(argExpr, SHELL_CMD_OBJ_KEYS, true);
}

export function extractPathArg(argExpr: ts.Expression | undefined): ts.Expression | undefined {
  return extractObjectPropArg(argExpr, PATH_OBJ_KEYS, false);
}

export function getNumericLiteralValue(expr: ts.Expression | undefined): number | null {
  if (expr === undefined) return null;
  const inner = unwrapParens(expr);
  if (ts.isNumericLiteral(inner)) {
    const n = Number(inner.text);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function scanCommentDirectives(
  sf: ts.SourceFile,
  code: string,
  diagnostics: Diagnostic[],
): void {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    false,
    ts.LanguageVariant.Standard,
    code,
  );
  while (true) {
    const tok = scanner.scan();
    if (tok === ts.SyntaxKind.EndOfFileToken) break;
    if (
      tok === ts.SyntaxKind.SingleLineCommentTrivia ||
      tok === ts.SyntaxKind.MultiLineCommentTrivia
    ) {
      const text = scanner.getTokenText();
      const match = /@(ts-ignore|ts-nocheck)\b/.exec(text);
      if (match !== null) {
        const start = sf.getLineAndCharacterOfPosition(scanner.getTokenStart());
        const end = sf.getLineAndCharacterOfPosition(scanner.getTokenEnd());
        const directive = match[1] ?? "ts-ignore";
        diagnostics.push({
          code: "E403",
          severity: "error",
          span: {
            source: sf.fileName,
            startLine: start.line + 1,
            startCol: start.character + 1,
            endLine: end.line + 1,
            endCol: end.character + 1,
          },
          message: `unchecked '@${directive}' directive`,
          snippet: text.trim(),
          fix: "fix the underlying type error or use '@ts-expect-error <reason>'",
          repro: formatFileRepro(sf.fileName, "E403"),
        });
      }
    }
  }
}
