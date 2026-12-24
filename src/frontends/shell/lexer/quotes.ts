import type { SourceSpan } from "../../../core/diagnostics/diagnostic.ts";
import type { CommandSubst, Word } from "../ast.ts";
import {
  advance,
  atEof,
  type LexCursor,
  makeSpan,
  peek,
  skipHeredocInsideSubst,
} from "./cursor.ts";
import { readDollarSingleQuoted, readSingleQuoted, scanBacktickSubst } from "./simple-quotes.ts";

const WORD_BREAK_CHARS = new Set([" ", "\t", "\r", "\n", ";", "&", "|", "(", ")", "<", ">"]);

function scanCommandSubst(c: LexCursor): {
  readonly raw: string;
  readonly inner: string;
  readonly span: SourceSpan;
} {
  const startLine = c.line;
  const startCol = c.col;
  let raw = advance(c) + advance(c);
  let inner = "";
  const depthRef = { value: 1 };
  let inSingle = false;
  let inDouble = false;

  while (!atEof(c) && depthRef.value > 0) {
    const ch = peek(c);
    if (inSingle) {
      advance(c);
      raw += ch;
      inner += ch;
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === "\\") {
      advance(c);
      raw += ch;
      if (!atEof(c)) {
        const next = advance(c);
        raw += next;
        inner += ch + next;
      }
      continue;
    }
    if (inDouble) {
      if (ch === "$" && peek(c, 1) === "(" && peek(c, 2) !== "(") {
        const nested = scanCommandSubst(c);
        raw += nested.raw;
        inner += nested.raw;
        continue;
      }
      advance(c);
      raw += ch;
      inner += ch;
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === "<" && peek(c, 1) === "<" && peek(c, 2) !== "<") {
      const skipped = skipHeredocInsideSubst(c, depthRef);
      raw += skipped.raw;
      inner += skipped.inner;
      continue;
    }

    advance(c);
    raw += ch;
    if (ch === "'") {
      inSingle = true;
      inner += ch;
    } else if (ch === '"') {
      inDouble = true;
      inner += ch;
    } else if (ch === "(") {
      depthRef.value++;
      inner += ch;
    } else if (ch === ")") {
      depthRef.value--;
      if (depthRef.value > 0) inner += ch;
    } else {
      inner += ch;
    }
  }

  if (depthRef.value > 0) {
    c.issues.push({
      code: "E004",
      message: "unterminated command substitution '$(...'",
      span: makeSpan(c, startLine, startCol, c.line, c.col),
      snippet: raw,
    });
  }
  return { raw, inner, span: makeSpan(c, startLine, startCol, c.line, c.col) };
}

function scanArithSubst(c: LexCursor, substs: CommandSubst[]): { readonly raw: string } {
  const startLine = c.line;
  const startCol = c.col;
  let raw = advance(c) + advance(c) + advance(c);
  let parenDepth = 2;
  let inSingle = false;
  let inDouble = false;

  while (!atEof(c) && parenDepth > 0) {
    const ch = peek(c);
    if (inSingle) {
      advance(c);
      raw += ch;
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === "\\") {
      advance(c);
      raw += ch;
      if (!atEof(c)) {
        raw += advance(c);
      }
      continue;
    }
    if (!inDouble && ch === "'") {
      inSingle = true;
      raw += advance(c);
      continue;
    }
    if (ch === '"') {
      inDouble = !inDouble;
      raw += advance(c);
      continue;
    }
    if (ch === "$" && peek(c, 1) === "(" && peek(c, 2) !== "(") {
      const nested = scanCommandSubst(c);
      raw += nested.raw;
      substs.push({ raw: nested.inner, span: nested.span });
      continue;
    }

    advance(c);
    raw += ch;
    if (ch === "(") {
      parenDepth++;
    } else if (ch === ")") {
      parenDepth--;
    }
  }

  if (parenDepth > 0) {
    c.issues.push({
      code: "E004",
      message: "unterminated arithmetic expansion '$((...'",
      span: makeSpan(c, startLine, startCol, c.line, c.col),
      snippet: raw,
    });
  }
  return { raw };
}

