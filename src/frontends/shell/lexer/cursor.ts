import type { SourceSpan } from "../../../core/diagnostics/diagnostic.ts";
import type { ParseIssue, ShellComment } from "../ast.ts";

export interface HeredocSlot {
  body: string;
  span?: SourceSpan;
}

export interface PendingHeredoc {
  readonly delimiter: string;
  readonly stripTabs: boolean;
  readonly slot: HeredocSlot;
  readonly startSpan: SourceSpan;
}

export interface LexCursor {
  readonly input: string;
  readonly sourceName: string;
  readonly issues: ParseIssue[];
  readonly comments: ShellComment[];
  readonly pendingHeredocs: PendingHeredoc[];
  pos: number;
  line: number;
  col: number;
}

export function createLexCursor(input: string, sourceName: string): LexCursor {
  return {
    input,
    sourceName,
    issues: [],
    comments: [],
    pendingHeredocs: [],
    pos: 0,
    line: 1,
    col: 1,
  };
}

export function peek(c: LexCursor, offset = 0): string {
  return c.input[c.pos + offset] ?? "";
}

export function atEof(c: LexCursor): boolean {
  return c.pos >= c.input.length;
}

export function advance(c: LexCursor): string {
  const ch = c.input[c.pos] ?? "";
  c.pos++;
  if (ch === "\n") {
    c.line++;
    c.col = 1;
  } else {
    c.col++;
  }
  return ch;
}

export function makeSpan(c: LexCursor, sl: number, sc: number, el: number, ec: number): SourceSpan {
  return {
    source: c.sourceName,
    startLine: sl,
    startCol: sc,
    endLine: el,
    endCol: el === sl ? Math.max(sc, ec) : ec,
  };
}

function isCommentStandalone(input: string, hashPos: number): boolean {
  let idx = hashPos - 1;
  while (idx >= 0) {
    const ch = input[idx];
    if (ch === "\n") return true;
    if (ch !== " " && ch !== "\t" && ch !== "\r") return false;
    idx--;
  }
  return true;
}

export function skipComment(c: LexCursor): void {
  const sl = c.line;
  const sc = c.col;
  const standalone = isCommentStandalone(c.input, c.pos);
  advance(c);
  let text = "";
  while (!atEof(c) && peek(c) !== "\n") {
    const ch = advance(c);
    if (ch !== "\r") {
      text += ch;
    }
  }
  c.comments.push({
    text,
    standalone,
    span: makeSpan(c, sl, sc, c.line, Math.max(sc, c.col - 1)),
  });
}

export function consumePendingHeredocs(c: LexCursor): void {
  while (c.pendingHeredocs.length > 0 && !atEof(c)) {
    const hd = c.pendingHeredocs.shift();
    if (hd === undefined) break;
    const bodyStartLine = c.line;
    const bodyStartCol = c.col;
    const bodyLines: string[] = [];
    let closed = false;

    while (!atEof(c)) {
      let currentLine = "";
      while (!atEof(c) && peek(c) !== "\n") {
        const ch = advance(c);
        if (ch !== "\r") {
          currentLine += ch;
        }
      }
      if (!atEof(c) && peek(c) === "\n") {
        advance(c);
      }
      const checkLine = hd.stripTabs ? currentLine.replace(/^\t+/, "") : currentLine;
      if (checkLine === hd.delimiter) {
        closed = true;
        break;
      }
      bodyLines.push(checkLine);
    }

    if (!closed) {
      c.issues.push({
        code: "E004",
        message: `unterminated heredoc expecting delimiter '${hd.delimiter}'`,
        span: hd.startSpan,
        snippet: `<<${hd.delimiter}`,
      });
    }
    hd.slot.body = bodyLines.join("\n");
    hd.slot.span = makeSpan(c, bodyStartLine, bodyStartCol, c.line, c.col);
  }

  if (c.pendingHeredocs.length > 0 && atEof(c)) {
    for (const hd of c.pendingHeredocs) {
      c.issues.push({
        code: "E004",
        message: `unterminated heredoc expecting delimiter '${hd.delimiter}'`,
        span: hd.startSpan,
        snippet: `<<${hd.delimiter}`,
      });
    }
    c.pendingHeredocs.length = 0;
  }
}

export function skipHeredocInsideSubst(
  c: LexCursor,
  parenDepthRef: { value: number },
): { readonly raw: string; readonly inner: string } {
  let raw = advance(c) + advance(c);
  let inner = "<<";
  if (peek(c) === "-") {
    const dash = advance(c);
    raw += dash;
    inner += dash;
  }
  while (!atEof(c) && (peek(c) === " " || peek(c) === "\t")) {
    const sp = advance(c);
    raw += sp;
    inner += sp;
  }
  let delim = "";
  let delimRaw = "";
  if (peek(c) === "'" || peek(c) === '"') {
    const q = advance(c);
    delimRaw += q;
    while (!atEof(c) && peek(c) !== q && peek(c) !== "\n") {
      const dch = advance(c);
      delimRaw += dch;
      delim += dch;
    }
    if (peek(c) === q) delimRaw += advance(c);
  } else {
    while (!atEof(c) && ![" ", "\t", "\n", ")", ";", "|", "&"].includes(peek(c))) {
      const dch = advance(c);
      delimRaw += dch;
      delim += dch;
    }
  }
  raw += delimRaw;
  inner += delimRaw;
  while (!atEof(c) && parenDepthRef.value > 0) {
    const hc = peek(c);
    if (hc === "\n") {
      raw += advance(c);
      inner += "\n";
      break;
    }
    if (hc === ")") {
      parenDepthRef.value--;
      raw += advance(c);
      if (parenDepthRef.value > 0) inner += ")";
      break;
    }
    const adv = advance(c);
    raw += adv;
    inner += adv;
  }
  if (delim.length > 0 && parenDepthRef.value > 0) {
    while (!atEof(c)) {
      let lineStr = "";
      while (!atEof(c) && peek(c) !== "\n") {
        const lc = advance(c);
        raw += lc;
        inner += lc;
        lineStr += lc;
      }
      if (peek(c) === "\n") {
        raw += advance(c);
        inner += "\n";
      }
      if (lineStr.trim() === delim) break;
    }
  }
  return { raw, inner };
}
