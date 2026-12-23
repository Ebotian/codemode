import type { SourceSpan } from "../../core/diagnostics/diagnostic.ts";
import type { ParseIssue, RedirectOp, ShellComment, Word } from "./ast.ts";
import {
  advance,
  atEof,
  consumePendingHeredocs,
  createLexCursor,
  type HeredocSlot,
  type LexCursor,
  makeSpan,
  peek,
  skipComment,
} from "./lexer/cursor.ts";
import { readWord } from "./lexer/quotes.ts";

export type ShellOp = "&&" | "||" | ";;" | ";" | "|&" | "|" | "&" | "(" | ")" | "\n";

export type Token =
  | { readonly kind: "word"; readonly word: Word }
  | { readonly kind: "op"; readonly op: ShellOp; readonly span: SourceSpan }
  | {
      readonly kind: "redir";
      readonly op: RedirectOp;
      readonly fd?: number;
      readonly span: SourceSpan;
      readonly heredocSlot?: HeredocSlot;
    };

export interface LexResult {
  readonly tokens: readonly Token[];
  readonly issues: readonly ParseIssue[];
  readonly comments: readonly ShellComment[];
}

interface ExpectDelimiter {
  readonly stripTabs: boolean;
  readonly slot: HeredocSlot;
  readonly startSpan: SourceSpan;
}

function readRedirectOp(c: LexCursor, dirChar: ">" | "<"): RedirectOp {
  advance(c);
  if (dirChar === ">") {
    if (peek(c) === ">") {
      advance(c);
      return ">>";
    }
    if (peek(c) === "|") {
      advance(c);
      return ">|";
    }
    if (peek(c) === "&") {
      advance(c);
      return ">&";
    }
    return ">";
  }
  if (peek(c) === "<") {
    advance(c);
    if (peek(c) === "-") {
      advance(c);
      return "<<-";
    }
    if (peek(c) === "<") {
      advance(c);
      return "<<<";
    }
    return "<<";
  }
  if (peek(c) === "&") {
    advance(c);
    return "<&";
  }
  if (peek(c) === ">") {
    advance(c);
    return "<>";
  }
  return "<";
}

function tryLexFdRedirect(
  c: LexCursor,
): { readonly token: Extract<Token, { kind: "redir" }>; readonly expect?: ExpectDelimiter } | null {
  let digitEnd = c.pos;
  while (
    digitEnd < c.input.length &&
    (c.input[digitEnd] ?? "") >= "0" &&
    (c.input[digitEnd] ?? "") <= "9"
  ) {
    digitEnd++;
  }
  const after = c.input[digitEnd] ?? "";
  if (after !== ">" && after !== "<") return null;

  const sl = c.line;
  const sc = c.col;
  let fdStr = "";
  while (c.pos < digitEnd) fdStr += advance(c);
  const fd = Number.parseInt(fdStr, 10);
  const op = readRedirectOp(c, after);
  const span = makeSpan(c, sl, sc, c.line, c.col - 1);

  if (op === "<<" || op === "<<-") {
    const slot: HeredocSlot = { body: "" };
    return {
      token: { kind: "redir", op, fd, span, heredocSlot: slot },
      expect: { stripTabs: op === "<<-", slot, startSpan: span },
    };
  }
  return { token: { kind: "redir", op, fd, span } };
}

