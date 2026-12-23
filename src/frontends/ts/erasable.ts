import ts from "typescript";
import { checkRuntimeAstBijection } from "./erasable-ast.ts";
import { applyBlankingWithAsiGuard } from "./erasable-blank.ts";
import { collectSpansFromSourceFile } from "./erasable-collect.ts";
import {
  type AstBijectionResult,
  type BlankedResult,
  buildT4LineStarts,
  type CollectSpansResult,
  type ErasableSpan,
  type ErasureResult,
  makeErasableDiagnostic,
  offsetToLineCol,
  WRAPPER_PREFIX,
  WRAPPER_PREFIX_LEN,
  WRAPPER_SUFFIX,
  type WrappedCodemodeSource,
} from "./erasable-types.ts";

export type {
  AstBijectionResult,
  BlankedResult,
  CollectSpansResult,
  ErasableSpan,
  ErasureResult,
  WrappedCodemodeSource,
};

const OPTIONS_HEADER_RE = /^\/\/\s*@options:.*(?:\r\n|\r|\n|\u2028|\u2029)?/;

function splitOptionsHeader(rawCode: string): { readonly header: string; readonly body: string } {
  const m = OPTIONS_HEADER_RE.exec(rawCode);
  if (m === null) return { header: "", body: rawCode };
  const full = m[0];
  const termMatch = /(\r\n|\r|\n|\u2028|\u2029)$/.exec(full);
  if (termMatch === null) return { header: full, body: "" };
  const headerLen = full.length - termMatch[0].length;
  return { header: rawCode.slice(0, headerLen), body: rawCode.slice(headerLen) };
}

export function wrapAsyncBody(rawCode: string): WrappedCodemodeSource {
  const { header, body } = splitOptionsHeader(rawCode);
  const wrapped = `${WRAPPER_PREFIX}${body}${WRAPPER_SUFFIX}`;
  let cachedLineStarts: number[] | undefined;
  const getLineStarts = (): number[] => {
    if (cachedLineStarts === undefined) cachedLineStarts = buildT4LineStarts(rawCode);
    return cachedLineStarts;
  };
  return {
    raw: rawCode,
    header,
    body,
    wrapped,
    get lineStarts(): readonly number[] {
      return getLineStarts();
    },
    mapWPosToRawSpan(fileName: string, wStart: number, wEnd: number) {
      const ls = getLineStarts();
      const rawStart = Math.max(header.length, wStart - WRAPPER_PREFIX_LEN + header.length);
      const rawEnd = Math.max(rawStart, wEnd - WRAPPER_PREFIX_LEN + header.length);
      const s = offsetToLineCol(ls, rawStart, rawCode.length);
      const e = offsetToLineCol(ls, rawEnd, rawCode.length);
      return {
        source: fileName,
        startLine: s.line,
        startCol: s.col,
        endLine: e.line,
        endCol: e.line === s.line ? Math.max(s.col, e.col) : e.col,
      };
    },
  };
}

export function collectErasableSpans(
  sf: ts.SourceFile,
  sourceW: string,
  wrapped?: WrappedCodemodeSource,
): CollectSpansResult {
  return collectSpansFromSourceFile(sf, sourceW, wrapped);
}

export function blankSpansWithAsiGuard(
  sourceW: string,
  _sf: ts.SourceFile,
  spans: readonly ErasableSpan[],
): BlankedResult {
  return applyBlankingWithAsiGuard(sourceW, spans);
}

export function verifyRuntimeAstBijection(
  tsSf: ts.SourceFile,
  jsSourceW: string,
  guardOffsets: ReadonlySet<number>,
): AstBijectionResult {
  return checkRuntimeAstBijection(tsSf, jsSourceW, guardOffsets);
}

export function eraseCodemodeTypes(rawCode: string, fileName = "codemode.ts"): ErasureResult {
  const wrapped = wrapAsyncBody(rawCode);
  const tsSf = ts.createSourceFile(
    fileName,
    wrapped.wrapped,
    ts.ScriptTarget.ESNext,
    true,
    ts.ScriptKind.TS,
  );
  const collected = collectErasableSpans(tsSf, wrapped.wrapped, wrapped);
  if (!collected.ok) {
    return {
      ok: false,
      code: rawCode,
      changed: false,
      rewrittenSpans: 0,
      diagnostics: collected.diagnostics,
      guardOffsets: [],
    };
  }
  if (collected.spans.length === 0) {
    const bij = verifyRuntimeAstBijection(tsSf, wrapped.wrapped, new Set());
    if (!bij.ok) {
      return {
        ok: false,
        code: rawCode,
        changed: false,
        rewrittenSpans: 0,
        diagnostics: [
          makeErasableDiagnostic(
            "E403",
            wrapped.mapWPosToRawSpan(fileName, WRAPPER_PREFIX_LEN, WRAPPER_PREFIX_LEN + 1),
            `un-erased TypeScript syntax or JS parse failure: ${bij.reason ?? "mismatch"}`,
            rawCode.slice(0, 80),
            "remove unsupported TypeScript syntax or write plain JavaScript",
          ),
        ],
        guardOffsets: [],
      };
    }
    return {
      ok: true,
      code: rawCode,
      changed: false,
      rewrittenSpans: 0,
      diagnostics: [],
      guardOffsets: [],
    };
  }
  const blanked = blankSpansWithAsiGuard(wrapped.wrapped, tsSf, collected.spans);
  const bij = verifyRuntimeAstBijection(tsSf, blanked.wrappedJs, blanked.guardOffsets);
  if (!bij.ok) {
    return {
      ok: false,
      code: rawCode,
      changed: false,
      rewrittenSpans: 0,
      diagnostics: [
        makeErasableDiagnostic(
          "E403",
          wrapped.mapWPosToRawSpan(fileName, WRAPPER_PREFIX_LEN, WRAPPER_PREFIX_LEN + 1),
          `erased AST bijection failed: ${bij.reason ?? "mismatch"}`,
          rawCode.slice(0, 80),
          "simplify type syntax or write plain JavaScript",
        ),
      ],
      guardOffsets: [],
    };
  }
  const erasedBody = blanked.wrappedJs.slice(
    WRAPPER_PREFIX_LEN,
    blanked.wrappedJs.length - WRAPPER_SUFFIX.length,
  );
  const outCode = `${wrapped.header}${erasedBody}`;
  const rawGuardOffsets = [...blanked.guardOffsets].map(
    (wOff) => wOff - WRAPPER_PREFIX_LEN + wrapped.header.length,
  );
  return {
    ok: true,
    code: outCode,
    changed: outCode !== rawCode,
    rewrittenSpans: collected.spans.length,
    diagnostics: [],
    guardOffsets: rawGuardOffsets,
  };
}
