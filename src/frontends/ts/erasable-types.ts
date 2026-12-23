import ts from "typescript";
import type { Diagnostic, SourceSpan } from "../../core/diagnostics/diagnostic.ts";

export const WRAPPER_PREFIX = "(async () => {";
export const WRAPPER_SUFFIX = "\n})";
export const WRAPPER_PREFIX_LEN = WRAPPER_PREFIX.length;

export interface WrappedCodemodeSource {
  readonly raw: string;
  readonly header: string;
  readonly body: string;
  readonly wrapped: string;
  readonly lineStarts: readonly number[];
  readonly mapWPosToRawSpan: (fileName: string, wStart: number, wEnd: number) => SourceSpan;
}

export type ErasableSpanKind =
  "declaration" | "member" | "inline" | "trailing-assertion" | "modifier";

export interface ErasableSpan {
  readonly start: number;
  readonly end: number;
  readonly kind: ErasableSpanKind;
  readonly ownerStatement?: ts.Node;
  readonly ownerList?: ts.Node;
}

export interface CollectSpansResult {
  readonly ok: boolean;
  readonly spans: readonly ErasableSpan[];
  readonly diagnostics: readonly Diagnostic[];
  readonly hasTypeSyntax: boolean;
}

export interface BlankedResult {
  readonly wrappedJs: string;
  readonly guardOffsets: ReadonlySet<number>;
}

export interface AstBijectionResult {
  readonly ok: boolean;
  readonly reason?: string;
}

export interface ErasureResult {
  readonly ok: boolean;
  readonly code: string;
  readonly changed: boolean;
  readonly rewrittenSpans: number;
  readonly diagnostics: readonly Diagnostic[];
  readonly guardOffsets: readonly number[];
}

export function isLineTerminator(codeUnit: number): boolean {
  return (
    codeUnit === 0x0a || // LF
    codeUnit === 0x0d || // CR
    codeUnit === 0x2028 || // U+2028 LS
    codeUnit === 0x2029 // U+2029 PS
  );
}

export function containsLineTerminator(text: string, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    if (isLineTerminator(text.charCodeAt(i))) return true;
  }
  return false;
}

export function buildT4LineStarts(text: string): number[] {
  const starts: number[] = [0];
  for (let i = 0; i < text.length; i++) {
    const cu = text.charCodeAt(i);
    if (cu === 0x0d) {
      if (i + 1 < text.length && text.charCodeAt(i + 1) === 0x0a) {
        i++;
      }
      starts.push(i + 1);
    } else if (cu === 0x0a || cu === 0x2028 || cu === 0x2029) {
      starts.push(i + 1);
    }
  }
  return starts;
}

export function offsetToLineCol(
  lineStarts: readonly number[],
  offset: number,
  maxLen: number,
): { readonly line: number; readonly col: number } {
  const clamped = Math.max(0, Math.min(offset, maxLen));
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((lineStarts[mid] ?? 0) <= clamped) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  const lineStart = lineStarts[lo] ?? 0;
  return { line: lo + 1, col: clamped - lineStart + 1 };
}

export function getParseDiagnostics(sf: ts.SourceFile): readonly ts.Diagnostic[] {
  const carrier = sf as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] };
  return Array.isArray(carrier.parseDiagnostics) ? carrier.parseDiagnostics : [];
}

export function isNonAmbientNamespace(node: ts.ModuleDeclaration): boolean {
  const mods = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  if (mods?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)) {
    return false;
  }
  let cur: ts.ModuleBody | undefined = node.body;
  while (cur !== undefined) {
    if (ts.isModuleBlock(cur)) {
      for (const stmt of cur.statements) {
        if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) {
          continue;
        }
        if (ts.isModuleDeclaration(stmt)) {
          if (isNonAmbientNamespace(stmt)) return true;
          continue;
        }
        if (ts.isEmptyStatement(stmt)) continue;
        return true;
      }
      return false;
    }
    if (ts.isModuleDeclaration(cur)) {
      cur = cur.body;
      continue;
    }
    return true;
  }
  return false;
}

export function isUninstantiatedNamespace(node: ts.ModuleDeclaration): boolean {
  if (ts.canHaveModifiers(node)) {
    const mods = ts.getModifiers(node);
    if (mods?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)) {
      return false;
    }
  }
  return !isNonAmbientNamespace(node);
}

export function hasDeclareModifier(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  const mods = ts.getModifiers(node);
  return mods?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword) === true;
}

export function hasAbstractModifier(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  const mods = ts.getModifiers(node);
  return mods?.some((m) => m.kind === ts.SyntaxKind.AbstractKeyword) === true;
}

export function findAngleListBounds(
  sourceW: string,
  sf: ts.SourceFile,
  anchorStart: number,
  nodes: ts.NodeArray<ts.TypeNode> | ts.NodeArray<ts.TypeParameterDeclaration>,
): { readonly open: number; readonly closeEnd: number } | null {
  const first = nodes[0];
  const last = nodes[nodes.length - 1];
  if (first === undefined || last === undefined) return null;
  const scanOpen = ts.createScanner(
    ts.ScriptTarget.ESNext,
    true,
    ts.LanguageVariant.Standard,
    sourceW,
  );
  scanOpen.setTextPos(anchorStart);
  const firstStart = first.getStart(sf);
  let open = -1;
  while (true) {
    const tok = scanOpen.scan();
    const tokPos = scanOpen.getTokenPos();
    if (tok === ts.SyntaxKind.EndOfFileToken || tokPos >= firstStart) break;
    if (tok === ts.SyntaxKind.LessThanToken) open = tokPos;
  }
  if (open < 0) return null;
  const scanClose = ts.createScanner(
    ts.ScriptTarget.ESNext,
    true,
    ts.LanguageVariant.Standard,
    sourceW,
  );
  scanClose.setTextPos(last.getEnd());
  let tok = scanClose.scan();
  if (tok === ts.SyntaxKind.CommaToken) tok = scanClose.scan();
  if (
    tok === ts.SyntaxKind.GreaterThanGreaterThanToken ||
    tok === ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken ||
    tok === ts.SyntaxKind.GreaterThanEqualsToken ||
    tok === ts.SyntaxKind.GreaterThanGreaterThanEqualsToken ||
    tok === ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken
  ) {
    tok = scanClose.reScanGreaterToken();
  }
  if (tok !== ts.SyntaxKind.GreaterThanToken) return null;
  return { open, closeEnd: scanClose.getTokenPos() + 1 };
}

export function findTailOwner(node: ts.Node): {
  readonly ownerStatement?: ts.Node;
  readonly ownerList?: ts.Node;
} {
  let cur: ts.Node = node;
  const endPos = node.getEnd();
  while (cur.parent !== undefined) {
    const parent = cur.parent;
    if (
      (ts.isSourceFile(parent) ||
        ts.isBlock(parent) ||
        ts.isModuleBlock(parent) ||
        ts.isCaseClause(parent) ||
        ts.isDefaultClause(parent) ||
        ts.isClassDeclaration(parent) ||
        ts.isClassExpression(parent)) &&
      cur.getEnd() === endPos
    ) {
      return { ownerStatement: cur, ownerList: parent };
    }
    if (cur.getEnd() !== endPos) break;
    cur = parent;
  }
  return {};
}

export function makeErasableDiagnostic(
  code: "E004" | "E403",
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
    snippet: snippet.slice(0, 120),
    fix,
    repro: `cm-ts-erase:${span.startLine}:${span.startCol}`,
  };
}
