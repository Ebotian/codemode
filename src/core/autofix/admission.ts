import { accessSync, constants, lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import type { ShellNode } from "../../frontends/shell/ast.ts";
import { parseShell } from "../../frontends/shell/parser.ts";
import {
  checkGlobalPreconditions,
  DISALLOWED_E106_HEADS,
  isVirtualPath,
  quoteLiteralShellArg,
  scanClosedSingleLineSimpleCommand,
} from "./admission-lex.ts";
import {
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

function checkLiveWritableRegularFile(absPath: string): string | null {
  try {
    const lst = lstatSync(absPath);
    if (lst.isSymbolicLink() || !lst.isFile()) return "target is symlink or non-regular file";
    if (lst.nlink !== 1) return "target has hardlinks (nlink != 1)";
    const real = realpathSync(absPath);
    if (real !== absPath) return "target realpath differs from lexical path";
    accessSync(absPath, constants.R_OK | constants.W_OK);
    accessSync(path.dirname(absPath), constants.W_OK);
    return null;
  } catch (err) {
    void err;
    return "target file missing or not writable";
  }
}

export function isAdmissibleSedInPlace(raw: string, opts: W203AdmitOptions): W203AdmissionResult {
  if (opts.cwdUncertain) return { admissible: false, reason: "cwd uncertain" };
  const parsed = parseShell(raw, "w203-sed");
  const globalErr = checkGlobalPreconditions(raw, parsed.issues.length, parsed.root);
  if (globalErr !== null) return { admissible: false, reason: globalErr };

  const scan = scanClosedSingleLineSimpleCommand(raw);
  if (!scan.ok) return { admissible: false, reason: scan.reason ?? "closed scan failed" };
  const w0 = scan.tokens[0];
  if (w0 === undefined || w0.form !== "A" || w0.raw !== "sed") {
    return { admissible: false, reason: "command head is not bare 'sed'" };
  }

  const values = scan.tokens.map((t) => t.value);
  const flag = values[1];
  if (flag !== "-i" && flag !== "--in-place") {
    return { admissible: false, reason: "only exact -i / --in-place supported" };
  }
  let idx = 2;
  if (values[idx] === "--") idx++;
  const expr = values[idx];
  if (expr === undefined) return { admissible: false, reason: "missing sed expression" };
  const sub = parseSedSubstitution(expr);
  if (sub === null)
    return { admissible: false, reason: "sed expression outside literal s<d>from<d>to<d>g" };
  const files = values.slice(idx + 1);
  if (files.length < 1) return { admissible: false, reason: "missing sed target files" };
  for (const rel of files) {
    if (rel.startsWith("-") || isVirtualPath(rel)) {
      return { admissible: false, reason: `unsupported sed target: ${rel}` };
    }
    const err = checkLiveWritableRegularFile(path.resolve(opts.cwd, rel));
    if (err !== null) return { admissible: false, reason: err };
  }

  const argv = ["sd", "-F", "--", sub.from, sub.to, ...files];
  return {
    admissible: true,
    family: "sed",
    startOffset: scan.startOffset,
    endOffset: scan.endOffset,
    replacement: argv.map(quoteLiteralShellArg).join(" "),
    expectedArgv: argv,
    trailingComment: scan.trailingComment,
  };
}

export function synthesizeAdmissibleRg(raw: string, opts: W203AdmitOptions): W203AdmissionResult {
  return runSynthesizeAdmissibleRg(raw, opts);
}

export function checkAdmissibleW203(raw: string, opts: W203AdmitOptions): W203AdmissionResult {
  const trimmed = raw.trimStart();
  if (trimmed.startsWith("sed ") || trimmed === "sed") {
    return isAdmissibleSedInPlace(raw, opts);
  }
  if (trimmed.startsWith("grep ") || trimmed === "grep") {
    return synthesizeAdmissibleRg(raw, opts);
  }
  return { admissible: false, reason: "command family not auto-rewritable" };
}

function unwrapSingleForegroundRoot(root: ShellNode | null): ShellNode | null {
  let cur = root;
  while (cur !== null && cur.kind === "list") {
    if (cur.items.length !== 1) return null;
    const only = cur.items[0];
    if (only === undefined || only.op === "&") return null;
    cur = only.node;
  }
  return cur;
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

  const root = unwrapSingleForegroundRoot(parsed.root);
  if (root === null || root.kind !== "pipeline" || root.negated || root.commands.length < 2) {
    return { admissible: false, reason: "not a standalone foreground non-negated pipeline" };
  }
  for (const stage of root.commands) {
    if (stage.kind !== "simple") {
      return { admissible: false, reason: "pipeline stage is not a simple command" };
    }
    const head = stage.words[0]?.value ?? "";
    if (DISALLOWED_E106_HEADS.has(head)) {
      return { admissible: false, reason: `pipeline stage uses option/reflection head '${head}'` };
    }
  }
  return { admissible: true, replacement: `set -o pipefail; ${raw}` };
}
