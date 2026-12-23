import ts from "typescript";
import {
  type AstBijectionResult,
  getParseDiagnostics,
  hasAbstractModifier,
  hasDeclareModifier,
  isUninstantiatedNamespace,
} from "./erasable-types.ts";

function isErasedStatement(stmt: ts.Statement): boolean {
  if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) return true;
  if (ts.isEnumDeclaration(stmt)) return hasDeclareModifier(stmt);
  if (ts.isModuleDeclaration(stmt)) {
    return hasDeclareModifier(stmt) || isUninstantiatedNamespace(stmt);
  }
  if (hasDeclareModifier(stmt)) return true;
  if (ts.isImportDeclaration(stmt) && stmt.importClause?.isTypeOnly === true) return true;
  if (ts.isExportDeclaration(stmt) && stmt.isTypeOnly) return true;
  if (ts.isFunctionDeclaration(stmt) && stmt.body === undefined) return true;
  return false;
}

function isErasedClassMember(member: ts.ClassElement): boolean {
  if (ts.isIndexSignatureDeclaration(member)) return true;
  if (hasDeclareModifier(member) || hasAbstractModifier(member)) return true;
  if (ts.isConstructorDeclaration(member) && member.body === undefined) return true;
  if (ts.isMethodDeclaration(member) && member.body === undefined) return true;
  if (
    (ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) &&
    member.body === undefined
  ) {
    return true;
  }
  return false;
}

function isErasedModifier(mod: ts.ModifierLike): boolean {
  switch (mod.kind) {
    case ts.SyntaxKind.PublicKeyword:
    case ts.SyntaxKind.PrivateKeyword:
    case ts.SyntaxKind.ProtectedKeyword:
    case ts.SyntaxKind.ReadonlyKeyword:
    case ts.SyntaxKind.OverrideKeyword:
    case ts.SyntaxKind.DeclareKeyword:
    case ts.SyntaxKind.AbstractKeyword:
      return true;
    default:
      return false;
  }
}

function isTypeOnlyNode(node: ts.Node): boolean {
  return (
    (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) ||
    ts.isTypeParameterDeclaration(node) ||
    (ts.isHeritageClause(node) && node.token === ts.SyntaxKind.ImplementsKeyword) ||
    (ts.isParameter(node) && ts.isIdentifier(node.name) && node.name.text === "this") ||
    (ts.isImportSpecifier(node) && node.isTypeOnly) ||
    (ts.isExportSpecifier(node) && node.isTypeOnly)
  );
}

function unwrapTypeWrapper(node: ts.Node): ts.Node {
  let cur = node;
  while (ts.isAsExpression(cur) || ts.isSatisfiesExpression(cur) || ts.isNonNullExpression(cur)) {
    cur = cur.expression;
  }
  return cur;
}

