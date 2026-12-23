import type { SourceSpan } from "../../core/diagnostics/diagnostic.ts";
import type {
  Assignment,
  ListItem,
  ListOp,
  ParseIssue,
  ParseResult,
  Redirect,
  ShellNode,
  SimpleCommand,
  Word,
} from "./ast.ts";
import { lexShell, type Token } from "./lexer.ts";
import {
  mergeSpan,
  type ParserContext,
  parseBraceGroup,
  parseCase,
  parseFor,
  parseFunctionKeyword,
  parseIf,
  parseSubshell,
  parseWhileOrUntil,
} from "./parser/compound.ts";

const COMPOUND_END_KEYWORDS = new Set(["done", "fi", "esac", "then", "elif", "else", "do", "}"]);

function isSeparatorOp(t: Token | undefined): t is Extract<Token, { kind: "op" }> {
  if (t === undefined || t.kind !== "op") return false;
  return t.op === "&&" || t.op === "||" || t.op === ";" || t.op === "&" || t.op === "\n";
}

function isTerminator(t: Token | undefined, stopWords: ReadonlySet<string>): boolean {
  if (t === undefined) return true;
  if (t.kind === "op" && (t.op === ")" || t.op === ";;")) return true;
  if (t.kind === "word" && !t.word.quoted && stopWords.has(t.word.value)) return true;
  return false;
}

