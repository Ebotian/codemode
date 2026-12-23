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

function bindingNameContains(name: ts.BindingName, target: string): boolean {
  if (ts.isIdentifier(name)) return name.text === target;
  for (const el of name.elements) {
    if (ts.isOmittedExpression(el)) continue;
    if (bindingNameContains(el.name, target)) return true;
  }
  return false;
}

function findBindingInVarStatements(
  stmts: ts.NodeArray<ts.Statement>,
  target: string,
): {
  readonly kind: "var" | "let" | "const" | "fn" | "class" | "import";
  readonly node: ts.Node;
} | null {
  for (const stmt of stmts) {
    if (ts.isVariableStatement(stmt)) {
      const flags = stmt.declarationList.flags;
      const kind =
        (flags & ts.NodeFlags.Const) !== 0
          ? "const"
          : (flags & ts.NodeFlags.Let) !== 0
            ? "let"
            : "var";
      for (const decl of stmt.declarationList.declarations) {
        if (bindingNameContains(decl.name, target)) return { kind, node: decl };
      }
    } else if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === target) {
      return { kind: "fn", node: stmt };
    } else if (ts.isClassDeclaration(stmt) && stmt.name?.text === target) {
      return { kind: "class", node: stmt };
    } else if (ts.isImportDeclaration(stmt) && stmt.importClause !== undefined) {
      const ic = stmt.importClause;
      if (ic.name?.text === target) return { kind: "import", node: ic };
      if (ic.namedBindings !== undefined) {
        if (ts.isNamespaceImport(ic.namedBindings) && ic.namedBindings.name.text === target) {
          return { kind: "import", node: ic.namedBindings };
        }
        if (ts.isNamedImports(ic.namedBindings)) {
          for (const sp of ic.namedBindings.elements) {
            if (sp.name.text === target) return { kind: "import", node: sp };
          }
        }
      }
    }
  }
  return null;
}

function findHoistedVarBinding(scopeNode: ts.Node, target: string): ts.VariableDeclaration | null {
  let found: ts.VariableDeclaration | null = null;
  const walk = (n: ts.Node): void => {
    if (found !== null) return;
    if (n !== scopeNode && ts.isFunctionLike(n)) return;
    if (ts.isVariableDeclarationList(n)) {
      const isBlockScoped = (n.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) !== 0;
      if (!isBlockScoped) {
        for (const decl of n.declarations) {
          if (bindingNameContains(decl.name, target)) {
            found = decl;
            return;
          }
        }
      }
    }
    ts.forEachChild(n, walk);
  };
  walk(scopeNode);
  return found;
}

function isIdentifierReassigned(scopeRoot: ts.Node, name: string): boolean {
  let reassigned = false;
  const walk = (n: ts.Node): void => {
    if (reassigned) return;
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      n.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
      const lhs = unwrapParens(n.left);
      if (ts.isIdentifier(lhs) && lhs.text === name) {
        reassigned = true;
        return;
      }
    }
    if (
      (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) &&
      (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)
    ) {
      const op = unwrapParens(n.operand);
      if (ts.isIdentifier(op) && op.text === name) {
        reassigned = true;
        return;
      }
    }
    ts.forEachChild(n, walk);
  };
  walk(scopeRoot);
  return reassigned;
}

function isInsideWithStatement(node: ts.Node): boolean {
  let cur: ts.Node | undefined = node.parent;
  while (cur !== undefined) {
    if (ts.isWithStatement(cur)) return true;
    cur = cur.parent;
  }
  return false;
}

export function findLexicalBinding(
  fromNode: ts.Node,
  name: string,
): { readonly kind: string; readonly node: ts.Node } | null {
  let cur: ts.Node | undefined = fromNode.parent;
  while (cur !== undefined) {
    if (ts.isBlock(cur) || ts.isSourceFile(cur) || ts.isModuleBlock(cur)) {
      const hit = findBindingInVarStatements(cur.statements, name);
      if (hit !== null) return hit;
    } else if (ts.isCaseBlock(cur)) {
      for (const cl of cur.clauses) {
        const hit = findBindingInVarStatements(cl.statements, name);
        if (hit !== null) return hit;
      }
    } else if (
      (ts.isForStatement(cur) || ts.isForInStatement(cur) || ts.isForOfStatement(cur)) &&
      cur.initializer !== undefined &&
      ts.isVariableDeclarationList(cur.initializer)
    ) {
      for (const decl of cur.initializer.declarations) {
        if (bindingNameContains(decl.name, name)) return { kind: "for", node: decl };
      }
    } else if (
      ts.isCatchClause(cur) &&
      cur.variableDeclaration !== undefined &&
      bindingNameContains(cur.variableDeclaration.name, name)
    ) {
      return { kind: "catch", node: cur.variableDeclaration };
    }
    if (ts.isFunctionLike(cur)) {
      for (const p of cur.parameters) {
        if (bindingNameContains(p.name, name)) return { kind: "param", node: p };
      }
      if (
        (ts.isFunctionExpression(cur) || ts.isFunctionDeclaration(cur)) &&
        cur.name?.text === name
      ) {
        return { kind: "fn", node: cur };
      }
      const hoisted = findHoistedVarBinding(cur, name);
      if (hoisted !== null) return { kind: "var", node: hoisted };
    } else if (ts.isSourceFile(cur)) {
      const hoisted = findHoistedVarBinding(cur, name);
      if (hoisted !== null) return { kind: "var", node: hoisted };
    } else if (ts.isClassExpression(cur) && cur.name?.text === name) {
      return { kind: "class", node: cur };
    }
    cur = cur.parent;
  }
  return null;
}

export function isHostToolsReference(sf: ts.SourceFile, expr: ts.Expression, depth = 0): boolean {
  if (depth > 4) return false;
  const inner = unwrapParens(expr);
  if (!ts.isIdentifier(inner)) return false;
  if (isInsideWithStatement(inner)) return false;
  const binding = findLexicalBinding(inner, inner.text);
  if (binding === null) {
    return inner.text === "tools" && !isIdentifierReassigned(sf, "tools");
  }
  if (
    binding.kind === "const" &&
    ts.isVariableDeclaration(binding.node) &&
    ts.isIdentifier(binding.node.name) &&
    binding.node.initializer !== undefined &&
    !isIdentifierReassigned(sf, inner.text)
  ) {
    return isHostToolsReference(sf, binding.node.initializer, depth + 1);
  }
  return false;
}

export function isShadowedLocalObject(expr: ts.Expression): boolean {
  const inner = unwrapParens(expr);
  if (!ts.isIdentifier(inner)) return false;
  if (isInsideWithStatement(inner)) return true;
  const binding = findLexicalBinding(inner, inner.text);
  if (binding === null) return false;
  if (
    binding.kind === "const" &&
    ts.isVariableDeclaration(binding.node) &&
    ts.isIdentifier(binding.node.name) &&
    binding.node.initializer !== undefined
  ) {
    return !isHostToolsReference(inner.getSourceFile(), binding.node.initializer, 1);
  }
  return true;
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