function extractDirectivePrologue(statements: readonly ts.Statement[]): readonly string[] {
  const out: string[] = [];
  for (const stmt of statements) {
    if (ts.isExpressionStatement(stmt) && ts.isStringLiteral(stmt.expression)) {
      out.push(stmt.expression.text);
      continue;
    }
    break;
  }
  return out;
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function nodeTextIfLeaf(node: ts.Node): string | undefined {
  switch (node.kind) {
    case ts.SyntaxKind.Identifier:
    case ts.SyntaxKind.PrivateIdentifier:
    case ts.SyntaxKind.StringLiteral:
    case ts.SyntaxKind.NumericLiteral:
    case ts.SyntaxKind.BigIntLiteral:
    case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
    case ts.SyntaxKind.RegularExpressionLiteral:
    case ts.SyntaxKind.TemplateHead:
    case ts.SyntaxKind.TemplateMiddle:
    case ts.SyntaxKind.TemplateTail:
      return (node as ts.LiteralLikeNode | ts.Identifier | ts.PrivateIdentifier).text;
    default:
      return undefined;
  }
}

function getEffectiveFirstTokenStart(node: ts.Node, sf: ts.SourceFile): number {
  const unwrapped = unwrapTypeWrapper(node);
  if (ts.canHaveModifiers(unwrapped)) {
    const mods = ts.getModifiers(unwrapped);
    if (mods !== undefined && mods.length > 0) {
      for (const m of mods) {
        if (!isErasedModifier(m)) {
          return m.getStart(sf);
        }
      }
      if (ts.isPropertyDeclaration(unwrapped)) {
        return unwrapped.name.getStart(sf);
      }
      if (ts.isMethodDeclaration(unwrapped)) {
        return unwrapped.asteriskToken?.getStart(sf) ?? unwrapped.name.getStart(sf);
      }
      if (ts.isClassDeclaration(unwrapped) || ts.isFunctionDeclaration(unwrapped)) {
        const lastMod = mods[mods.length - 1];
        if (lastMod !== undefined) {
          const kwText = ts.isClassDeclaration(unwrapped) ? "class" : "function";
          const kwPos = sf.text.indexOf(kwText, lastMod.getEnd());
          if (kwPos >= 0) return kwPos;
        }
      }
    }
  }
  return unwrapped.getStart(sf);
}

function collectRuntimeChildren(
  node: ts.Node,
  isTs: boolean,
  guardOffsets: ReadonlySet<number>,
  sf: ts.SourceFile,
): ts.Node[] {
  const out: ts.Node[] = [];
  const push = (child: ts.Node): void => {
    const unwrapped = isTs ? unwrapTypeWrapper(child) : child;
    if (isTs && isTypeOnlyNode(unwrapped)) return;
    if (isTs && ts.isModifierLike(unwrapped) && isErasedModifier(unwrapped)) return;
    if (isTs && ts.isQuestionToken(unwrapped) && ts.isPropertyDeclaration(node)) return;
    if (isTs && ts.isQuestionToken(unwrapped) && ts.isMethodDeclaration(node)) return;
    if (isTs && ts.isQuestionToken(unwrapped) && ts.isParameter(node)) return;
    if (isTs && ts.isExclamationToken(unwrapped) && ts.isPropertyDeclaration(node)) return;
    if (ts.isImportClause(unwrapped) && isTs && unwrapped.isTypeOnly) return;
    if (ts.isNamedImports(unwrapped) && isTs && unwrapped.elements.every((el) => el.isTypeOnly)) {
      return;
    }
    if (ts.isNamedExports(unwrapped) && isTs && unwrapped.elements.every((el) => el.isTypeOnly)) {
      return;
    }
    out.push(unwrapped);
  };

  if (ts.isSourceFile(node) || ts.isBlock(node) || ts.isModuleBlock(node)) {
    for (const stmt of node.statements) {
      if (isTs && isErasedStatement(stmt)) continue;
      if (!isTs && ts.isEmptyStatement(stmt) && guardOffsets.has(stmt.getStart(sf))) continue;
      push(stmt);
    }
    return out;
  }
  if (ts.isCaseClause(node) || ts.isDefaultClause(node)) {
    if (ts.isCaseClause(node)) push(node.expression);
    for (const stmt of node.statements) {
      if (isTs && isErasedStatement(stmt)) continue;
      if (!isTs && ts.isEmptyStatement(stmt) && guardOffsets.has(stmt.getStart(sf))) continue;
      push(stmt);
    }
    return out;
  }
  if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
    if (node.name !== undefined) push(node.name);
    if (node.heritageClauses !== undefined) {
      for (const hc of node.heritageClauses) {
        if (isTs && hc.token === ts.SyntaxKind.ImplementsKeyword) continue;
        push(hc);
      }
    }
    for (const member of node.members) {
      if (isTs && isErasedClassMember(member)) continue;
      if (!isTs && ts.isSemicolonClassElement(member) && guardOffsets.has(member.getStart(sf))) {
        continue;
      }
      push(member);
    }
    return out;
  }

  ts.forEachChild(node, (child) => {
    if (ts.isBinaryExpression(node) && child === node.operatorToken) {
      push(child);
      return;
    }
    if (isTs) {
      if (ts.isPropertyDeclaration(node) && child === node.type) return;
      if (
        ts.isVariableDeclaration(node) &&
        (child === node.type || child === node.exclamationToken)
      ) {
        return;
      }
      if (
        (ts.isFunctionDeclaration(node) ||
          ts.isFunctionExpression(node) ||
          ts.isArrowFunction(node) ||
          ts.isMethodDeclaration(node) ||
          ts.isGetAccessorDeclaration(node) ||
          ts.isSetAccessorDeclaration(node)) &&
        child === node.type
      ) {
        return;
      }
      if (ts.isParameter(node) && child === node.type) return;
      if (ts.isCallExpression(node) && node.typeArguments?.includes(child as ts.TypeNode)) return;
      if (ts.isNewExpression(node) && node.typeArguments?.includes(child as ts.TypeNode)) return;
      if (
        ts.isTaggedTemplateExpression(node) &&
        node.typeArguments?.includes(child as ts.TypeNode)
      ) {
        return;
      }
      if (ts.isHeritageClause(node) && isTypeOnlyNode(child)) return;
      if (
        ts.isExpressionWithTypeArguments(node) &&
        node.typeArguments?.includes(child as ts.TypeNode)
      ) {
        return;
      }
    }
    push(child);
  });
  return out;
}

