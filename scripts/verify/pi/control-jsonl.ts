const FORBIDDEN_CONTROL_KEYS = ["level", "kind", "rule", "span", "notes", "repro"] as const;

export function isPureAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x09 || code === 0x0a) continue;
    if (code >= 0x20 && code <= 0x7e) continue;
    return false;
  }
  return true;
}

export function validateControlJsonl(
  text: string,
  expectedMode?: "blocked" | "hint",
): {
  readonly ok: boolean;
  readonly codes: string[];
  readonly error?: string;
} {
  if (text.length === 0) return { ok: false, codes: [], error: "empty text" };
  if (!isPureAscii(text)) return { ok: false, codes: [], error: "non-ASCII characters" };
  const codes: string[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.length === 0) return { ok: false, codes, error: `blank line at ${i}` };
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, codes, error: `invalid JSON at line ${i}: ${msg}` };
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { ok: false, codes, error: `line ${i} is not JSON object` };
    }
    const obj = parsed as Record<string, unknown>;
    for (const badKey of FORBIDDEN_CONTROL_KEYS) {
      if (badKey in obj) {
        return { ok: false, codes, error: `forbidden key '${badKey}' at line ${i}` };
      }
    }
    const isBlocked = obj.blocked === true;
    const isHint = obj.hint === true;
    if (isBlocked === isHint) {
      return {
        ok: false,
        codes,
        error: `line ${i} must set exactly one of blocked:true or hint:true`,
      };
    }
    if (expectedMode === "blocked" && !isBlocked) {
      return { ok: false, codes, error: `line ${i} expected blocked:true` };
    }
    if (expectedMode === "hint" && !isHint) {
      return { ok: false, codes, error: `line ${i} expected hint:true` };
    }
    if (obj.truncated === true) {
      if (!isBlocked || typeof obj.omitted !== "number") {
        return { ok: false, codes, error: `invalid truncated row at line ${i}` };
      }
      continue;
    }
    if (typeof obj.code === "string") {
      if (typeof obj.reason !== "string" || obj.reason.length === 0) {
        return { ok: false, codes, error: `missing reason at line ${i}` };
      }
      codes.push(obj.code);
    } else if (!isBlocked || typeof obj.note !== "string" || obj.note.length === 0) {
      return { ok: false, codes, error: `missing code or blocked note at line ${i}` };
    }
  }
  return { ok: true, codes };
}

export function validateTagLines(text: string): {
  readonly ok: boolean;
  readonly tags: ReadonlyMap<string, string>;
  readonly error?: string;
} {
  const tags = new Map<string, string>();
  if (text.length === 0) return { ok: false, tags, error: "empty text" };
  if (!isPureAscii(text)) return { ok: false, tags, error: "non-ASCII characters" };
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const m = /^([a-z]+): (.+)$/.exec(line);
    if (m === null) return { ok: false, tags, error: `malformed tag line ${i}: ${line}` };
    if (
      line.includes("{") ||
      line.includes('"level"') ||
      line.includes("hookGate") ||
      /\b(?:MUST|SHOULD)\b/.test(line)
    ) {
      return { ok: false, tags, error: `forbidden config token in tag line ${i}: ${line}` };
    }
    const tag = m[1] ?? "";
    const body = m[2] ?? "";
    if (tags.has(tag)) return { ok: false, tags, error: `duplicate tag '${tag}'` };
    tags.set(tag, body);
  }
  return { ok: true, tags };
}
