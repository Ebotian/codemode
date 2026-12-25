import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  realpathSync,
} from "node:fs";
import path from "node:path";
import type { Pipeline, ShellNode, SimpleCommand } from "../../frontends/shell/ast.ts";
import { parseShell } from "../../frontends/shell/parser.ts";
import { baseCmd, unwrapPrefixWrappers } from "../../frontends/shell/unwrap/wrappers.ts";
import { isFalliblePipeProducer } from "../../rules/shell/hygiene.ts";
import {
  checkGlobalPreconditions,
  DISALLOWED_E106_HEADS,
  DISALLOWED_E106_SHELL_SUBPROCESSES,
  DISALLOWED_E106_WRAPPERS,
  isVirtualPath,
  PASS_THROUGH_E106_WRAPPERS,
  quoteLiteralShellArg,
  scanClosedSingleLineSimpleCommand,
} from "./admission-lex.ts";
import {
  checkStaticAdmissibleRg,
  runSynthesizeAdmissibleRg,
  type W203AdmissionResult,
  type W203AdmitOptions,
} from "./admission-rg.ts";

export type { W203AdmissionResult, W203AdmitOptions };

export interface E106AdmissionResult {
  readonly admissible: boolean;
  readonly replacement?: string;
  readonly reason?: string;
}

