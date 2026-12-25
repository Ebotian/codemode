import path from "node:path";
import type { SourceSpan } from "../../core/diagnostics/diagnostic.ts";
import type {
  Compound,
  ParseIssue,
  Pipeline,
  Redirect,
  ShellComment,
  ShellNode,
  SimpleCommand,
  Word,
} from "./ast.ts";
import { parseShell } from "./parser.ts";
import {
  baseCmd,
  detectPipefailToggle,
  extractFlagValueAfterC,
  extractInlineCodeFlag,
  findStdinHeredoc,
  getPipelineLeafCommandName,
  unwrapPrefixWrappers,
} from "./unwrap/wrappers.ts";

export interface InspectedCommand {
  readonly commandName: string;
  readonly args: readonly Word[];
  readonly allWords: readonly Word[];
  readonly redirects: readonly Redirect[];
  readonly cwd: string;
  readonly cwdUncertain: boolean;
  readonly pipefailEnabled: boolean;
  readonly inPipelineWithTrailingPager: boolean;
  readonly followedByAnd: boolean;
  readonly inLoop?: boolean;
  readonly span: SourceSpan;
}

export interface InlineScript {
  readonly lang: "ts" | "python";
  readonly code: string;
  readonly span: SourceSpan;
  readonly cwd: string;
  readonly inLoop?: boolean;
}

export interface UnwrapResult {
  readonly commands: readonly InspectedCommand[];
  readonly inlineScripts: readonly InlineScript[];
  readonly issues: readonly ParseIssue[];
  readonly comments: readonly ShellComment[];
}

const PAGER_COMMANDS = new Set(["head", "tail", "tee"]);
const SHELL_INTERPRETERS = new Set(["sh", "bash", "zsh", "dash", "ash", "ksh"]);
const JS_INTERPRETERS = new Set(["bun", "node"]);
const PY_INTERPRETERS = new Set(["python", "python3"]);

interface WalkState {
  cwd: string;
  cwdUncertain: boolean;
  pipefailEnabled: boolean;
  prevCwd: string | null;
  loopDepth: number;
}

