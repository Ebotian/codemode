// Pure leaf helper for mod.verify_witness: ZERO imports from src/** or integrations/**.
export interface WitnessClosedToken {
  readonly raw: string;
  readonly value: string;
  readonly form: "A" | "B" | "C";
}

export interface WitnessClosedScan {
  readonly ok: boolean;
  readonly tokens: readonly WitnessClosedToken[];
  readonly startOffset: number;
  readonly endOffset: number;
  readonly trailingComment: string;
  readonly reason?: string;
}

const INPUT_FORM_A = /^[A-Za-z0-9_./:=+-]+$/;

export const REQUIRED_RG_PREFIX = [
  "rg",
  "--no-config",
  "--encoding=none",
  "--color=never",
  "--no-heading",
] as const;

export function scanIndependentClosedW203Impl(rawCmd: string): WitnessClosedScan {
  if (rawCmd.includes("\n") || rawCmd.includes("\r") || rawCmd.includes("\0")) {
    return {
      ok: false,
      tokens: [],
      startOffset: 0,
      endOffset: 0,
      trailingComment: "",
      reason: "command not single-line or contains NUL",
    };
  }
  const n = rawCmd.length;
  let i = 0;
  while (i < n && (rawCmd[i] === " " || rawCmd[i] === "\t")) i++;
  if (i >= n || rawCmd[i] === "#") {
    return {
      ok: false,
      tokens: [],
      startOffset: 0,
      endOffset: 0,
      trailingComment: "",
      reason: "empty or leading comment",
    };
  }
  const tokens: WitnessClosedToken[] = [];
  let endOffset = i;
  let trailingComment = "";

  while (i < n) {
    while (i < n && (rawCmd[i] === " " || rawCmd[i] === "\t")) i++;
    if (i >= n) break;
    if (rawCmd[i] === "#") {
      if (i === 0 || (rawCmd[i - 1] !== " " && rawCmd[i - 1] !== "\t")) {
        return {
          ok: false,
          tokens: [],
          startOffset: 0,
          endOffset: 0,
          trailingComment: "",
          reason: "comment touches token",
        };
      }
      trailingComment = rawCmd.slice(i);
      break;
    }
    const start = i;
    const ch = rawCmd[i] ?? "";
    if (ch === "'" || ch === '"') {
      const q = ch;
      i++;
      while (i < n && rawCmd[i] !== q) {
        const inner = rawCmd[i] ?? "";
        if (inner === "\r" || inner === "\n" || inner === "\0") {
          return {
            ok: false,
            tokens: [],
            startOffset: 0,
            endOffset: 0,
            trailingComment: "",
            reason: "control char in quoted token",
          };
        }
        if (q === '"' && (inner === "\\" || inner === "$" || inner === "`")) {
          return {
            ok: false,
            tokens: [],
            startOffset: 0,
            endOffset: 0,
            trailingComment: "",
            reason: "escape/expansion in Form C token",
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
          reason: "unterminated quoted token",
        };
      }
      i++;
      if (i < n && rawCmd[i] !== " " && rawCmd[i] !== "\t") {
        return {
          ok: false,
          tokens: [],
          startOffset: 0,
          endOffset: 0,
          trailingComment: "",
          reason: "adjacent char after quoted token",
        };
      }
      const raw = rawCmd.slice(start, i);
      tokens.push({ raw, value: raw.slice(1, -1), form: q === "'" ? "B" : "C" });
      endOffset = i;
      continue;
    }
    while (i < n && rawCmd[i] !== " " && rawCmd[i] !== "\t") i++;
    const raw = rawCmd.slice(start, i);
    if (!INPUT_FORM_A.test(raw)) {
      return {
        ok: false,
        tokens: [],
        startOffset: 0,
        endOffset: 0,
        trailingComment: "",
        reason: `raw token outside Closed 3-Form grammar: ${raw.slice(0, 32)}`,
      };
    }
    tokens.push({ raw, value: raw, form: "A" });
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
  return {
    ok: true,
    tokens,
    startOffset: rawCmd.indexOf(tokens[0]?.raw ?? ""),
    endOffset,
    trailingComment,
  };
}

export function tokenizePosixOutputCommand(cmd: string): {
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

export function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export function buildExpectedSedArgv(inVals: readonly string[]): readonly string[] | null {
  const flag = inVals[1];
  if (flag !== "-i" && flag !== "--in-place") return null;
  const idx = inVals[2] === "--" ? 3 : 2;
  const expr = inVals[idx];
  if (expr === undefined || !expr.startsWith("s") || expr.length < 5) return null;
  const delim = expr[1] ?? "";
  if (!"/|:#@%,!".includes(delim)) return null;
  const d2 = expr.indexOf(delim, 2);
  if (d2 <= 2) return null;
  const d3 = expr.indexOf(delim, d2 + 1);
  if (d3 < d2 + 1 || expr.slice(d3 + 1) !== "g") return null;
  const files = inVals.slice(idx + 1);
  if (files.length < 1) return null;
  return ["sd", "-F", "--", expr.slice(2, d2), expr.slice(d2 + 1, d3), ...files];
}

export function buildExpectedGrepArgv(inVals: readonly string[]): readonly string[] | null {
  let ignoreCase = false;
  let invert = false;
  let lineRegexp = false;
  let lineNumber: boolean | null = null;
  let withFilename: boolean | null = null;
  let mode: "q" | "l" | "o" | null = null;
  let textMode = false;
  let explicitPat: string | null = null;
  let i = 1;
  while (i < inVals.length) {
    const t = inVals[i] ?? "";
    if (t === "--") {
      i++;
      break;
    }
    if (t === "-e" || t === "--regexp") {
      if (explicitPat !== null || i + 1 >= inVals.length) return null;
      explicitPat = inVals[i + 1] ?? null;
      i += 2;
      continue;
    }
    if (t === "--fixed-strings" || t === "--extended-regexp" || t === "--basic-regexp") {
      i++;
      continue;
    }
    if (t === "--ignore-case") {
      ignoreCase = true;
      i++;
      continue;
    }
    if (t === "--invert-match") {
      invert = true;
      i++;
      continue;
    }
    if (t === "--line-regexp") {
      lineRegexp = true;
      i++;
      continue;
    }
    if (t === "--line-number") {
      lineNumber = true;
      i++;
      continue;
    }
    if (t === "--with-filename") {
      withFilename = true;
      i++;
      continue;
    }
    if (t === "--no-filename") {
      withFilename = false;
      i++;
      continue;
    }
    if (t === "--files-with-matches") {
      mode = "l";
      i++;
      continue;
    }
    if (t === "--quiet" || t === "--silent") {
      mode = "q";
      i++;
      continue;
    }
    if (t === "--only-matching") {
      mode = "o";
      i++;
      continue;
    }
    if (t === "--text") {
      textMode = true;
      i++;
      continue;
    }
    if (t.startsWith("--")) return null;
    if (t.startsWith("-") && t.length > 1) {
      for (let j = 1; j < t.length; j++) {
        const ch = t[j] ?? "";
        if (ch === "F" || ch === "E" || ch === "G") continue;
        if (ch === "i") ignoreCase = true;
        else if (ch === "v") invert = true;
        else if (ch === "x") lineRegexp = true;
        else if (ch === "n") lineNumber = true;
        else if (ch === "H") withFilename = true;
        else if (ch === "h") withFilename = false;
        else if (ch === "a") textMode = true;
        else if (ch === "q" || ch === "l" || ch === "o") mode = ch;
        else return null;
      }
      i++;
      continue;
    }
    break;
  }
  const pat = explicitPat ?? inVals[i++];
  if (pat === undefined) return null;
  const files = inVals.slice(i);
  if (files.length < 1) return null;
  const out: string[] = [...REQUIRED_RG_PREFIX];
  if (files.length > 1) out.push("-j1");
  if (mode !== "q" && mode !== "l") {
    out.push(lineNumber === true ? "-n" : "-N");
    const wantHeader = withFilename !== null ? withFilename : files.length > 1;
    out.push(wantHeader ? "-H" : "-I");
  }
  if (textMode) out.push("-a");
  out.push("-F");
  if (ignoreCase) out.push("-i");
  if (invert) out.push("-v");
  if (lineRegexp) out.push("-x");
  if (mode !== null) out.push(`-${mode}`);
  out.push("--", pat, ...files);
  return out;
}