const SED_DELIMS = new Set(["/", "|", ":", "#", "@", "%", ",", "!"]);
const SED_FROM_FORBIDDEN = /[\\.*^$[]/;
const SED_TO_FORBIDDEN = /[&$\\]/;

function parseSedSubstitution(expr: string): { readonly from: string; readonly to: string } | null {
  if (!expr.startsWith("s") || expr.length < 5) return null;
  const delim = expr[1] ?? "";
  if (!SED_DELIMS.has(delim)) return null;
  const d2 = expr.indexOf(delim, 2);
  if (d2 <= 2) return null;
  const d3 = expr.indexOf(delim, d2 + 1);
  if (d3 < d2 + 1) return null;
  if (expr.slice(d3 + 1) !== "g") return null;
  const from = expr.slice(2, d2);
  const to = expr.slice(d2 + 1, d3);
  if (from.length === 0 || SED_FROM_FORBIDDEN.test(from) || SED_TO_FORBIDDEN.test(to)) {
    return null;
  }
  return { from, to };
}

function joinRawOsPath(cwd: string, rel: string): string {
  if (path.isAbsolute(rel)) return rel;
  const trimmed = cwd.replace(/\/+$/, "");
  return `${trimmed.length > 0 ? trimmed : "/"}/${rel}`;
}

function checkLiveWritableRegularFile(cwd: string, rel: string): string | null {
  const segs = rel.split("/");
  if (segs.includes("..")) {
    return "target path contains parent traversal '..'";
  }
  const osPath = joinRawOsPath(cwd, rel);
  // Ensure no intermediate component inside rel is a symlink
  let cur = path.isAbsolute(rel) ? "/" : cwd;
  for (const seg of segs) {
    if (seg.length === 0 || seg === ".") continue;
    cur = path.join(cur, seg);
    try {
      if (lstatSync(cur).isSymbolicLink()) return "target or parent component is symlink";
    } catch (err) {
      void err;
      return "target file or parent missing";
    }
  }
  let fd: number;
  try {
    fd = openSync(osPath, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (err) {
    void err;
    return "target file open failed or is symlink";
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return "target is non-regular file";
    if (st.nlink !== 1) return "target has hardlinks (nlink != 1)";
    const realCwd = realpathSync.native(cwd);
    const real = realpathSync.native(osPath);
    if (real !== path.resolve(realCwd, rel)) {
      return "target realpath differs from lexical path";
    }
    accessSync(osPath, constants.R_OK | constants.W_OK);
    accessSync(path.dirname(real), constants.W_OK);
    return null;
  } catch (err) {
    void err;
    return "target file missing or not writable";
  } finally {
    closeSync(fd);
  }
}

function checkStaticAdmissibleSed(raw: string): {
  readonly ok: boolean;
  readonly sub?: { readonly from: string; readonly to: string };
  readonly files?: readonly string[];
  readonly startOffset?: number;
  readonly endOffset?: number;
  readonly trailingComment?: string;
  readonly reason?: string;
} {
  const parsed = parseShell(raw, "w203-sed");
  const globalErr = checkGlobalPreconditions(raw, parsed.issues.length, parsed.root);
  if (globalErr !== null) return { ok: false, reason: globalErr };

  const scan = scanClosedSingleLineSimpleCommand(raw);
  if (!scan.ok) return { ok: false, reason: scan.reason ?? "closed scan failed" };
  const w0 = scan.tokens[0];
  if (w0 === undefined || w0.form !== "A" || w0.raw !== "sed") {
    return { ok: false, reason: "command head is not bare 'sed'" };
  }

  const values = scan.tokens.map((t) => t.value);
  const flag = values[1];
  if (flag !== "-i" && flag !== "--in-place") {
    return { ok: false, reason: "only exact -i / --in-place supported" };
  }
  let idx = 2;
  if (values[idx] === "--") idx++;
  const expr = values[idx];
  if (expr === undefined) return { ok: false, reason: "missing sed expression" };
  const sub = parseSedSubstitution(expr);
  if (sub === null) {
    return { ok: false, reason: "sed expression outside literal s<d>from<d>to<d>g" };
  }
  const files = values.slice(idx + 1);
  if (files.length < 1) return { ok: false, reason: "missing sed target files" };
  for (const rel of files) {
    if (rel.startsWith("-") || isVirtualPath(rel)) {
      return { ok: false, reason: `unsupported sed target: ${rel}` };
    }
  }
  return {
    ok: true,
    sub,
    files,
    startOffset: scan.startOffset,
    endOffset: scan.endOffset,
    trailingComment: scan.trailingComment,
  };
}

export function isAdmissibleSedInPlace(raw: string, opts: W203AdmitOptions): W203AdmissionResult {
  if (opts.cwdUncertain) return { admissible: false, reason: "cwd uncertain" };
  const stat = checkStaticAdmissibleSed(raw);
  if (
    !stat.ok ||
    stat.sub === undefined ||
    stat.files === undefined ||
    stat.startOffset === undefined ||
    stat.endOffset === undefined
  ) {
    return { admissible: false, reason: stat.reason ?? "sed statically inadmissible" };
  }
  for (const rel of stat.files) {
    const err = checkLiveWritableRegularFile(opts.cwd, rel);
    if (err !== null) return { admissible: false, reason: err };
  }

  const argv = ["sd", "-F", "--", stat.sub.from, stat.sub.to, ...stat.files];
  return {
    admissible: true,
    family: "sed",
    startOffset: stat.startOffset,
    endOffset: stat.endOffset,
    replacement: argv.map(quoteLiteralShellArg).join(" "),
    expectedArgv: argv,
    trailingComment: stat.trailingComment ?? "",
  };
}

export function synthesizeAdmissibleRg(raw: string, opts: W203AdmitOptions): W203AdmissionResult {
  return runSynthesizeAdmissibleRg(raw, opts);
}

export function isStaticallyDeferrableW203(
  raw: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const trimmed = raw.trimStart();
  if (/^sed(?:[ \t]|$)/.test(trimmed)) {
    return checkStaticAdmissibleSed(raw).ok;
  }
  if (/^grep(?:[ \t]|$)/.test(trimmed)) {
    return checkStaticAdmissibleRg(raw, env).ok;
  }
  return false;
}

export function checkAdmissibleW203(raw: string, opts: W203AdmitOptions): W203AdmissionResult {
  const trimmed = raw.trimStart();
  if (/^sed(?:[ \t]|$)/.test(trimmed)) {
    return isAdmissibleSedInPlace(raw, opts);
  }
  if (/^grep(?:[ \t]|$)/.test(trimmed)) {
    return synthesizeAdmissibleRg(raw, opts);
  }
  return { admissible: false, reason: "command family not auto-rewritable" };
}

interface E106CollectedItem {
  readonly node: SimpleCommand | Pipeline;
  readonly followedByAnd: boolean;
}

const E106_PAGER_COMMANDS = new Set(["head", "tail", "tee"]);
const TIMEOUT_VALUE_FLAGS = new Set(["-k", "-s", "--signal", "--kill-after"]);

function collectE106List(root: ShellNode | null): {
  readonly ok: boolean;
  readonly items: readonly E106CollectedItem[];
  readonly reason?: string;
} {
  if (root === null) return { ok: false, items: [], reason: "empty shell command" };
  const items: E106CollectedItem[] = [];
  const walk = (node: ShellNode, followedByAnd: boolean): string | null => {
    if (node.kind === "list") {
      for (const item of node.items) {
        if (item.op === "&" || item.op === "||") {
          return `unsupported list operator '${item.op}' for E106 prefix`;
        }
        const childAnd = item.op !== undefined ? item.op === "&&" : followedByAnd;
        const err = walk(item.node, childAnd);
        if (err !== null) return err;
      }
      return null;
    }
    if (node.kind === "simple" || node.kind === "pipeline") {
      items.push({ node, followedByAnd });
      return null;
    }
    if (node.kind === "compound" && node.construct === "for") {
      for (let idx = 0; idx < node.body.length; idx++) {
        const child = node.body[idx];
        if (child === undefined) continue;
        const isLast = idx === node.body.length - 1;
        const err = walk(child, isLast ? followedByAnd : false);
        if (err !== null) return err;
      }
      return null;
    }
    return "contains compound construct";
  };
  const err = walk(root, false);
  if (err !== null) return { ok: false, items: [], reason: err };
  return { ok: true, items };
}

function hasInlineShellCFlag(
  words: readonly { readonly value: string }[],
  cmdIdx: number,
): boolean {
  for (let k = cmdIdx + 1; k < words.length; k++) {
    const w = words[k]?.value ?? "";
    if (w === "--") break;
    if (w === "-c" || (w.startsWith("-") && !w.startsWith("--") && w.includes("c"))) {
      return true;
    }
    if (!w.startsWith("-")) break;
  }
  return false;
}

function isDisallowedSubshellHead(
  raw: string,
  base: string,
  inPipeline: boolean,
  words: readonly { readonly value: string }[],
  cmdIdx: number,
): boolean {
  if (DISALLOWED_E106_HEADS.has(raw) || DISALLOWED_E106_HEADS.has(base)) return true;
  if (DISALLOWED_E106_WRAPPERS.has(base)) return true;
  if (DISALLOWED_E106_SHELL_SUBPROCESSES.has(base)) {
    return inPipeline || !hasInlineShellCFlag(words, cmdIdx);
  }
  return false;
}

function hasDisallowedStageHead(
  words: readonly { readonly value: string; readonly canBeAssignment: boolean }[],
  inPipeline: boolean,
): string | null {
  let i = 0;
  while (i < words.length && words[i]?.canBeAssignment === true) i++;
  const headRaw = words[i]?.value ?? "";
  if (headRaw.length === 0) return null;
  const headBase = path.posix.basename(headRaw);
  if (isDisallowedSubshellHead(headRaw, headBase, inPipeline, words, i)) {
    return headRaw;
  }
  if (PASS_THROUGH_E106_WRAPPERS.has(headBase)) {
    let j = i + 1;
    while (j < words.length) {
      const w = words[j]?.value ?? "";
      if (w === "--") {
        j++;
        break;
      }
      if (headBase === "timeout" && TIMEOUT_VALUE_FLAGS.has(w)) {
        j += 2;
        continue;
      }
      if (w.startsWith("-") || (headBase === "timeout" && /^\d+(?:\.\d+)?[smhd]?$/.test(w))) {
        j++;
        continue;
      }
      if (words[j]?.canBeAssignment === true) {
        j++;
        continue;
      }
      break;
    }
    const innerRaw = words[j]?.value ?? "";
    const innerBase = path.posix.basename(innerRaw);
    if (isDisallowedSubshellHead(innerRaw, innerBase, inPipeline, words, j)) {
      return `${headRaw} ${innerRaw}`;
    }
  }
  return null;
}

function isE106TriggeringPipeline(pipe: Pipeline): boolean {
  const leafNames = pipe.commands.map((stage) => {
    if (stage.kind !== "simple") return null;
    const unwrapped = unwrapPrefixWrappers(stage.words);
    return unwrapped[0] !== undefined ? baseCmd(unwrapped[0]) : null;
  });
  for (let i = 0; i < pipe.commands.length; i++) {
    const stage = pipe.commands[i];
    if (stage === undefined || stage.kind !== "simple") continue;
    const hasTrailingPager = leafNames
      .slice(i + 1)
      .some((n) => n !== null && n !== undefined && E106_PAGER_COMMANDS.has(n));
    if (!hasTrailingPager) continue;
    const unwrapped = unwrapPrefixWrappers(stage.words);
    const head = unwrapped[0];
    if (head === undefined) continue;
    const cmdName = baseCmd(head);
    const argVals = unwrapped.slice(1).map((w) => w.value);
    if (isFalliblePipeProducer(cmdName, head.value, argVals)) {
      return true;
    }
  }
  return false;
}

export function checkSinglePipelineE106Scope(
  raw: string,
  env: NodeJS.ProcessEnv = process.env,
): E106AdmissionResult {
  if (raw.trimStart().startsWith("#")) {
    return { admissible: false, reason: "leading comment line excluded from E106 prefix" };
  }
  if ((env.SHELLOPTS ?? "").length > 0) {
    return { admissible: false, reason: "SHELLOPTS already set in environment" };
  }
  const parsed = parseShell(raw, "e106-scope");
  const globalErr = checkGlobalPreconditions(raw, parsed.issues.length, parsed.root);
  if (globalErr !== null) return { admissible: false, reason: globalErr };

  const collected = collectE106List(parsed.root);
  if (!collected.ok) {
    return { admissible: false, reason: collected.reason ?? "inadmissible E106 list structure" };
  }
  let pipelineCount = 0;
  for (const item of collected.items) {
    if (item.node.kind === "simple") {
      const badHead = hasDisallowedStageHead(item.node.words, false);
      if (badHead !== null) {
        return {
          admissible: false,
          reason: `command uses option/reflection head '${badHead}'`,
        };
      }
      continue;
    }
    if (item.node.negated || item.node.commands.length < 2) {
      return { admissible: false, reason: "not a standalone foreground non-negated pipeline" };
    }
    if (item.followedByAnd && !isE106TriggeringPipeline(item.node)) {
      return { admissible: false, reason: "non-E106 pipeline guards '&&' chain" };
    }
    pipelineCount++;
    for (const stage of item.node.commands) {
      if (stage.kind !== "simple") {
        return { admissible: false, reason: "pipeline stage is not a simple command" };
      }
      const badHead = hasDisallowedStageHead(stage.words, true);
      if (badHead !== null) {
        return {
          admissible: false,
          reason: `pipeline stage uses option/reflection head '${badHead}'`,
        };
      }
    }
  }
  if (pipelineCount < 1) {
    return { admissible: false, reason: "requires at least one foreground non-negated pipeline" };
  }
  return { admissible: true, replacement: `set -o pipefail; ${raw}` };
}
