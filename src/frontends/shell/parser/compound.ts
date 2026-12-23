import type { SourceSpan } from "../../../core/diagnostics/diagnostic.ts";
import type { Compound, ParseIssue, Redirect, ShellNode, Word } from "../ast.ts";
import type { Token } from "../lexer.ts";

export interface ParserContext {
  readonly tokens: readonly Token[];
  readonly issues: ParseIssue[];
  peek: (offset?: number) => Token | undefined;
  next: () => Token | undefined;
  atEnd: () => boolean;
  skipNewlines: () => void;
  peekWordValue: () => string | null;
  parseList: (stopWords: ReadonlySet<string>) => ShellNode | null;
  parseCommand: (stopWords: ReadonlySet<string>) => ShellNode | null;
  parseTrailingRedirects: () => Redirect[];
}

export function mergeSpan(a: SourceSpan, b: SourceSpan): SourceSpan {
  return {
    source: a.source,
    startLine: a.startLine,
    startCol: a.startCol,
    endLine: b.endLine,
    endCol: b.endCol,
  };
}

function consumeWord(ctx: ParserContext, expected: string, openerSpan: SourceSpan): boolean {
  ctx.skipNewlines();
  if (ctx.peekWordValue() === expected) {
    ctx.next();
    return true;
  }
  const cur = ctx.peek();
  ctx.issues.push({
    code: "E004",
    message: `expected '${expected}'`,
    span: cur?.kind === "word" ? cur.word.span : openerSpan,
    snippet: expected,
  });
  return false;
}

function lastTokenWordSpan(ctx: ParserContext, fallback: SourceSpan): SourceSpan {
  for (let i = ctx.tokens.length - 1; i >= 0; i--) {
    const t = ctx.tokens[i];
    if (t?.kind === "word") return t.word.span;
  }
  return fallback;
}

export function parseSubshell(ctx: ParserContext): Compound {
  const open = ctx.next() as Extract<Token, { kind: "op" }>;
  const bodyNode = ctx.parseList(new Set());
  ctx.skipNewlines();
  const close = ctx.peek();
  let endSpan = open.span;
  if (close !== undefined && close.kind === "op" && close.op === ")") {
    ctx.next();
    endSpan = close.span;
  } else {
    ctx.issues.push({
      code: "E004",
      message: "unclosed subshell '(' missing ')'",
      span: open.span,
      snippet: "(",
    });
  }
  const redirects = ctx.parseTrailingRedirects();
  const lastRedir = redirects[redirects.length - 1];
  if (lastRedir !== undefined) endSpan = lastRedir.span;
  return {
    kind: "compound",
    construct: "subshell",
    headerWords: [],
    body: bodyNode !== null ? [bodyNode] : [],
    redirects,
    span: mergeSpan(open.span, endSpan),
  };
}

export function parseBraceGroup(ctx: ParserContext): Compound {
  const open = ctx.next() as Extract<Token, { kind: "word" }>;
  const bodyNode = ctx.parseList(new Set(["}"]));
  ctx.skipNewlines();
  let endSpan = open.word.span;
  if (ctx.peekWordValue() === "}") {
    const close = ctx.next() as Extract<Token, { kind: "word" }>;
    endSpan = close.word.span;
  } else {
    ctx.issues.push({
      code: "E004",
      message: "unclosed group '{' missing '}'",
      span: open.word.span,
      snippet: "{",
    });
  }
  const redirects = ctx.parseTrailingRedirects();
  const lastRedir = redirects[redirects.length - 1];
  if (lastRedir !== undefined) endSpan = lastRedir.span;
  return {
    kind: "compound",
    construct: "group",
    headerWords: [],
    body: bodyNode !== null ? [bodyNode] : [],
    redirects,
    span: mergeSpan(open.word.span, endSpan),
  };
}

export function parseFor(ctx: ParserContext): Compound {
  const kw = ctx.next() as Extract<Token, { kind: "word" }>;
  const headerWords: Word[] = [];
  while (!ctx.atEnd()) {
    const t = ctx.peek();
    if (t === undefined) break;
    if (t.kind === "op" && (t.op === ";" || t.op === "\n")) {
      ctx.next();
      break;
    }
    if (t.kind === "word" && !t.word.quoted && t.word.value === "do") break;
    if (t.kind === "word") {
      ctx.next();
      headerWords.push(t.word);
    } else {
      break;
    }
  }
  ctx.skipNewlines();
  let endSpan = kw.word.span;
  const body: ShellNode[] = [];
  if (consumeWord(ctx, "do", kw.word.span)) {
    const bodyNode = ctx.parseList(new Set(["done"]));
    if (bodyNode !== null) body.push(bodyNode);
    if (consumeWord(ctx, "done", kw.word.span)) {
      endSpan = lastTokenWordSpan(ctx, kw.word.span);
    }
  }
  const redirects = ctx.parseTrailingRedirects();
  const lastRedir = redirects[redirects.length - 1];
  if (lastRedir !== undefined) endSpan = lastRedir.span;
  return {
    kind: "compound",
    construct: "for",
    headerWords,
    body,
    redirects,
    span: mergeSpan(kw.word.span, endSpan),
  };
}