export function unwrapShellScript(
  input: string,
  initialCwd: string,
  sourceName = "bash",
  depth = 0,
  initialInLoop = false,
): UnwrapResult {
  const parsed = parseShell(input, sourceName);
  const commands: InspectedCommand[] = [];
  const inlineScripts: InlineScript[] = [];
  const issues: ParseIssue[] = [...parsed.issues];
  const comments: ShellComment[] = [...parsed.comments];

  const state: WalkState = {
    cwd: path.resolve(initialCwd),
    cwdUncertain: false,
    pipefailEnabled: false,
    prevCwd: null,
    loopDepth: initialInLoop ? 1 : 0,
  };

  const mergeNested = (nestedCmd: string): void => {
    const nested = unwrapShellScript(
      nestedCmd,
      state.cwd,
      sourceName,
      depth + 1,
      state.loopDepth > 0,
    );
    commands.push(...nested.commands);
    inlineScripts.push(...nested.inlineScripts);
    issues.push(...nested.issues);
    comments.push(...nested.comments);
  };

  const inspectWordSubsts = (words: readonly Word[], redirects: readonly Redirect[]): void => {
    if (depth >= 8) return;
    for (const w of words) {
      for (const sub of w.substs) mergeNested(sub.raw);
    }
    for (const r of redirects) {
      for (const sub of r.target.substs) mergeNested(sub.raw);
    }
  };

  const updateCdState = (args: readonly Word[]): void => {
    const target = args[0];
    if (
      target === undefined ||
      target.dynamic ||
      target.value === "~" ||
      target.value.startsWith("~/")
    ) {
      state.cwdUncertain = true;
    } else if (target.value === "-") {
      if (state.prevCwd !== null) {
        const tmp = state.cwd;
        state.cwd = state.prevCwd;
        state.prevCwd = tmp;
      } else {
        state.cwdUncertain = true;
      }
    } else {
      state.prevCwd = state.cwd;
      state.cwd = path.resolve(state.cwd, target.value);
      state.cwdUncertain = false;
    }
  };

  const extractNestedAndInline = (
    commandName: string,
    args: readonly Word[],
    node: SimpleCommand,
  ): void => {
    if (depth < 8) {
      if (SHELL_INTERPRETERS.has(commandName)) {
        const inlineShell = extractFlagValueAfterC(args);
        if (inlineShell !== null && !inlineShell.dynamic && inlineShell.value.length > 0) {
          mergeNested(inlineShell.value);
        } else {
          const hd = findStdinHeredoc(node.redirects);
          if (
            hd !== null &&
            hd.body.length > 0 &&
            args.some((a) => a.value === "-s" || a.value === "-")
          ) {
            mergeNested(hd.body);
          }
        }
      } else if (commandName === "script") {
        const cArg = extractInlineCodeFlag(args, ["-c", "--command"]);
        if (cArg !== null && !cArg.dynamic && cArg.value.length > 0) mergeNested(cArg.value);
      }
    }

    if (JS_INTERPRETERS.has(commandName)) {
      const codeArg = extractInlineCodeFlag(args, ["-e", "--eval"]);
      if (codeArg !== null && codeArg.value.length > 0) {
        inlineScripts.push({
          lang: "ts",
          code: codeArg.value,
          span: codeArg.span,
          cwd: state.cwd,
          ...(state.loopDepth > 0 ? { inLoop: true } : {}),
        });
      } else {
        const hd = findStdinHeredoc(node.redirects);
        if (hd !== null && hd.body.length > 0) {
          inlineScripts.push({
            lang: "ts",
            code: hd.body,
            span: hd.span ?? node.span,
            cwd: state.cwd,
            ...(state.loopDepth > 0 ? { inLoop: true } : {}),
          });
        }
      }
    } else if (PY_INTERPRETERS.has(commandName)) {
      const codeArg = extractInlineCodeFlag(args, ["-c"]);
      if (codeArg !== null && codeArg.value.length > 0) {
        inlineScripts.push({
          lang: "python",
          code: codeArg.value,
          span: codeArg.span,
          cwd: state.cwd,
          ...(state.loopDepth > 0 ? { inLoop: true } : {}),
        });
      } else {
        const hd = findStdinHeredoc(node.redirects);
        if (hd !== null && hd.body.length > 0) {
          inlineScripts.push({
            lang: "python",
            code: hd.body,
            span: hd.span ?? node.span,
            cwd: state.cwd,
            ...(state.loopDepth > 0 ? { inLoop: true } : {}),
          });
        }
      }
    }
  };

  const visitSimple = (
    node: SimpleCommand,
    inPipelineWithTrailingPager: boolean,
    followedByAnd: boolean,
  ): void => {
    inspectWordSubsts(node.words, node.redirects);
    const words = unwrapPrefixWrappers(node.words);
    const head = words[0];
    if (head === undefined) {
      if (node.redirects.length > 0) {
        commands.push({
          commandName: "",
          args: [],
          allWords: [],
          redirects: node.redirects,
          cwd: state.cwd,
          cwdUncertain: state.cwdUncertain,
          pipefailEnabled: state.pipefailEnabled,
          inPipelineWithTrailingPager,
          followedByAnd,
          ...(state.loopDepth > 0 ? { inLoop: true } : {}),
          span: node.span,
        });
      }
      return;
    }

    const commandName = baseCmd(head);
    const args = words.slice(1);
    commands.push({
      commandName,
      args,
      allWords: words,
      redirects: node.redirects,
      cwd: state.cwd,
      cwdUncertain: state.cwdUncertain,
      pipefailEnabled: state.pipefailEnabled,
      inPipelineWithTrailingPager,
      followedByAnd,
      ...(state.loopDepth > 0 ? { inLoop: true } : {}),
      span: node.span,
    });

    if (commandName === "cd") updateCdState(args);
    else if (commandName === "set")
      state.pipefailEnabled = detectPipefailToggle(args, state.pipefailEnabled);
    extractNestedAndInline(commandName, args, node);
  };

  const visitPipeline = (pipe: Pipeline, followedByAnd: boolean): void => {
    const names = pipe.commands.map(getPipelineLeafCommandName);
    for (let i = 0; i < pipe.commands.length; i++) {
      const cmdNode = pipe.commands[i];
      if (cmdNode === undefined) continue;
      let trailingPager = false;
      for (let j = i + 1; j < names.length; j++) {
        const downstream = names[j];
        if (downstream !== undefined && downstream !== null && PAGER_COMMANDS.has(downstream)) {
          trailingPager = true;
          break;
        }
      }
      visitNode(cmdNode, trailingPager, followedByAnd);
    }
  };

  const visitCompound = (comp: Compound, followedByAnd: boolean): void => {
    inspectWordSubsts(comp.headerWords, comp.redirects);
    if (comp.redirects.length > 0) {
      commands.push({
        commandName: "",
        args: [],
        allWords: [],
        redirects: comp.redirects,
        cwd: state.cwd,
        cwdUncertain: state.cwdUncertain,
        pipefailEnabled: state.pipefailEnabled,
        inPipelineWithTrailingPager: false,
        followedByAnd,
        ...(state.loopDepth > 0 ? { inLoop: true } : {}),
        span: comp.span,
      });
    }
    const isLoop =
      comp.construct === "for" || comp.construct === "while" || comp.construct === "until";
    if (isLoop) state.loopDepth++;
    try {
      for (const child of comp.body) visitNode(child, false, false);
    } finally {
      if (isLoop) state.loopDepth--;
    }
  };

  const visitNode = (
    node: ShellNode,
    inPipelineWithTrailingPager: boolean,
    followedByAnd: boolean,
  ): void => {
    switch (node.kind) {
      case "simple":
        visitSimple(node, inPipelineWithTrailingPager, followedByAnd);
        break;
      case "pipeline":
        visitPipeline(node, followedByAnd);
        break;
      case "list":
        for (const item of node.items) visitNode(item.node, false, item.op === "&&");
        break;
      case "compound":
        visitCompound(node, followedByAnd);
        break;
    }
  };

  if (parsed.root !== null) visitNode(parsed.root, false, false);
  return { commands, inlineScripts, issues, comments };
}
