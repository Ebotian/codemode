import ts from "typescript";
import type { Diagnostic } from "../../core/diagnostics/diagnostic.ts";
import { isPrecedenceFlippingAssertion, mergeDisjointSpans } from "./erasable-blank.ts";
import {
  buildT4LineStarts,
  type CollectSpansResult,
  containsLineTerminator,
  type ErasableSpan,
  findAngleListBounds,
  findTailOwner,
  getParseDiagnostics,
  hasAbstractModifier,
  hasDeclareModifier,
  isLineTerminator,
  isNonAmbientNamespace,
  makeErasableDiagnostic,
  offsetToLineCol,
  WRAPPER_PREFIX_LEN,
  type WrappedCodemodeSource,
} from "./erasable-types.ts";

export function collectSpansFromSourceFile(
  sf: ts.SourceFile,
  sourceW: string,
  wrapped?: WrappedCodemodeSource,
): CollectSpansResult {
  const diagnostics: Diagnostic[] = [];
  const spans: ErasableSpan[] = [];
  let hasTypeSyntax = false;
  let cachedLs: number[] | undefined;

  const spanOf = (start: number, end: number) => {
    if (wrapped !== undefined) return wrapped.mapWPosToRawSpan(sf.fileName, start, end);
    if (cachedLs === undefined) cachedLs = buildT4LineStarts(sourceW);
    const s = offsetToLineCol(cachedLs, start, sourceW.length);
    const e = offsetToLineCol(cachedLs, end, sourceW.length);
    return {
      source: sf.fileName,
      startLine: s.line,
      startCol: s.col,
      endLine: e.line,
      endCol: e.line === s.line ? Math.max(s.col, e.col) : e.col,
    };
  };

  const reject = (
    code: "E004" | "E403",
    start: number,
    end: number,
    message: string,
    fix: string,
  ): void => {
    diagnostics.push(
      makeErasableDiagnostic(code, spanOf(start, end), message, sourceW.slice(start, end), fix),
    );
  };

  const parseErrs = getParseDiagnostics(sf);
  if (parseErrs.length > 0) {
    const first = parseErrs[0];
    const start = first?.start ?? WRAPPER_PREFIX_LEN;
    const len = first?.length ?? 1;
    const msg =
      first !== undefined
        ? ts.flattenDiagnosticMessageText(first.messageText, " ")
        : "TypeScript parse error";
    const fixHint =
      msg.includes("Unterminated string literal") || msg.includes("Unterminated template literal")
        ? "fix JS syntax (use backticks `...` for multiline strings, or tools.write for scripts)"
        : "fix JS/TS syntax error (check quotes, escapes, and commas)";
    reject("E004", start, start + len, `TS parse error: ${msg}`, fixHint);
    return { ok: false, spans: [], diagnostics, hasTypeSyntax: false };
  }

  const pushSpan = (
    start: number,
    end: number,
    kind: ErasableSpan["kind"],
    ownerStatement?: ts.Node,
    ownerList?: ts.Node,
  ): void => {
    if (end > start) {
      hasTypeSyntax = true;
      spans.push({
        start,
        end,
        kind,
        ...(ownerStatement !== undefined ? { ownerStatement } : {}),
        ...(ownerList !== undefined ? { ownerList } : {}),
      });
    }
  };

  const eraseTypeAnnotation = (node: ts.Node, typeNode: ts.TypeNode, anchorEnd: number): void => {
    const colonPos = sourceW.indexOf(":", anchorEnd);
    const start =
      colonPos >= anchorEnd && colonPos < typeNode.getStart(sf) ? colonPos : typeNode.getStart(sf);
    pushSpan(start, typeNode.getEnd(), "inline", node);
  };

  const eraseAngleList = (
    ownerStart: number,
    nodes: ts.NodeArray<ts.TypeNode> | ts.NodeArray<ts.TypeParameterDeclaration>,
  ): boolean => {
    const bounds = findAngleListBounds(sourceW, sf, ownerStart, nodes);
    if (bounds === null) {
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      reject(
        "E403",
        first?.getStart(sf) ?? ownerStart,
        last?.getEnd() ?? ownerStart + 1,
        "could not locate enclosing '<...>' bounds for type list",
        "simplify generic type syntax",
      );
      return false;
    }
    pushSpan(bounds.open, bounds.closeEnd, "inline");
    return true;
  };

  const visit = (node: ts.Node): void => {
    if (ts.canHaveDecorators(node)) {
      const decs = ts.getDecorators(node);
      if (decs !== undefined && decs.length > 0 && decs[0] !== undefined) {
        reject(
          "E403",
          decs[0].getStart(sf),
          decs[0].getEnd(),
          "decorators are unsupported by quickjs-wasi@3.6.2 and cannot be erased",
          "remove decorator syntax",
        );
        return;
      }
    }
    if (ts.canHaveModifiers(node)) {
      const acc = ts.getModifiers(node)?.find((m) => m.kind === ts.SyntaxKind.AccessorKeyword);
      if (acc !== undefined) {
        reject(
          "E403",
          acc.getStart(sf),
          acc.getEnd(),
          "class 'accessor' auto-accessors are unsupported by quickjs-wasi@3.6.2",
          "use explicit get/set accessors",
        );
        return;
      }
    }
    if (ts.isTypeAssertionExpression(node)) {
      reject(
        "E403",
        node.getStart(sf),
        node.getEnd(),
        "prefix angle-bracket <T>x type assertion is forbidden by TS1294",
        "use 'expr as T' instead of '<T>expr'",
      );
      return;
    }
    if (ts.isImportEqualsDeclaration(node)) {
      reject(
        "E403",
        node.getStart(sf),
        node.getEnd(),
        "import = syntax is forbidden by TS1294",
        "use standard ES import syntax",
      );
      return;
    }
    if (ts.isExportAssignment(node) && node.isExportEquals) {
      reject(
        "E403",
        node.getStart(sf),
        node.getEnd(),
        "export = syntax is forbidden by TS1294",
        "use standard ES export syntax",
      );
      return;
    }
    if (ts.isEnumDeclaration(node)) {
      if (hasDeclareModifier(node)) {
        pushSpan(node.getStart(sf), node.getEnd(), "declaration", node, node.parent);
        return;
      }
      reject(
        "E403",
        node.getStart(sf),
        node.getEnd(),
        "runtime enum / const enum is forbidden by TS1294",
        "replace with an object literal or union type",
      );
      return;
    }
    if (ts.isModuleDeclaration(node)) {
      if (hasDeclareModifier(node) || !isNonAmbientNamespace(node)) {
        pushSpan(node.getStart(sf), node.getEnd(), "declaration", node, node.parent);
        return;
      }
      reject(
        "E403",
        node.getStart(sf),
        node.getEnd(),
        "runtime-instantiated namespace/module is forbidden by TS1294",
        "use plain objects or ES modules",
      );
      return;
    }
    if (
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      (ts.isStatement(node) && hasDeclareModifier(node)) ||
      (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly === true) ||
      (ts.isExportDeclaration(node) && node.isTypeOnly) ||
      (ts.isFunctionDeclaration(node) && node.body === undefined)
    ) {
      pushSpan(node.getStart(sf), node.getEnd(), "declaration", node, node.parent);
      return;
    }
    if (
      ts.isClassElement(node) &&
      (ts.isIndexSignatureDeclaration(node) ||
        hasDeclareModifier(node) ||
        hasAbstractModifier(node) ||
        (ts.isConstructorDeclaration(node) && node.body === undefined) ||
        (ts.isMethodDeclaration(node) && node.body === undefined) ||
        ((ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) &&
          node.body === undefined))
    ) {
      pushSpan(node.getStart(sf), node.getEnd(), "member", node, node.parent);
      return;
    }
    if (ts.isParameter(node)) {
      const mods = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
      if (
        mods?.some(
          (m) =>
            m.kind === ts.SyntaxKind.PublicKeyword ||
            m.kind === ts.SyntaxKind.PrivateKeyword ||
            m.kind === ts.SyntaxKind.ProtectedKeyword ||
            m.kind === ts.SyntaxKind.ReadonlyKeyword ||
            m.kind === ts.SyntaxKind.OverrideKeyword,
        )
      ) {
        reject(
          "E403",
          node.getStart(sf),
          node.getEnd(),
          "constructor parameter property is forbidden by TS1294",
          "declare explicit class field and assign inside constructor",
        );
        return;
      }
      if (ts.isIdentifier(node.name) && node.name.text === "this") {
        let end = node.getEnd();
        let p = end;
        while (p < sourceW.length && /\s/.test(sourceW[p] ?? "")) p++;
        if (sourceW[p] === ",") end = p + 1;
        pushSpan(node.getStart(sf), end, "inline");
        return;
      }
      if (node.questionToken !== undefined) {
        pushSpan(node.questionToken.getStart(sf), node.questionToken.getEnd(), "inline");
      }
      if (node.type !== undefined) {
        eraseTypeAnnotation(node, node.type, node.questionToken?.getEnd() ?? node.name.getEnd());
      }
    }
    if (ts.canHaveModifiers(node) && !ts.isParameter(node)) {
      for (const m of ts.getModifiers(node) ?? []) {
        if (
          m.kind === ts.SyntaxKind.PublicKeyword ||
          m.kind === ts.SyntaxKind.PrivateKeyword ||
          m.kind === ts.SyntaxKind.ProtectedKeyword ||
          m.kind === ts.SyntaxKind.ReadonlyKeyword ||
          m.kind === ts.SyntaxKind.OverrideKeyword ||
          m.kind === ts.SyntaxKind.AbstractKeyword
        ) {
          pushSpan(m.getStart(sf), m.getEnd(), "modifier");
        }
      }
    }
    if (ts.isPropertyDeclaration(node)) {
      if (node.questionToken !== undefined) {
        pushSpan(node.questionToken.getStart(sf), node.questionToken.getEnd(), "inline");
      }
      if (node.exclamationToken !== undefined) {
        pushSpan(node.exclamationToken.getStart(sf), node.exclamationToken.getEnd(), "inline");
      }
      if (node.type !== undefined) {
        const anchor =
          node.exclamationToken?.getEnd() ?? node.questionToken?.getEnd() ?? node.name.getEnd();
        const colonPos = sourceW.indexOf(":", anchor);
        const start =
          colonPos >= anchor && colonPos < node.type.getStart(sf)
            ? colonPos
            : node.type.getStart(sf);
        const tail = node.initializer === undefined ? findTailOwner(node.type) : {};
        pushSpan(
          start,
          node.type.getEnd(),
          tail.ownerStatement !== undefined ? "trailing-assertion" : "inline",
          tail.ownerStatement,
          tail.ownerList,
        );
      }
    }
    if (ts.isMethodDeclaration(node) && node.questionToken !== undefined) {
      pushSpan(node.questionToken.getStart(sf), node.questionToken.getEnd(), "inline");
    }
    if (ts.isVariableDeclaration(node)) {
      if (node.exclamationToken !== undefined) {
        pushSpan(node.exclamationToken.getStart(sf), node.exclamationToken.getEnd(), "inline");
      }
      if (node.type !== undefined) {
        const anchor = node.exclamationToken?.getEnd() ?? node.name.getEnd();
        const colonPos = sourceW.indexOf(":", anchor);
        const start =
          colonPos >= anchor && colonPos < node.type.getStart(sf)
            ? colonPos
            : node.type.getStart(sf);
        const tail = node.initializer === undefined ? findTailOwner(node.type) : {};
        pushSpan(
          start,
          node.type.getEnd(),
          tail.ownerStatement !== undefined ? "trailing-assertion" : "inline",
          tail.ownerStatement,
          tail.ownerList,
        );
      }
    }
    if (ts.isArrowFunction(node)) {
      if (node.typeParameters !== undefined && node.typeParameters.length > 0) {
        const isAsync = ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword);
        const bounds = findAngleListBounds(sourceW, sf, node.getStart(sf), node.typeParameters);
        if (bounds === null) {
          eraseAngleList(node.getStart(sf), node.typeParameters);
          return;
        }
        const afterTp = bounds.closeEnd;
        if (isAsync) {
          let p = afterTp;
          while (p < sourceW.length && (sourceW[p] === " " || sourceW[p] === "\t")) p++;
          if (p < sourceW.length && isLineTerminator(sourceW.charCodeAt(p))) {
            reject(
              "E403",
              node.getStart(sf),
              afterTp,
              "line terminator after async arrow type parameters violates [no LineTerminator here]",
              "keep 'async <T>(...)' on a single line",
            );
            return;
          }
        }
        pushSpan(bounds.open, bounds.closeEnd, "inline");
      }
      if (node.type !== undefined) {
        const arrowStart = node.equalsGreaterThanToken.getStart(sf);
        const searchStart =
          node.parameters.length > 0
            ? (node.parameters[node.parameters.length - 1]?.getEnd() ?? node.getStart(sf))
            : node.getStart(sf);
        const colonPos = sourceW.indexOf(":", searchStart);
        const spanStart =
          colonPos >= 0 && colonPos < node.type.getStart(sf) ? colonPos : node.type.getStart(sf);
        if (containsLineTerminator(sourceW, spanStart, arrowStart)) {
          reject(
            "E403",
            spanStart,
            arrowStart,
            "line terminator in arrow return-type annotation violates [no LineTerminator here]",
            "keep return type annotation on the same line as '=>'",
          );
          return;
        }
        pushSpan(spanStart, node.type.getEnd(), "inline");
      }
    } else if (
      (ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isGetAccessorDeclaration(node) ||
        ts.isSetAccessorDeclaration(node)) &&
      node.type !== undefined
    ) {
      const anchor = node.body?.getStart(sf) ?? node.getEnd();
      const closeParen = sourceW.lastIndexOf(")", node.type.getStart(sf));
      const colonPos = closeParen >= 0 ? sourceW.indexOf(":", closeParen) : node.type.getStart(sf);
      if (colonPos >= 0 && colonPos < anchor) {
        pushSpan(colonPos, node.type.getEnd(), "inline");
      }
    }
    if (
      (ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isClassExpression(node)) &&
      node.typeParameters !== undefined &&
      node.typeParameters.length > 0
    ) {
      if (!eraseAngleList(node.getStart(sf), node.typeParameters)) return;
    }
    if (ts.isHeritageClause(node) && node.token === ts.SyntaxKind.ImplementsKeyword) {
      pushSpan(node.getStart(sf), node.getEnd(), "inline");
      return;
    }
    if (
      (ts.isCallExpression(node) ||
        ts.isNewExpression(node) ||
        ts.isTaggedTemplateExpression(node) ||
        ts.isExpressionWithTypeArguments(node)) &&
      node.typeArguments !== undefined &&
      node.typeArguments.length > 0
    ) {
      const anchorEnd = ts.isTaggedTemplateExpression(node)
        ? node.tag.getEnd()
        : node.expression.getEnd();
      if (!eraseAngleList(anchorEnd, node.typeArguments)) return;
    }
    if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)) {
      if (isPrecedenceFlippingAssertion(node)) {
        reject(
          "E403",
          node.getStart(sf),
          node.getEnd(),
          "unparenthesized assertion reassociates JS operator precedence on erasure",
          "wrap inner expression in parentheses",
        );
        return;
      }
      if (ts.isPostfixUnaryExpression(node.parent) && node.parent.operand === node) {
        if (containsLineTerminator(sourceW, node.expression.getEnd(), node.getEnd())) {
          reject(
            "E403",
            node.expression.getEnd(),
            node.getEnd(),
            "erased assertion bridges [no LineTerminator here] before ++/--",
            "remove line break before postfix operator",
          );
          return;
        }
      }
      const tail = findTailOwner(node);
      pushSpan(
        node.expression.getEnd(),
        node.getEnd(),
        "trailing-assertion",
        tail.ownerStatement,
        tail.ownerList,
      );
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  if (diagnostics.length > 0) return { ok: false, spans: [], diagnostics, hasTypeSyntax };
  return { ok: true, spans: mergeDisjointSpans(spans), diagnostics: [], hasTypeSyntax };
}