export function parseWhileOrUntil(ctx: ParserContext, construct: "while" | "until"): Compound {
  const kw = ctx.next() as Extract<Token, { kind: "word" }>;
  const condNode = ctx.parseList(new Set(["do"]));
  const body: ShellNode[] = [];
  if (condNode !== null) body.push(condNode);
  let endSpan = kw.word.span;
  if (consumeWord(ctx, "do", kw.word.span)) {
    const bodyNode = ctx.parseList(new Set(["done"]));
    if (bodyNode !== null) body.push(bodyNode);
    if (consumeWord(ctx, "done", kw.word.span)) {
      endSpan = lastTokenWordSpan(ctx, kw.word.span);
    }
  }
  const redirects = ctx.parseTrailingRedirects();
  const lastRedir = redirects[redirects.length - 1];
  if (lastRedir !== undefined) endSpan = lastRedir.span;
  return {
    kind: "compound",
    construct,
    headerWords: [],
    body,
    redirects,
    span: mergeSpan(kw.word.span, endSpan),
  };
}

export function parseIf(ctx: ParserContext): Compound {
  const kw = ctx.next() as Extract<Token, { kind: "word" }>;
  const body: ShellNode[] = [];
  let endSpan = kw.word.span;

  const firstCond = ctx.parseList(new Set(["then"]));
  if (firstCond !== null) body.push(firstCond);
  if (consumeWord(ctx, "then", kw.word.span)) {
    while (!ctx.atEnd()) {
      const arm = ctx.parseList(new Set(["elif", "else", "fi"]));
      if (arm !== null) body.push(arm);
      const nxt = ctx.peekWordValue();
      if (nxt === "elif") {
        ctx.next();
        const elifCond = ctx.parseList(new Set(["then"]));
        if (elifCond !== null) body.push(elifCond);
        if (!consumeWord(ctx, "then", kw.word.span)) break;
      } else if (nxt === "else") {
        ctx.next();
        const elseArm = ctx.parseList(new Set(["fi"]));
        if (elseArm !== null) body.push(elseArm);
        break;
      } else {
        break;
      }
    }
    if (consumeWord(ctx, "fi", kw.word.span)) {
      endSpan = lastTokenWordSpan(ctx, kw.word.span);
    }
  }
  const redirects = ctx.parseTrailingRedirects();
  const lastRedir = redirects[redirects.length - 1];
  if (lastRedir !== undefined) endSpan = lastRedir.span;
  return {
    kind: "compound",
    construct: "if",
    headerWords: [],
    body,
    redirects,
    span: mergeSpan(kw.word.span, endSpan),
  };
}

export function parseCase(ctx: ParserContext): Compound {
  const kw = ctx.next() as Extract<Token, { kind: "word" }>;
  const headerWords: Word[] = [];
  const targetTok = ctx.peek();
  if (targetTok?.kind === "word") {
    ctx.next();
    headerWords.push(targetTok.word);
  }
  ctx.skipNewlines();
  consumeWord(ctx, "in", kw.word.span);
  const body: ShellNode[] = [];
  let endSpan = kw.word.span;

  while (!ctx.atEnd()) {
    ctx.skipNewlines();
    if (ctx.peekWordValue() === "esac") {
      const endTok = ctx.next() as Extract<Token, { kind: "word" }>;
      endSpan = endTok.word.span;
      break;
    }
    while (!ctx.atEnd()) {
      const t = ctx.peek();
      if (t === undefined) break;
      if (t.kind === "op" && t.op === ")") {
        ctx.next();
        break;
      }
      if (t.kind === "word" && !t.word.quoted && t.word.value === "esac") break;
      ctx.next();
    }
    if (ctx.peekWordValue() === "esac") {
      const endTok = ctx.next() as Extract<Token, { kind: "word" }>;
      endSpan = endTok.word.span;
      break;
    }
    const armBody = ctx.parseList(new Set(["esac"]));
    if (armBody !== null) body.push(armBody);
    const after = ctx.peek();
    if (after?.kind === "op" && after.op === ";;") {
      ctx.next();
    } else if (ctx.peekWordValue() !== "esac" && !ctx.atEnd() && ctx.peek() === after) {
      ctx.next();
    }
  }

  const redirects = ctx.parseTrailingRedirects();
  const lastRedir = redirects[redirects.length - 1];
  if (lastRedir !== undefined) endSpan = lastRedir.span;
  return {
    kind: "compound",
    construct: "case",
    headerWords,
    body,
    redirects,
    span: mergeSpan(kw.word.span, endSpan),
  };
}

export function parseFunctionKeyword(ctx: ParserContext, stopWords: ReadonlySet<string>): Compound {
  const fnKw = ctx.next() as Extract<Token, { kind: "word" }>;
  const nameTok = ctx.peek();
  const headerWords: Word[] = [];
  if (nameTok?.kind === "word") {
    ctx.next();
    headerWords.push(nameTok.word);
  }
  const p0 = ctx.peek();
  if (p0?.kind === "op" && p0.op === "(") {
    ctx.next();
    const p1 = ctx.peek();
    if (p1?.kind === "op" && p1.op === ")") ctx.next();
  }
  ctx.skipNewlines();
  const bodyNode = ctx.parseCommand(stopWords);
  return {
    kind: "compound",
    construct: "function",
    headerWords,
    body: bodyNode !== null ? [bodyNode] : [],
    redirects: [],
    span: mergeSpan(fnKw.word.span, bodyNode?.span ?? fnKw.word.span),
  };
}
