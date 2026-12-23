import ts from "typescript";
import { type BlankedResult, type ErasableSpan, isLineTerminator } from "./erasable-types.ts";

const CONTINUATION_STARTERS = new Set([
  "(",
  "[",
  "`",
  "/",
  "*",
  ".",
  "?.",
  "<",
  "=",
  ",",
  "?",
  ":",
  "&",
  "|",
  "^",
  "in",
  "instanceof",
]);

function getExprPrecedence(expr: ts.Expression): number {
  if (ts.isParenthesizedExpression(expr)) return 100;
  if (ts.isConditionalExpression(expr)) return 4;
  if (ts.isBinaryExpression(expr)) {
    switch (expr.operatorToken.kind) {
      case ts.SyntaxKind.CommaToken:
        return 1;
      case ts.SyntaxKind.EqualsToken:
      case ts.SyntaxKind.PlusEqualsToken:
      case ts.SyntaxKind.MinusEqualsToken:
      case ts.SyntaxKind.AsteriskEqualsToken:
      case ts.SyntaxKind.SlashEqualsToken:
        return 3;
      case ts.SyntaxKind.BarBarToken:
      case ts.SyntaxKind.QuestionQuestionToken:
        return 5;
      case ts.SyntaxKind.AmpersandAmpersandToken:
        return 6;
      case ts.SyntaxKind.BarToken:
        return 7;
      case ts.SyntaxKind.CaretToken:
        return 8;
      case ts.SyntaxKind.AmpersandToken:
        return 9;
      case ts.SyntaxKind.EqualsEqualsToken:
      case ts.SyntaxKind.ExclamationEqualsToken:
      case ts.SyntaxKind.EqualsEqualsEqualsToken:
      case ts.SyntaxKind.ExclamationEqualsEqualsToken:
        return 10;
      case ts.SyntaxKind.LessThanToken:
      case ts.SyntaxKind.GreaterThanToken:
      case ts.SyntaxKind.LessThanEqualsToken:
      case ts.SyntaxKind.GreaterThanEqualsToken:
      case ts.SyntaxKind.InKeyword:
      case ts.SyntaxKind.InstanceOfKeyword:
        return 11;
      case ts.SyntaxKind.LessThanLessThanToken:
      case ts.SyntaxKind.GreaterThanGreaterThanToken:
      case ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken:
        return 12;
      case ts.SyntaxKind.PlusToken:
      case ts.SyntaxKind.MinusToken:
        return 13;
      case ts.SyntaxKind.AsteriskToken:
      case ts.SyntaxKind.SlashToken:
      case ts.SyntaxKind.PercentToken:
        return 14;
      case ts.SyntaxKind.AsteriskAsteriskToken:
        return 15;
      default:
        return 12;
    }
  }
  if (
    ts.isPrefixUnaryExpression(expr) ||
    ts.isTypeOfExpression(expr) ||
    ts.isVoidExpression(expr) ||
    ts.isDeleteExpression(expr) ||
    ts.isAwaitExpression(expr)
  ) {
    return 16;
  }
  if (ts.isPostfixUnaryExpression(expr)) return 17;
  if (
    ts.isCallExpression(expr) ||
    ts.isPropertyAccessExpression(expr) ||
    ts.isElementAccessExpression(expr) ||
    ts.isNewExpression(expr)
  ) {
    return 18;
  }
  return 100;
}

function getParentOperatorPrecedence(parent: ts.Node, child: ts.Node): number {
  if (ts.isBinaryExpression(parent)) return getExprPrecedence(parent);
  if (ts.isPrefixUnaryExpression(parent) && parent.operand === child) return 16;
  if (ts.isPostfixUnaryExpression(parent) && parent.operand === child) return 17;
  if (ts.isCallExpression(parent) && parent.expression === child) return 18;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === child) return 18;
  if (ts.isElementAccessExpression(parent) && parent.expression === child) return 18;
  if (ts.isConditionalExpression(parent) && parent.condition === child) return 4;
  return 0;
}

export function isPrecedenceFlippingAssertion(
  node: ts.AsExpression | ts.SatisfiesExpression | ts.NonNullExpression,
): boolean {
  const inner = node.expression;
  if (ts.isParenthesizedExpression(inner)) return false;
  let directChild: ts.Node = node;
  let outer: ts.Node | undefined = node.parent;
  while (
    outer !== undefined &&
    (ts.isAsExpression(outer) || ts.isSatisfiesExpression(outer) || ts.isNonNullExpression(outer))
  ) {
    directChild = outer;
    outer = outer.parent;
  }
  if (outer === undefined) return false;
  const outerPrec = getParentOperatorPrecedence(outer, directChild);
  if (outerPrec === 0) return false;
  return getExprPrecedence(inner) < outerPrec;
}

export function mergeDisjointSpans(rawSpans: ErasableSpan[]): ErasableSpan[] {
  if (rawSpans.length === 0) return [];
  const sorted = [...rawSpans].sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: ErasableSpan[] = [];
  for (const s of sorted) {
    if (s.end <= s.start) continue;
    const prev = merged[merged.length - 1];
    if (prev === undefined || s.start >= prev.end) {
      merged.push(s);
    } else if (s.end > prev.end) {
      merged[merged.length - 1] = { ...prev, end: s.end };
    }
  }
  return merged;
}