function compareProjectedNodes(
  tsNode: ts.Node,
  jsNode: ts.Node,
  tsSf: ts.SourceFile,
  jsSf: ts.SourceFile,
  guardOffsets: ReadonlySet<number>,
  checkPrologueAndStarts: boolean,
): AstBijectionResult {
  const t = unwrapTypeWrapper(tsNode);
  if (t.kind !== jsNode.kind) {
    return {
      ok: false,
      reason: `kind mismatch at ${t.getStart(tsSf)}: TS=${ts.SyntaxKind[t.kind]} JS=${ts.SyntaxKind[jsNode.kind]}`,
    };
  }
  if (
    (ts.isSourceFile(t) && ts.isSourceFile(jsNode)) ||
    (ts.isBlock(t) && ts.isBlock(jsNode)) ||
    (ts.isModuleBlock(t) && ts.isModuleBlock(jsNode))
  ) {
    if (checkPrologueAndStarts) {
      const tsStmts = t.statements.filter((s) => !isErasedStatement(s));
      const jsStmts = jsNode.statements.filter(
        (s) => !(ts.isEmptyStatement(s) && guardOffsets.has(s.getStart(jsSf))),
      );
      if (!sameStringArray(extractDirectivePrologue(tsStmts), extractDirectivePrologue(jsStmts))) {
        return { ok: false, reason: "directive prologue mismatch" };
      }
      if (tsStmts.length !== jsStmts.length) {
        return {
          ok: false,
          reason: `statement count mismatch: TS=${tsStmts.length} JS=${jsStmts.length}`,
        };
      }
      for (let i = 0; i < tsStmts.length; i++) {
        const a = tsStmts[i];
        const b = jsStmts[i];
        if (a === undefined || b === undefined) continue;
        const aStart = getEffectiveFirstTokenStart(a, tsSf);
        const bStart = getEffectiveFirstTokenStart(b, jsSf);
        if (a.kind !== b.kind || aStart !== bStart) {
          return {
            ok: false,
            reason: `statement alignment mismatch at #${i}: TS=${ts.SyntaxKind[a.kind]}@${aStart} JS=${ts.SyntaxKind[b.kind]}@${bStart}`,
          };
        }
      }
    }
  }

  if (
    (ts.isClassDeclaration(t) && ts.isClassDeclaration(jsNode)) ||
    (ts.isClassExpression(t) && ts.isClassExpression(jsNode))
  ) {
    const tsMembers = t.members.filter((m) => !isErasedClassMember(m));
    const jsMembers = jsNode.members.filter(
      (m) => !(ts.isSemicolonClassElement(m) && guardOffsets.has(m.getStart(jsSf))),
    );
    if (tsMembers.length !== jsMembers.length) {
      return {
        ok: false,
        reason: `class member count mismatch: TS=${tsMembers.length} JS=${jsMembers.length}`,
      };
    }
    for (let i = 0; i < tsMembers.length; i++) {
      const a = tsMembers[i];
      const b = jsMembers[i];
      if (a === undefined || b === undefined) continue;
      const aStart = getEffectiveFirstTokenStart(a, tsSf);
      const bStart = getEffectiveFirstTokenStart(b, jsSf);
      if (a.kind !== b.kind || aStart !== bStart) {
        return {
          ok: false,
          reason: `class member alignment mismatch at #${i}: TS=${ts.SyntaxKind[a.kind]}@${aStart} JS=${ts.SyntaxKind[b.kind]}@${bStart}`,
        };
      }
    }
  }

  if (
    ts.isBinaryExpression(t) &&
    ts.isBinaryExpression(jsNode) &&
    t.operatorToken.kind !== jsNode.operatorToken.kind
  ) {
    return {
      ok: false,
      reason: `binary operator mismatch at ${t.getStart(tsSf)}: TS=${ts.SyntaxKind[t.operatorToken.kind]} JS=${ts.SyntaxKind[jsNode.operatorToken.kind]}`,
    };
  }
  if (
    (ts.isPrefixUnaryExpression(t) && ts.isPrefixUnaryExpression(jsNode)) ||
    (ts.isPostfixUnaryExpression(t) && ts.isPostfixUnaryExpression(jsNode))
  ) {
    if (t.operator !== jsNode.operator) {
      return { ok: false, reason: `unary operator mismatch at ${t.getStart(tsSf)}` };
    }
  }

  const tsChildren = collectRuntimeChildren(t, true, guardOffsets, tsSf);
  const jsChildren = collectRuntimeChildren(jsNode, false, guardOffsets, jsSf);
  if (tsChildren.length !== jsChildren.length) {
    return {
      ok: false,
      reason: `child count mismatch inside ${ts.SyntaxKind[t.kind]}@${t.getStart(tsSf)}: TS=${tsChildren.length} JS=${jsChildren.length}`,
    };
  }
  for (let i = 0; i < tsChildren.length; i++) {
    const tc = tsChildren[i];
    const jc = jsChildren[i];
    if (tc === undefined || jc === undefined) continue;
    const tText = nodeTextIfLeaf(tc);
    if (tText !== undefined && tText !== nodeTextIfLeaf(jc)) {
      return {
        ok: false,
        reason: `token text mismatch at ${tc.getStart(tsSf)}: TS=${tText} JS=${nodeTextIfLeaf(jc) ?? ""}`,
      };
    }
    const sub = compareProjectedNodes(tc, jc, tsSf, jsSf, guardOffsets, true);
    if (!sub.ok) return sub;
  }
  return { ok: true };
}

export function checkRuntimeAstBijection(
  tsSf: ts.SourceFile,
  jsSourceW: string,
  guardOffsets: ReadonlySet<number>,
): AstBijectionResult {
  const jsSf = ts.createSourceFile(
    "codemode.js",
    jsSourceW,
    ts.ScriptTarget.ESNext,
    false,
    ts.ScriptKind.JS,
  );
  const jsErrors = getParseDiagnostics(jsSf);
  if (jsErrors.length > 0) {
    const first = jsErrors[0];
    const msg =
      first !== undefined ? ts.flattenDiagnosticMessageText(first.messageText, " ") : "parse error";
    return { ok: false, reason: `erased JS parse error: ${msg}` };
  }
  return compareProjectedNodes(tsSf, jsSf, tsSf, jsSf, guardOffsets, true);
}