export function parseShell(input: string, sourceName = "bash"): ParseResult {
  const lexed = lexShell(input, sourceName);
  const issues: ParseIssue[] = [...lexed.issues];
  const tokens = lexed.tokens;
  let pos = 0;

  const peek = (offset = 0): Token | undefined => tokens[pos + offset];
  const atEnd = (): boolean => pos >= tokens.length;
  const next = (): Token | undefined => {
    const t = tokens[pos];
    pos++;
    return t;
  };

  const skipNewlines = (): void => {
    while (true) {
      const t = peek();
      if (t !== undefined && t.kind === "op" && t.op === "\n") {
        pos++;
      } else {
        break;
      }
    }
  };

  const peekWordValue = (): string | null => {
    const t = peek();
    if (t !== undefined && t.kind === "word" && !t.word.quoted) {
      return t.word.value;
    }
    return null;
  };

  const parseRedirect = (): Redirect | null => {
    const t = peek();
    if (t === undefined || t.kind !== "redir") return null;
    next();
    const targetTok = peek();
    if (targetTok === undefined || targetTok.kind !== "word") {
      issues.push({
        code: "E004",
        message: `redirect '${t.op}' missing target`,
        span: t.span,
        snippet: t.op,
      });
      const fallbackWord: Word = {
        raw: "",
        value: "",
        dynamic: false,
        quoted: false,
        canBeAssignment: false,
        span: t.span,
        substs: [],
      };
      return {
        op: t.op,
        ...(t.fd !== undefined ? { fd: t.fd } : {}),
        target: fallbackWord,
        span: t.span,
      };
    }
    next();
    return {
      op: t.op,
      ...(t.fd !== undefined ? { fd: t.fd } : {}),
      target: targetTok.word,
      ...(t.heredocSlot !== undefined
        ? {
            heredocBody: t.heredocSlot.body,
            ...(t.heredocSlot.span !== undefined ? { heredocSpan: t.heredocSlot.span } : {}),
          }
        : {}),
      span: mergeSpan(t.span, targetTok.word.span),
    };
  };

  const parseTrailingRedirects = (): Redirect[] => {
    const out: Redirect[] = [];
    while (true) {
      const r = parseRedirect();
      if (r === null) break;
      out.push(r);
    }
    return out;
  };

  const parseSimpleCommand = (): SimpleCommand | null => {
    const assignments: Assignment[] = [];
    const words: Word[] = [];
    const redirects: Redirect[] = [];
    let firstSpan: SourceSpan | null = null;
    let lastSpan: SourceSpan | null = null;

    while (!atEnd()) {
      const t = peek();
      if (t === undefined || t.kind === "op") break;
      if (t.kind === "redir") {
        const r = parseRedirect();
        if (r === null) break;
        if (firstSpan === null) firstSpan = r.span;
        lastSpan = r.span;
        redirects.push(r);
        continue;
      }
      if (words.length === 0 && t.word.canBeAssignment) {
        next();
        const eqIdx = t.word.value.indexOf("=");
        assignments.push({
          name: t.word.value.slice(0, eqIdx),
          value: t.word.value.slice(eqIdx + 1),
          dynamic: t.word.dynamic,
          span: t.word.span,
        });
        if (firstSpan === null) firstSpan = t.word.span;
        lastSpan = t.word.span;
        continue;
      }
      next();
      words.push(t.word);
      if (firstSpan === null) firstSpan = t.word.span;
      lastSpan = t.word.span;
    }

    if (firstSpan === null || lastSpan === null) return null;
    return {
      kind: "simple",
      assignments,
      words,
      redirects,
      span: mergeSpan(firstSpan, lastSpan),
    };
  };

  const ctx: ParserContext = {
    tokens,
    issues,
    peek,
    next,
    atEnd,
    skipNewlines,
    peekWordValue,
    parseTrailingRedirects,
    parseList: (stopWords) => parseList(stopWords),
    parseCommand: (stopWords) => parseCommand(stopWords),
  };

  const parseCommand = (stopWords: ReadonlySet<string>): ShellNode | null => {
    const first = peek();
    if (first === undefined || isTerminator(first, stopWords)) return null;
    if (first.kind === "op") {
      return first.op === "(" ? parseSubshell(ctx) : null;
    }
    if (first.kind === "word" && !first.word.quoted) {
      const v = first.word.value;
      if (v === "{") return parseBraceGroup(ctx);
      if (v === "for") return parseFor(ctx);
      if (v === "while") return parseWhileOrUntil(ctx, "while");
      if (v === "until") return parseWhileOrUntil(ctx, "until");
      if (v === "if") return parseIf(ctx);
      if (v === "case") return parseCase(ctx);
      if (COMPOUND_END_KEYWORDS.has(v)) return null;
      if (v === "function") return parseFunctionKeyword(ctx, stopWords);

      const p1 = peek(1);
      const p2 = peek(2);
      if (p1?.kind === "op" && p1.op === "(" && p2?.kind === "op" && p2.op === ")") {
        const nameTok = next() as Extract<Token, { kind: "word" }>;
        next();
        next();
        skipNewlines();
        const bodyNode = parseCommand(stopWords);
        return {
          kind: "compound",
          construct: "function",
          headerWords: [nameTok.word],
          body: bodyNode !== null ? [bodyNode] : [],
          redirects: [],
          span: mergeSpan(nameTok.word.span, bodyNode?.span ?? nameTok.word.span),
        };
      }
    }
    return parseSimpleCommand();
  };

  const parsePipeline = (stopWords: ReadonlySet<string>): ShellNode | null => {
    let negated = false;
    let firstSpan: SourceSpan | null = null;
    if (peekWordValue() === "!") {
      const bang = next();
      if (bang?.kind === "word") firstSpan = bang.word.span;
      negated = true;
    }

    const commands: ShellNode[] = [];
    const pipeOps: ("|" | "|&")[] = [];
    const firstCmd = parseCommand(stopWords);
    if (firstCmd === null) return null;
    commands.push(firstCmd);
    if (firstSpan === null) firstSpan = firstCmd.span;
    let lastSpan = firstCmd.span;

    while (true) {
      const t = peek();
      if (t !== undefined && t.kind === "op" && (t.op === "|" || t.op === "|&")) {
        next();
        pipeOps.push(t.op);
        skipNewlines();
        const nextCmd = parseCommand(stopWords);
        if (nextCmd === null) {
          issues.push({
            code: "E004",
            message: `unexpected end of pipeline after '${t.op}'`,
            span: t.span,
            snippet: t.op,
          });
          break;
        }
        commands.push(nextCmd);
        lastSpan = nextCmd.span;
      } else {
        break;
      }
    }

    if (commands.length === 1 && !negated && commands[0] !== undefined) {
      return commands[0];
    }
    return {
      kind: "pipeline",
      negated,
      commands,
      pipeOps,
      span: mergeSpan(firstSpan, lastSpan),
    };
  };

  const parseList = (stopWords: ReadonlySet<string>): ShellNode | null => {
    skipNewlines();
    const items: ListItem[] = [];
    let firstSpan: SourceSpan | null = null;
    let lastSpan: SourceSpan | null = null;

    while (!atEnd()) {
      const cur = peek();
      if (isTerminator(cur, stopWords)) break;
      const pipe = parsePipeline(stopWords);
      if (pipe === null) {
        const stray = peek();
        if (stray !== undefined && !isTerminator(stray, stopWords)) next();
        else break;
        continue;
      }
      if (firstSpan === null) firstSpan = pipe.span;
      lastSpan = pipe.span;

      const sep = peek();
      if (isSeparatorOp(sep)) {
        next();
        const op = sep.op as ListOp;
        lastSpan = sep.span;
        items.push({ node: pipe, op });
        skipNewlines();
      } else {
        items.push({ node: pipe });
        break;
      }
    }

    if (items.length === 0 || firstSpan === null || lastSpan === null) return null;
    if (items.length === 1 && items[0] !== undefined && items[0].op === undefined) {
      return items[0].node;
    }
    return { kind: "list", items, span: mergeSpan(firstSpan, lastSpan) };
  };

  const root = parseList(new Set());
  return { root, issues, comments: lexed.comments };
}