function scanParamSubst(
  c: LexCursor,
  substs: CommandSubst[],
  inOuterDoubleQuotes: boolean,
): { readonly raw: string } {
  const startLine = c.line;
  const startCol = c.col;
  let raw = advance(c) + advance(c);
  let depth = 1;
  let inSingle = false;
  let inDouble = false;

  while (!atEof(c) && depth > 0) {
    const ch = peek(c);
    if (inSingle) {
      raw += advance(c);
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === "\\") {
      raw += advance(c);
      if (!atEof(c)) raw += advance(c);
      continue;
    }
    if (ch === "$" && peek(c, 1) === "{") {
      raw += advance(c) + advance(c);
      depth++;
      continue;
    }
    if (ch === "$" && peek(c, 1) === "(" && peek(c, 2) === "(") {
      const arith = scanArithSubst(c, substs);
      raw += arith.raw;
      continue;
    }
    if (ch === "$" && peek(c, 1) === "(" && peek(c, 2) !== "(") {
      const sub = scanCommandSubst(c);
      raw += sub.raw;
      substs.push({ raw: sub.inner, span: sub.span });
      continue;
    }
    if (ch === "`") {
      const sub = scanBacktickSubst(c);
      raw += sub.raw;
      substs.push({ raw: sub.inner, span: sub.span });
      continue;
    }
    if (!inDouble && !inOuterDoubleQuotes && ch === "$" && peek(c, 1) === "'") {
      const dsq = readDollarSingleQuoted(c);
      raw += dsq.raw;
      continue;
    }
    if (!inDouble && !inOuterDoubleQuotes && ch === "'") {
      inSingle = true;
      raw += advance(c);
      continue;
    }
    if (ch === '"') {
      inDouble = !inDouble;
      raw += advance(c);
      continue;
    }
    if (!inDouble && ch === "}") {
      raw += advance(c);
      depth--;
      continue;
    }
    raw += advance(c);
  }

  if (depth > 0) {
    c.issues.push({
      code: "E004",
      message: "unterminated parameter expansion '${...'",
      span: makeSpan(c, startLine, startCol, c.line, c.col),
      snippet: raw,
    });
  }
  return { raw };
}

function readDoubleQuoted(
  c: LexCursor,
  substs: CommandSubst[],
): { readonly raw: string; readonly value: string; readonly dynamic: boolean } {
  const startLine = c.line;
  const startCol = c.col;
  let raw = advance(c);
  let value = "";
  let dynamic = false;

  while (!atEof(c)) {
    const ch = peek(c);
    if (ch === '"') {
      raw += advance(c);
      return { raw, value, dynamic };
    }
    if (ch === "\\") {
      raw += advance(c);
      if (!atEof(c)) {
        const next = advance(c);
        raw += next;
        if (next === "\n") {
          // line continuation
        } else if (next === '"' || next === "\\" || next === "$" || next === "`") {
          value += next;
        } else {
          value += `\\${next}`;
        }
      }
      continue;
    }
    if (ch === "$") {
      if (peek(c, 1) === "(" && peek(c, 2) === "(") {
        const arith = scanArithSubst(c, substs);
        raw += arith.raw;
        value += arith.raw;
        dynamic = true;
        continue;
      }
      if (peek(c, 1) === "(" && peek(c, 2) !== "(") {
        const sub = scanCommandSubst(c);
        raw += sub.raw;
        value += sub.raw;
        dynamic = true;
        substs.push({ raw: sub.inner, span: sub.span });
        continue;
      }
      if (peek(c, 1) === "{") {
        const param = scanParamSubst(c, substs, true);
        raw += param.raw;
        value += param.raw;
        dynamic = true;
        continue;
      }
      dynamic = true;
      const chVal = advance(c);
      raw += chVal;
      value += chVal;
      continue;
    }
    if (ch === "`") {
      const sub = scanBacktickSubst(c);
      raw += sub.raw;
      value += sub.raw;
      dynamic = true;
      substs.push({ raw: sub.inner, span: sub.span });
      continue;
    }
    const chVal = advance(c);
    raw += chVal;
    value += chVal;
  }

  c.issues.push({
    code: "E004",
    message: "unterminated double-quoted string",
    span: makeSpan(c, startLine, startCol, c.line, c.col),
    snippet: raw,
  });
  return { raw, value, dynamic };
}

