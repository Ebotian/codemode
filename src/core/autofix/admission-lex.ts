import type { ShellNode } from "../../frontends/shell/ast.ts";

export interface ClosedToken {
  readonly raw: string;
  readonly value: string;
  readonly start: number;
  readonly end: number;
  readonly form: "A" | "B" | "C";
}

export interface ClosedSingleLineScan {
  readonly ok: boolean;
  readonly tokens: readonly ClosedToken[];
  readonly startOffset: number;
  readonly endOffset: number;
  readonly trailingComment: string;
  readonly reason?: string;
}

const FORM_A_RE = /^[A-Za-z0-9_./:=+-]+$/;
const BARE_SAFE_OUT_RE = /^[A-Za-z0-9_./:=+-]+$/;
const REFLECTION_VAR_RE =
  /\b(?:BASH_EXECUTION_STRING|SHELLOPTS|PIPESTATUS|BASHOPTS|BASH_COMMAND|BASH_ARGV|BASH_ARGC|LINENO)\b|\$_|\$\{_|\$-/;
const SUBSHELL_OR_SUBST_RE = /\$\(|`|<\(|>\(/;
const VIRTUAL_PATH_RE = /^\/(?:proc|sys|dev)(?:\/|$)/;

export const DISALLOWED_E106_WRAPPERS = new Set(["command", "builtin", "exec", "env"]);

export const PASS_THROUGH_E106_WRAPPERS = new Set([
  "nohup",
  "nice",
  "time",
  "timeout",
  "stdbuf",
  "sudo",
]);

export const DISALLOWED_E106_HEADS = new Set([
  "set",
  "shopt",
  "eval",
  "source",
  ".",
  "bash",
  "sh",
  "zsh",
  "trap",
  "history",
  "fc",
  "caller",
  "declare",
  "typeset",
  "local",
  "export",
  "readonly",
  "compgen",
  "env",
  "printenv",
]);

export function checkGlobalPreconditions(
  raw: string,
  issuesCount: number,
  root: ShellNode | null,
): string | null {
  if (raw.includes("\0") || raw.includes("\r")) return "contains NUL or CR";
  if (raw.includes("$'") || raw.includes('$"')) return "contains ANSI-C or locale quote";
  if (issuesCount > 0) return "shell parse issues present";
  if (SUBSHELL_OR_SUBST_RE.test(raw)) return "contains command/process substitution";
  if (REFLECTION_VAR_RE.test(raw)) return "contains bash state/reflection variable";
  if (root !== null && containsDisallowedCompound(root)) {
    return "contains subshell, group, or function construct";
  }
  return null;
}

function containsDisallowedCompound(node: ShellNode): boolean {
  if (node.kind === "compound") {
    if (
      node.construct === "subshell" ||
      node.construct === "group" ||
      node.construct === "function"
    ) {
      return true;
    }
    return node.body.some(containsDisallowedCompound);
  }
  if (node.kind === "pipeline") {
    return node.commands.some(containsDisallowedCompound);
  }
  if (node.kind === "list") {
    return node.items.some((it) => containsDisallowedCompound(it.node));
  }
  return false;
}

export function isVirtualPath(target: string): boolean {
  return VIRTUAL_PATH_RE.test(target);
}

export function quoteLiteralShellArg(value: string): string {
  if (value.length > 0 && BARE_SAFE_OUT_RE.test(value) && !value.startsWith("~")) {
    return value;
  }
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function scanClosedSingleLineSimpleCommand(raw: string): ClosedSingleLineScan {
  if (raw.includes("\n") || raw.includes("\r") || raw.includes("\0")) {
    return {
      ok: false,
      tokens: [],
      startOffset: 0,
      endOffset: 0,
      trailingComment: "",
      reason: "not single-line or contains NUL",
    };
  }
  const n = raw.length;
  let i = 0;
  while (i < n && (raw[i] === " " || raw[i] === "\t")) i++;
  if (i >= n || raw[i] === "#") {
    return {
      ok: false,
      tokens: [],
      startOffset: 0,
      endOffset: 0,
      trailingComment: "",
      reason: "empty or leading comment",
    };
  }
  const tokens: ClosedToken[] = [];
  let trailingComment = "";
  let endOffset = i;

  while (i < n) {
    while (i < n && (raw[i] === " " || raw[i] === "\t")) i++;
    if (i >= n) break;
    if (raw[i] === "#") {
      const prev = i > 0 ? raw[i - 1] : "";
      if (prev !== " " && prev !== "\t") {
        return {
          ok: false,
          tokens: [],
          startOffset: 0,
          endOffset: 0,
          trailingComment: "",
          reason: "comment touches token",
        };
      }
      trailingComment = raw.slice(i);
      break;
    }
    const start = i;
    const ch = raw[i] ?? "";
    if (ch === "'") {
      i++;
      while (i < n && raw[i] !== "'") {
        const inner = raw[i] ?? "";
        if (inner === "\r" || inner === "\n" || inner === "\0") {
          return {
            ok: false,
            tokens: [],
            startOffset: 0,
            endOffset: 0,
            trailingComment: "",
            reason: "invalid char inside single quote",
          };
        }
        i++;
      }
      if (i >= n) {
        return {
          ok: false,
          tokens: [],
          startOffset: 0,
          endOffset: 0,
          trailingComment: "",
          reason: "unterminated single quote",
        };
      }
      i++;
      if (i < n && raw[i] !== " " && raw[i] !== "\t") {
        return {
          ok: false,
          tokens: [],
          startOffset: 0,
          endOffset: 0,
          trailingComment: "",
          reason: "adjacent token after single quote",
        };
      }
      const tokRaw = raw.slice(start, i);
      tokens.push({
        raw: tokRaw,
        value: tokRaw.slice(1, -1),
        start,
        end: i,
        form: "B",
      });
      endOffset = i;
      continue;
    }
    if (ch === '"') {
      i++;
      while (i < n && raw[i] !== '"') {
        const inner = raw[i] ?? "";
        if (
          inner === "\\" ||
          inner === "$" ||
          inner === "`" ||
          inner === "\r" ||
          inner === "\n" ||
          inner === "\0"
        ) {
          return {
            ok: false,
            tokens: [],
            startOffset: 0,
            endOffset: 0,
            trailingComment: "",
            reason: "disallowed char inside double quote",
          };
        }
        i++;
      }
      if (i >= n) {
        return {
          ok: false,
          tokens: [],
          startOffset: 0,
          endOffset: 0,
          trailingComment: "",
          reason: "unterminated double quote",
        };
      }
      i++;
      if (i < n && raw[i] !== " " && raw[i] !== "\t") {
        return {
          ok: false,
          tokens: [],
          startOffset: 0,
          endOffset: 0,
          trailingComment: "",
          reason: "adjacent token after double quote",
        };
      }
      const tokRaw = raw.slice(start, i);
      tokens.push({
        raw: tokRaw,
        value: tokRaw.slice(1, -1),
        start,
        end: i,
        form: "C",
      });
      endOffset = i;
      continue;
    }

    while (i < n && raw[i] !== " " && raw[i] !== "\t") i++;
    const tokRaw = raw.slice(start, i);
    if (!FORM_A_RE.test(tokRaw)) {
      return {
        ok: false,
        tokens: [],
        startOffset: 0,
        endOffset: 0,
        trailingComment: "",
        reason: `token outside Form A/B/C: ${tokRaw.slice(0, 32)}`,
      };
    }
    tokens.push({
      raw: tokRaw,
      value: tokRaw,
      start,
      end: i,
      form: "A",
    });
    endOffset = i;
  }

  if (tokens.length === 0) {
    return {
      ok: false,
      tokens: [],
      startOffset: 0,
      endOffset: 0,
      trailingComment: "",
      reason: "no tokens",
    };
  }
  const startOffset = tokens[0]?.start ?? 0;
  return { ok: true, tokens, startOffset, endOffset, trailingComment };
}