export function lexShell(input: string, sourceName = "bash"): LexResult {
  const c = createLexCursor(input, sourceName);
  const tokens: Token[] = [];
  let expectDelimiterFor: ExpectDelimiter | null = null;

  while (!atEof(c)) {
    const ch = peek(c);
    if (ch === " " || ch === "\t" || ch === "\r") {
      advance(c);
      continue;
    }
    if (ch === "\\" && peek(c, 1) === "\n") {
      advance(c);
      advance(c);
      continue;
    }
    if (ch === "#") {
      skipComment(c);
      continue;
    }
    if (ch === "\n") {
      const sl = c.line;
      const sc = c.col;
      advance(c);
      tokens.push({ kind: "op", op: "\n", span: makeSpan(c, sl, sc, sl, sc) });
      if (c.pendingHeredocs.length > 0) consumePendingHeredocs(c);
      continue;
    }

    if (ch >= "0" && ch <= "9") {
      const fdRedir = tryLexFdRedirect(c);
      if (fdRedir !== null) {
        tokens.push(fdRedir.token);
        if (fdRedir.expect !== undefined) expectDelimiterFor = fdRedir.expect;
        continue;
      }
    }

    if (ch === "&") {
      const sl = c.line;
      const sc = c.col;
      advance(c);
      if (peek(c) === "&") {
        advance(c);
        tokens.push({ kind: "op", op: "&&", span: makeSpan(c, sl, sc, c.line, c.col - 1) });
      } else if (peek(c) === ">") {
        advance(c);
        let op: RedirectOp = "&>";
        if (peek(c) === ">") {
          advance(c);
          op = "&>>";
        }
        tokens.push({ kind: "redir", op, span: makeSpan(c, sl, sc, c.line, c.col - 1) });
      } else {
        tokens.push({ kind: "op", op: "&", span: makeSpan(c, sl, sc, c.line, c.col - 1) });
      }
      continue;
    }

    if (ch === "|") {
      const sl = c.line;
      const sc = c.col;
      advance(c);
      let op: ShellOp = "|";
      if (peek(c) === "|") {
        advance(c);
        op = "||";
      } else if (peek(c) === "&") {
        advance(c);
        op = "|&";
      }
      tokens.push({ kind: "op", op, span: makeSpan(c, sl, sc, c.line, c.col - 1) });
      continue;
    }

    if (ch === ";") {
      const sl = c.line;
      const sc = c.col;
      advance(c);
      let op: ShellOp = ";";
      if (peek(c) === ";") {
        advance(c);
        op = ";;";
      }
      tokens.push({ kind: "op", op, span: makeSpan(c, sl, sc, c.line, c.col - 1) });
      continue;
    }

    if (ch === "(" || ch === ")") {
      const sl = c.line;
      const sc = c.col;
      const op = advance(c) as "(" | ")";
      tokens.push({ kind: "op", op, span: makeSpan(c, sl, sc, sl, sc) });
      continue;
    }

    if (ch === ">" || ch === "<") {
      if (peek(c, 1) === "(") {
        const word = readWord(c);
        if (expectDelimiterFor !== null) {
          c.pendingHeredocs.push({
            delimiter: word.value,
            stripTabs: expectDelimiterFor.stripTabs,
            slot: expectDelimiterFor.slot,
            startSpan: expectDelimiterFor.startSpan,
          });
          expectDelimiterFor = null;
        }
        tokens.push({ kind: "word", word });
        continue;
      }
      const sl = c.line;
      const sc = c.col;
      const op = readRedirectOp(c, ch);
      const span = makeSpan(c, sl, sc, c.line, c.col - 1);
      if (op === "<<" || op === "<<-") {
        const slot: HeredocSlot = { body: "" };
        expectDelimiterFor = { stripTabs: op === "<<-", slot, startSpan: span };
        tokens.push({ kind: "redir", op, span, heredocSlot: slot });
      } else {
        tokens.push({ kind: "redir", op, span });
      }
      continue;
    }

    const word = readWord(c);
    if (expectDelimiterFor !== null) {
      c.pendingHeredocs.push({
        delimiter: word.value,
        stripTabs: expectDelimiterFor.stripTabs,
        slot: expectDelimiterFor.slot,
        startSpan: expectDelimiterFor.startSpan,
      });
      expectDelimiterFor = null;
    }
    tokens.push({ kind: "word", word });
  }

  if (c.pendingHeredocs.length > 0) consumePendingHeredocs(c);
  return { tokens, issues: c.issues, comments: c.comments };
}
