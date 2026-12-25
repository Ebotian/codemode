const REFLECTION_VAR_RE =
  /\b(?:BASH_EXECUTION_STRING|SHELLOPTS|PIPESTATUS|BASHOPTS|BASH_COMMAND|BASH_ARGV|BASH_ARGC|LINENO)\b|\$_|\$\{_|\$-/;

interface PendingHazardHeredoc {
  readonly delim: string;
  readonly stripTabs: boolean;
  readonly quoted: boolean;
}

function parseHazardHeredocDelim(
  raw: string,
  ltIdx: number,
): { readonly spec: PendingHazardHeredoc; readonly nextIndex: number } | null {
  let p = ltIdx + 2;
  const stripTabs = raw[p] === "-";
  if (stripTabs) p++;
  while (p < raw.length && (raw[p] === " " || raw[p] === "\t")) p++;
  let delim = "";
  let quoted = false;
  while (p < raw.length) {
    const ch = raw[p] ?? "";
    if (/[\s;&|<>()]/.test(ch)) break;
    if (ch === "'") {
      quoted = true;
      p++;
      while (p < raw.length && raw[p] !== "'") delim += raw[p++] ?? "";
      if (raw[p] === "'") p++;
    } else if (ch === '"') {
      quoted = true;
      p++;
      while (p < raw.length && raw[p] !== '"') {
        if (raw[p] === "\\" && p + 1 < raw.length) p++;
        delim += raw[p++] ?? "";
      }
      if (raw[p] === '"') p++;
    } else if (ch === "\\") {
      quoted = true;
      p++;
      if (p < raw.length) delim += raw[p++] ?? "";
    } else {
      delim += ch;
      p++;
    }
  }
  return delim.length > 0 ? { spec: { delim, stripTabs, quoted }, nextIndex: p } : null;
}

function consumeUnquotedHeredocs(
  raw: string,
  startPos: number,
  pending: readonly PendingHazardHeredoc[],
):
  | { readonly ok: true; readonly nextIndex: number; readonly activeChunk: string }
  | { readonly ok: false; readonly reason: string } {
  const n = raw.length;
  let pos = startPos;
  let activeChunk = "";
  for (const hd of pending) {
    while (pos < n) {
      const nl = raw.indexOf("\n", pos);
      const end = nl === -1 ? n : nl;
      const line = raw.slice(pos, end);
      const cand = hd.stripTabs ? line.replace(/^\t+/, "") : line;
      pos = nl === -1 ? n : nl + 1;
      if (cand === hd.delim) break;
      if (!hd.quoted) {
        for (let k = 0; k < line.length; k++) {
          if (line[k] === "\\") {
            k++;
            continue;
          }
          if ((line[k] === "$" && line[k + 1] === "(") || line[k] === "`") {
            return { ok: false, reason: "contains command/process substitution" };
          }
        }
        activeChunk += `${line}\n`;
      }
    }
  }
  return { ok: true, nextIndex: pos, activeChunk };
}

export function scanActiveShellHazards(raw: string): string | null {
  let quote: "'" | '"' | null = null;
  let pending: PendingHazardHeredoc[] = [];
  let active = "";
  const n = raw.length;
  for (let i = 0; i < n; i++) {
    const ch = raw[i] ?? "";
    const next = raw[i + 1] ?? "";
    if (quote === "'") {
      if (ch === "'") {
        quote = null;
        active += " ";
      }
      continue;
    }
    if (ch === "\\") {
      if (next === "\n") {
        i++;
        continue;
      }
      if (quote === null || next === '"' || next === "\\" || next === "$" || next === "`") {
        i++;
        active += " ";
        continue;
      }
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
        active += " ";
      } else if ((ch === "$" && next === "(") || ch === "`") {
        return "contains command/process substitution";
      } else {
        active += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      active += " ";
      continue;
    }
    if (ch === "#" && (i === 0 || /[\s;|&(<>]/.test(raw[i - 1] ?? ""))) {
      while (i < n && raw[i] !== "\n") i++;
      active += " ";
      if (i >= n) break;
    } else if (ch === "$" && (next === "'" || next === '"')) {
      return "contains ANSI-C or locale quote";
    } else if (
      (ch === "$" && next === "(") ||
      ch === "`" ||
      ((ch === "<" || ch === ">") && next === "(")
    ) {
      return "contains command/process substitution";
    } else if (ch === "<" && next === "<" && raw[i + 2] !== "<") {
      const hd = parseHazardHeredocDelim(raw, i);
      if (hd !== null) {
        pending.push(hd.spec);
        i = hd.nextIndex - 1;
        active += " ";
        continue;
      }
      active += ch;
      continue;
    }
    const cur = raw[i] ?? "";
    if (cur === "\n") {
      active += "\n";
      if (pending.length > 0) {
        const res = consumeUnquotedHeredocs(raw, i + 1, pending);
        if (!res.ok) return res.reason;
        active += res.activeChunk;
        pending = [];
        i = res.nextIndex - 1;
      }
      continue;
    }
    active += cur;
  }
  if (REFLECTION_VAR_RE.test(active)) {
    return "contains bash state/reflection variable";
  }
  return null;
}