export function readWord(c: LexCursor): Word {
  const startLine = c.line;
  const startCol = c.col;
  let raw = "";
  let value = "";
  let dynamic = false;
  let quoted = false;
  const substs: CommandSubst[] = [];
  let seenAssignmentEq = false;
  let unquotedBeforeEq = true;

  while (!atEof(c)) {
    const ch = peek(c);
    if ((ch === "<" || ch === ">") && peek(c, 1) === "(") {
      dynamic = true;
      const sub = scanCommandSubst(c);
      raw += sub.raw;
      value += sub.raw;
      substs.push({ raw: sub.inner, span: sub.span });
      continue;
    }
    if (WORD_BREAK_CHARS.has(ch)) break;

    if (ch === "'") {
      if (!seenAssignmentEq) unquotedBeforeEq = false;
      quoted = true;
      const sq = readSingleQuoted(c);
      raw += sq.raw;
      value += sq.value;
      continue;
    }
    if (ch === '"') {
      if (!seenAssignmentEq) unquotedBeforeEq = false;
      quoted = true;
      const dq = readDoubleQuoted(c, substs);
      raw += dq.raw;
      value += dq.value;
      if (dq.dynamic) dynamic = true;
      continue;
    }
    if (ch === "$" && peek(c, 1) === "'") {
      if (!seenAssignmentEq) unquotedBeforeEq = false;
      quoted = true;
      const dsq = readDollarSingleQuoted(c);
      raw += dsq.raw;
      value += dsq.value;
      if (dsq.lossy) dynamic = true;
      continue;
    }
    if (ch === "$" && peek(c, 1) === '"') {
      if (!seenAssignmentEq) unquotedBeforeEq = false;
      quoted = true;
      raw += advance(c);
      const dq = readDoubleQuoted(c, substs);
      raw += dq.raw;
      value += dq.value;
      if (dq.dynamic) dynamic = true;
      continue;
    }
    if (ch === "$" && peek(c, 1) === "(" && peek(c, 2) === "(") {
      dynamic = true;
      const arith = scanArithSubst(c, substs);
      raw += arith.raw;
      value += arith.raw;
      continue;
    }
    if (ch === "$" && peek(c, 1) === "(" && peek(c, 2) !== "(") {
      dynamic = true;
      const sub = scanCommandSubst(c);
      raw += sub.raw;
      value += sub.raw;
      substs.push({ raw: sub.inner, span: sub.span });
      continue;
    }
    if (ch === "$" && peek(c, 1) === "{") {
      dynamic = true;
      const param = scanParamSubst(c, substs, false);
      raw += param.raw;
      value += param.raw;
      continue;
    }
    if (ch === "`") {
      dynamic = true;
      const sub = scanBacktickSubst(c);
      raw += sub.raw;
      value += sub.raw;
      substs.push({ raw: sub.inner, span: sub.span });
      continue;
    }
    if (ch === "\\") {
      if (!seenAssignmentEq) unquotedBeforeEq = false;
      raw += advance(c);
      if (!atEof(c)) {
        const next = advance(c);
        raw += next;
        if (next !== "\n") value += next;
      }
      continue;
    }
    if (ch === "$") dynamic = true;
    if (ch === "=" && !seenAssignmentEq) seenAssignmentEq = true;

    const chVal = advance(c);
    raw += chVal;
    value += chVal;
  }

  const eqIdx = value.indexOf("=");
  const canBeAssignment =
    unquotedBeforeEq && eqIdx > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(value.slice(0, eqIdx));

  return {
    raw,
    value,
    dynamic,
    quoted,
    canBeAssignment,
    span: makeSpan(c, startLine, startCol, c.line, c.col - 1),
    substs,
  };
}
