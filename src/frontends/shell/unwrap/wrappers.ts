import type { SourceSpan } from "../../../core/diagnostics/diagnostic.ts";
import type { Redirect, ShellNode, Word } from "../ast.ts";

export function baseCmd(word: Word): string {
  const v = word.value;
  const idx = v.lastIndexOf("/");
  return idx >= 0 ? v.slice(idx + 1) : v;
}

export function unwrapPrefixWrappers(words: readonly Word[]): readonly Word[] {
  let idx = 0;
  while (idx < words.length) {
    const w = words[idx];
    if (w === undefined) break;
    const cmd = baseCmd(w);

    if (cmd === "nohup" || cmd === "exec") {
      if (idx + 1 < words.length) {
        idx++;
        continue;
      }
      break;
    }

    if (cmd === "time") {
      let j = idx + 1;
      while (j < words.length && (words[j]?.value.startsWith("-") ?? false)) j++;
      if (j < words.length) {
        idx = j;
        continue;
      }
      break;
    }

    if (cmd === "command") {
      let j = idx + 1;
      let queryOnly = false;
      while (j < words.length && (words[j]?.value.startsWith("-") ?? false)) {
        const flag = words[j]?.value ?? "";
        if (flag === "-v" || flag === "-V") queryOnly = true;
        j++;
      }
      if (!queryOnly && j < words.length) {
        idx = j;
        continue;
      }
      break;
    }

    if (cmd === "env") {
      let j = idx + 1;
      while (j < words.length) {
        const arg = words[j]?.value ?? "";
        if (arg === "-u" || arg === "-C" || arg === "-S") {
          j += 2;
          continue;
        }
        if (arg.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(arg)) {
          j++;
          continue;
        }
        break;
      }
      if (j < words.length) {
        idx = j;
        continue;
      }
      break;
    }

    if (cmd === "timeout") {
      let j = idx + 1;
      while (j < words.length && (words[j]?.value.startsWith("-") ?? false)) {
        const flag = words[j]?.value ?? "";
        if (flag === "-s" || flag === "-k" || flag === "--signal" || flag === "--kill-after")
          j += 2;
        else j++;
      }
      if (j < words.length) j++;
      if (j < words.length) {
        idx = j;
        continue;
      }
      break;
    }

    if (cmd === "nice") {
      let j = idx + 1;
      while (j < words.length && (words[j]?.value.startsWith("-") ?? false)) {
        if (words[j]?.value === "-n") j += 2;
        else j++;
      }
      if (j < words.length) {
        idx = j;
        continue;
      }
      break;
    }

    if (cmd === "sudo") {
      let j = idx + 1;
      while (j < words.length && (words[j]?.value.startsWith("-") ?? false)) {
        const flag = words[j]?.value ?? "";
        if (flag === "-u" || flag === "-g" || flag === "-C" || flag === "-p") j += 2;
        else j++;
      }
      if (j < words.length) {
        idx = j;
        continue;
      }
      break;
    }

    break;
  }
  return words.slice(idx);
}

function hasShortFlag(word: string, letter: string): boolean {
  return word.startsWith("-") && !word.startsWith("--") && word.includes(letter);
}

export function extractFlagValueAfterC(args: readonly Word[]): Word | null {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === undefined || a.value === "--") break;
    if (a.value === "-c" || hasShortFlag(a.value, "c")) {
      return args[i + 1] ?? null;
    }
  }
  return null;
}

export function extractInlineCodeFlag(
  args: readonly Word[],
  flags: readonly string[],
): Word | null {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === undefined || a.value === "--") break;
    const v = a.value;
    if (
      flags.includes(v) ||
      (v.startsWith("-") &&
        !v.startsWith("--") &&
        flags.some((f) => f.length === 2 && v.includes(f[1] ?? "")))
    ) {
      return args[i + 1] ?? null;
    }
  }
  return null;
}

export function findStdinHeredoc(
  redirects: readonly Redirect[],
): { readonly body: string; readonly span?: SourceSpan } | null {
  for (const r of redirects) {
    if ((r.op === "<<" || r.op === "<<-") && r.heredocBody !== undefined) {
      return {
        body: r.heredocBody,
        ...(r.heredocSpan !== undefined ? { span: r.heredocSpan } : {}),
      };
    }
  }
  return null;
}

export function detectPipefailToggle(args: readonly Word[], current: boolean): boolean {
  for (let i = 0; i < args.length; i++) {
    const v = args[i]?.value ?? "";
    if (
      (v === "-o" || (v.startsWith("-") && v.endsWith("o") && !v.startsWith("--"))) &&
      args[i + 1]?.value === "pipefail"
    ) {
      return true;
    }
    if (v === "+o" && args[i + 1]?.value === "pipefail") {
      return false;
    }
  }
  return current;
}

export function getPipelineLeafCommandName(node: ShellNode): string | null {
  if (node.kind === "simple") {
    const unwrapped = unwrapPrefixWrappers(node.words);
    const first = unwrapped[0];
    return first !== undefined ? baseCmd(first) : null;
  }
  return null;
}
