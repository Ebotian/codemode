import type { SourceSpan } from "../../../core/diagnostics/diagnostic.ts";
import {
  advance,
  atEof,
  decodeAnsiCBytes,
  type LexCursor,
  makeSpan,
  peek,
  pushUtf8Text,
  SINGLE_ESC_BYTES,
  scanHexRun,
} from "./cursor.ts";

export function readSingleQuoted(c: LexCursor): { readonly raw: string; readonly value: string } {
  const startLine = c.line;
  const startCol = c.col;
  let raw = advance(c);
  let value = "";
  while (!atEof(c)) {
    const ch = advance(c);
    raw += ch;
    if (ch === "'") {
      return { raw, value };
    }
    value += ch;
  }
  c.issues.push({
    code: "E004",
    message: "unterminated single-quoted string",
    span: makeSpan(c, startLine, startCol, c.line, c.col),
    snippet: raw,
  });
  return { raw, value };
}

export function readDollarSingleQuoted(c: LexCursor): {
  readonly raw: string;
  readonly value: string;
  readonly lossy: boolean;
} {
  const startLine = c.line;
  const startCol = c.col;
  let raw = advance(c) + advance(c);
  const bytes: number[] = [];
  while (!atEof(c)) {
    const ch = advance(c);
    raw += ch;
    if (ch === "'") {
      return { raw, ...decodeAnsiCBytes(bytes) };
    }
    if (ch !== "\\") {
      pushUtf8Text(bytes, ch);
      continue;
    }
    if (atEof(c)) break;
    const esc = advance(c);
    raw += esc;
    const simple = SINGLE_ESC_BYTES[esc];
    if (simple !== undefined) {
      bytes.push(simple);
    } else if (esc === "x") {
      const h = scanHexRun(c, 2);
      raw += h.raw;
      if (h.hex.length > 0) bytes.push(Number.parseInt(h.hex, 16) & 0xff);
      else pushUtf8Text(bytes, "\\x");
    } else if (esc === "u" || esc === "U") {
      const h = scanHexRun(c, esc === "u" ? 4 : 8);
      raw += h.raw;
      const cp = h.hex.length > 0 ? Number.parseInt(h.hex, 16) : -1;
      if (cp >= 0 && cp <= 0x10ffff) pushUtf8Text(bytes, String.fromCodePoint(cp));
      else pushUtf8Text(bytes, `\\${esc}${h.hex}`);
    } else if (esc === "c" && !atEof(c)) {
      const ctrl = advance(c);
      raw += ctrl;
      bytes.push(ctrl.charCodeAt(0) & 0x1f);
    } else if (/[0-7]/.test(esc)) {
      let oct = esc;
      for (let k = 0; k < 2 && /[0-7]/.test(peek(c)); k++) {
        const d = advance(c);
        raw += d;
        oct += d;
      }
      bytes.push(Number.parseInt(oct, 8) & 0xff);
    } else {
      pushUtf8Text(bytes, `\\${esc}`);
    }
  }
  c.issues.push({
    code: "E004",
    message: "unterminated $'...' string",
    span: makeSpan(c, startLine, startCol, c.line, c.col),
    snippet: raw,
  });
  return { raw, ...decodeAnsiCBytes(bytes) };
}

export function scanBacktickSubst(c: LexCursor): {
  readonly raw: string;
  readonly inner: string;
  readonly span: SourceSpan;
} {
  const startLine = c.line;
  const startCol = c.col;
  let raw = advance(c);
  let inner = "";
  let closed = false;
  while (!atEof(c)) {
    const ch = advance(c);
    raw += ch;
    if (ch === "\\" && !atEof(c)) {
      const next = advance(c);
      raw += next;
      inner += next === "`" || next === "$" || next === "\\" ? next : ch + next;
      continue;
    }
    if (ch === "`") {
      closed = true;
      break;
    }
    inner += ch;
  }
  if (!closed) {
    c.issues.push({
      code: "E004",
      message: "unterminated backtick command substitution",
      span: makeSpan(c, startLine, startCol, c.line, c.col),
      snippet: raw,
    });
  }
  return { raw, inner, span: makeSpan(c, startLine, startCol, c.line, c.col) };
}