function findContinuationStarter(text: string, from: number): string | null {
  let p = from;
  while (p < text.length) {
    const ch = text[p] ?? "";
    if (ch === " " || ch === "\t" || isLineTerminator(text.charCodeAt(p))) {
      p++;
      continue;
    }
    if (ch === "/" && text[p + 1] === "/") {
      while (p < text.length && !isLineTerminator(text.charCodeAt(p))) p++;
      continue;
    }
    if (ch === "/" && text[p + 1] === "*") {
      const close = text.indexOf("*/", p + 2);
      if (close < 0) return null;
      p = close + 2;
      continue;
    }
    break;
  }
  if (p >= text.length) return null;
  const two = text.slice(p, p + 2);
  if (two === "++" || two === "--") return null;
  if (two === "?.") return "?.";
  const ch = text[p] ?? "";
  if (ch === "+" || ch === "-") return ch;
  if (CONTINUATION_STARTERS.has(ch)) return ch;
  if (text.startsWith("instanceof", p) && !/[A-Za-z0-9_$]/.test(text[p + 10] ?? "")) {
    return "instanceof";
  }
  if (text.startsWith("in", p) && !/[A-Za-z0-9_$]/.test(text[p + 2] ?? "")) {
    return "in";
  }
  return null;
}

function prevNonWsChar(text: string, from: number): string {
  let p = from - 1;
  while (p >= 0) {
    const ch = text[p] ?? "";
    if (ch === " " || ch === "\t" || isLineTerminator(text.charCodeAt(p))) {
      p--;
      continue;
    }
    return ch;
  }
  return "";
}

function lastNonTermIndex(text: string, start: number, end: number): number {
  for (let i = end - 1; i >= start; i--) {
    if (!isLineTerminator(text.charCodeAt(i))) return i;
  }
  return -1;
}

function isPrevBlockStatementClose(stmt: ts.Node | undefined): boolean {
  if (stmt === undefined) return false;
  return (
    ts.isBlock(stmt) ||
    ts.isFunctionDeclaration(stmt) ||
    ts.isClassDeclaration(stmt) ||
    ts.isIfStatement(stmt) ||
    ts.isForStatement(stmt) ||
    ts.isForInStatement(stmt) ||
    ts.isForOfStatement(stmt) ||
    ts.isWhileStatement(stmt) ||
    ts.isTryStatement(stmt) ||
    ts.isSwitchStatement(stmt)
  );
}

function blankSlicePreservingTerminators(sourceW: string, start: number, end: number): string {
  let hasTerm = false;
  for (let i = start; i < end; i++) {
    if (isLineTerminator(sourceW.charCodeAt(i))) {
      hasTerm = true;
      break;
    }
  }
  if (!hasTerm) return " ".repeat(end - start);
  let out = "";
  let runStart = start;
  for (let i = start; i < end; i++) {
    if (isLineTerminator(sourceW.charCodeAt(i))) {
      if (i > runStart) out += " ".repeat(i - runStart);
      out += sourceW[i] ?? "";
      runStart = i + 1;
    }
  }
  if (end > runStart) out += " ".repeat(end - runStart);
  return out;
}

export function applyBlankingWithAsiGuard(
  sourceW: string,
  spans: readonly ErasableSpan[],
): BlankedResult {
  const guardOffsets = new Set<number>();
  let needsGuardScan = false;
  let blanked = "";
  let cursor = 0;
  for (const s of spans) {
    if (
      s.kind === "declaration" ||
      s.kind === "member" ||
      (s.kind === "trailing-assertion" &&
        s.ownerStatement !== undefined &&
        s.ownerList !== undefined)
    ) {
      needsGuardScan = true;
    }
    if (s.start > cursor) blanked += sourceW.slice(cursor, s.start);
    blanked += blankSlicePreservingTerminators(sourceW, s.start, s.end);
    cursor = s.end;
  }
  if (cursor < sourceW.length) blanked += sourceW.slice(cursor);
  if (!needsGuardScan) {
    return { wrappedJs: blanked, guardOffsets };
  }

  const semiPositions: number[] = [];
  for (const s of spans) {
    if (s.kind !== "declaration" && s.kind !== "member") continue;
    const prevCh = prevNonWsChar(blanked, s.start);
    if (prevCh === "" || prevCh === ";" || prevCh === "{") continue;
    if (prevCh === "}" && isPrevBlockStatementClose(s.ownerStatement)) continue;
    const starter = findContinuationStarter(blanked, s.end);
    if (starter !== null && !isLineTerminator(sourceW.charCodeAt(s.start))) {
      semiPositions.push(s.start);
      guardOffsets.add(s.start);
    }
  }
  for (const s of spans) {
    if (
      s.kind !== "trailing-assertion" ||
      s.ownerStatement === undefined ||
      s.ownerList === undefined
    ) {
      continue;
    }
    if (isPrevBlockStatementClose(s.ownerStatement)) continue;
    const starter = findContinuationStarter(blanked, s.end);
    if (starter !== null && !blanked.slice(s.end).trimStart().startsWith(";")) {
      const idx = lastNonTermIndex(sourceW, s.start, s.end);
      if (idx >= s.start && !guardOffsets.has(idx)) {
        semiPositions.push(idx);
        guardOffsets.add(idx);
      }
    }
  }
  if (semiPositions.length === 0) {
    return { wrappedJs: blanked, guardOffsets };
  }
  semiPositions.sort((a, b) => a - b);
  let out = "";
  let pos = 0;
  for (const idx of semiPositions) {
    out += `${blanked.slice(pos, idx)};`;
    pos = idx + 1;
  }
  out += blanked.slice(pos);
  return { wrappedJs: out, guardOffsets };
}