export function tokenizePosixOutputLiteral(cmd: string): {
  readonly ok: boolean;
  readonly argv: readonly string[];
  readonly trailingComment: string;
} {
  if (cmd.includes("\n") || cmd.includes("\r") || cmd.includes("\0")) {
    return { ok: false, argv: [], trailingComment: "" };
  }
  const argv: string[] = [];
  let trailingComment = "";
  let i = 0;
  const n = cmd.length;
  while (i < n) {
    while (i < n && (cmd[i] === " " || cmd[i] === "\t")) i++;
    if (i >= n) break;
    if (cmd[i] === "#") {
      trailingComment = cmd.slice(i);
      break;
    }
    let val = "";
    while (i < n && cmd[i] !== " " && cmd[i] !== "\t") {
      const ch = cmd[i] ?? "";
      if (ch === "'") {
        i++;
        while (i < n && cmd[i] !== "'") {
          val += cmd[i] ?? "";
          i++;
        }
        if (i >= n) return { ok: false, argv: [], trailingComment: "" };
        i++;
      } else if (ch === "\\") {
        if (i + 1 >= n) return { ok: false, argv: [], trailingComment: "" };
        val += cmd[i + 1] ?? "";
        i += 2;
      } else if (/[A-Za-z0-9_./:=+-]/.test(ch)) {
        val += ch;
        i++;
      } else {
        return { ok: false, argv: [], trailingComment: "" };
      }
    }
    argv.push(val);
  }
  return { ok: true, argv, trailingComment };
}

export function isAscii7BitBytes(buf: Uint8Array): boolean {
  const len = buf.length;
  let i = 0;
  // Fast 4-byte aligned word scan (checks high bit of 4 bytes per iteration)
  if ((buf.byteOffset & 3) === 0 && len >= 16) {
    const words = len >> 2;
    const u32 = new Uint32Array(buf.buffer, buf.byteOffset, words);
    for (let w = 0; w < words; w++) {
      if (((u32[w] ?? 0) & 0x80808080) !== 0) return false;
    }
    i = words << 2;
  }
  for (; i < len; i++) {
    if ((buf[i] ?? 0) > 0x7f) return false;
  }
  return true;
}

export function isAscii7BitString(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) > 0x7f) return false;
  }
  return true;
}

export function isSafePosixIgnoreCaseLocale(env: NodeJS.ProcessEnv): boolean {
  const firstNonEmpty = (v: string | undefined): string | undefined =>
    v !== undefined && v.length > 0 ? v : undefined;
  const eff =
    firstNonEmpty(env.LC_ALL) ?? firstNonEmpty(env.LC_CTYPE) ?? firstNonEmpty(env.LANG) ?? "C";
  if (eff === "C" || eff === "POSIX" || eff === "C.UTF-8" || eff === "C.utf8") {
    return true;
  }
  // Match <lang>[_<TERR>].(UTF-8|utf8)[@mod] or <lang>-<TERR>.(UTF-8|utf8)[@mod]
  const m = /^([A-Za-z]{2,3})(?:[_-][A-Za-z0-9]+)?\.(?:UTF-8|utf8)(?:@[A-Za-z0-9._-]+)?$/.exec(eff);
  if (m === null) return false;
  const primaryLang = (m[1] ?? "").toLowerCase();
  if (primaryLang === "tr" || primaryLang === "az") return false;
  return true;
}
