import { sliceUtf8Safe, utf8ByteLength } from "../interaction/ops/codec.ts";

export interface AltScreenTransition {
  readonly entered: boolean;
  readonly exited: boolean;
}

const ENTER_ALT_SEQS: readonly string[] = ["\x1b[?1049h", "\x1b[?47h", "\x1b[?1047h"];
const EXIT_ALT_SEQS: readonly string[] = ["\x1b[?1049l", "\x1b[?47l", "\x1b[?1047l"];

export function detectAltScreen(raw: string): AltScreenTransition {
  let lastEnter = -1;
  let lastExit = -1;
  for (const seq of ENTER_ALT_SEQS) {
    const idx = raw.lastIndexOf(seq);
    if (idx > lastEnter) lastEnter = idx;
  }
  for (const seq of EXIT_ALT_SEQS) {
    const idx = raw.lastIndexOf(seq);
    if (idx > lastExit) lastExit = idx;
  }
  if (lastEnter === -1 && lastExit === -1) {
    return { entered: false, exited: false };
  }
  if (lastEnter > lastExit) {
    return { entered: true, exited: false };
  }
  return { entered: false, exited: true };
}

const UNICODE_ASCII_MAP: readonly (readonly [string, string])[] = [
  ["\u25c2\u2014", "<-"],
  ["\u2014\u25b8", "->"],
  ["\u2190", "<-"],
  ["\u27f5", "<-"],
  ["\u2192", "->"],
  ["\u27f6", "->"],
  ["\u21d2", "=>"],
  ["\u25ba", "=>"],
  ["\u27a4", "=>"],
  ["\u25b6", "=>"],
  ["\u25c0", "<="],
  ["\u25cf", "*"],
  ["\u21b3", "|->"],
  ["\u2718", "x"],
  ["\u2713", "+"],
  ["\u25a0", "#"],
  ["\u2022", "*"],
  ["\u{1f7e2}", "*"],
  ["\u{1f607}", "*"],
  ["\u00b7", "."],
  ["\u2026", "..."],
  ["\u00a0", " "],
  ["\u2500", "-"],
  ["\u2501", "-"],
  ["\u2550", "="],
  ["\u2502", "|"],
  ["\u2503", "|"],
  ["\u2551", "|"],
  ["\u250c", "+"],
  ["\u2510", "+"],
  ["\u2514", "+"],
  ["\u2518", "+"],
  ["\u251c", "+"],
  ["\u2524", "+"],
  ["\u252c", "+"],
  ["\u2534", "+"],
  ["\u253c", "+"],
  ["\u256d", "+"],
  ["\u256e", "+"],
  ["\u256f", "+"],
  ["\u2570", "+"],
];

export function stripAnsiAndControl(raw: string): string {
  const out: string[] = [];
  let i = 0;
  const len = raw.length;
  while (i < len) {
    const code = raw.charCodeAt(i);
    // ESC (0x1b)
    if (code === 0x1b) {
      const next = raw.charCodeAt(i + 1);
      // CSI: ESC [ ... final byte 0x40..0x7e
      if (next === 0x5b) {
        let j = i + 2;
        while (j < len) {
          const b = raw.charCodeAt(j);
          if (b >= 0x40 && b <= 0x7e) {
            j++;
            break;
          }
          j++;
        }
        i = j;
        continue;
      }
      // OSC (ESC ]) or DCS/SOS/PM/APC (ESC P/X/^/_): terminated by BEL (0x07) or ST (ESC \)
      if (next === 0x5d || next === 0x50 || next === 0x58 || next === 0x5e || next === 0x5f) {
        let j = i + 2;
        while (j < len) {
          const b = raw.charCodeAt(j);
          if (b === 0x07) {
            j++;
            break;
          }
          if (b === 0x1b && raw.charCodeAt(j + 1) === 0x5c) {
            j += 2;
            break;
          }
          j++;
        }
        i = j;
        continue;
      }
      // 2-byte ESC sequence
      if (!Number.isNaN(next)) {
        i += 2;
        continue;
      }
      i++;
      continue;
    }
    // Strip NUL, SOH, STX, BEL (readline ignore markers & bell)
    if (code === 0x00 || code === 0x01 || code === 0x02 || code === 0x07) {
      i++;
      continue;
    }
    out.push(raw[i] ?? "");
    i++;
  }
  return out.join("");
}

function applyBackspaceAndCr(line: string): string {
  // Handle lone \r segments within a single line (overwrite semantics)
  const crParts = line.split("\r");
  let settled = "";
  for (let i = crParts.length - 1; i >= 0; i--) {
    const part = crParts[i] ?? "";
    if (part.length > 0 || i === 0) {
      settled = part;
      break;
    }
  }
  if (!settled.includes("\b")) {
    return settled;
  }
  const chars: string[] = [];
  for (let i = 0; i < settled.length; i++) {
    const ch = settled[i] ?? "";
    if (ch === "\b") {
      if (chars.length > 0) chars.pop();
    } else {
      chars.push(ch);
    }
  }
  return chars.join("");
}

export function transliterateToAscii(text: string): string {
  let out = text;
  for (const [src, dst] of UNICODE_ASCII_MAP) {
    if (out.includes(src)) {
      out = out.split(src).join(dst);
    }
  }
  const buf: string[] = [];
  for (const ch of out) {
    const code = ch.codePointAt(0) ?? 0;
    if (code === 0x09 || code === 0x0a) {
      buf.push(ch);
      continue;
    }
    if (code >= 0x20 && code <= 0x7e) {
      buf.push(ch);
      continue;
    }
    if (code > 0x7e) {
      buf.push("?");
    }
  }
  return buf.join("");
}

export interface SanitizeOptions {
  readonly stripEcho?: string;
  readonly promptRegex?: RegExp | null;
  readonly stripLinePatterns?: readonly RegExp[];
}

export function sanitizeStreamText(raw: string, opts: SanitizeOptions = {}): string {
  const noAnsi = stripAnsiAndControl(raw);
  const normalizedCrLf = noAnsi.replace(/\r\n/g, "\n");
  const rawLines = normalizedCrLf.split("\n").map((l) => applyBackspaceAndCr(l));
  const asciiLines = rawLines.map((l) => transliterateToAscii(l).replace(/[ \t]+$/g, ""));

  let startIdx = 0;
  if (opts.stripEcho !== undefined && opts.stripEcho.trim().length > 0) {
    const echoNorm = transliterateToAscii(opts.stripEcho).trim();
    const first = (asciiLines[0] ?? "").trim();
    if (first === echoNorm) {
      startIdx = 1;
    } else if (first.endsWith(echoNorm) && first.length > echoNorm.length) {
      const prefix = first.slice(0, first.length - echoNorm.length);
      if (prefix.endsWith("> ") || prefix.endsWith(">> ") || prefix.endsWith("$ ")) {
        startIdx = 1;
      }
    }
  }

  let endIdx = asciiLines.length;
  const promptRe = opts.promptRegex ?? null;
  if (promptRe !== null) {
    const flags = promptRe.flags.replace(/[gy]/g, "");
    const linePromptRe = new RegExp(promptRe.source, flags);
    while (endIdx > startIdx) {
      const tailLine = asciiLines[endIdx - 1] ?? "";
      if (tailLine.trim().length === 0) {
        endIdx--;
        continue;
      }
      if (linePromptRe.test(tailLine)) {
        const stripped = tailLine.replace(linePromptRe, "").replace(/[ \t]+$/g, "");
        if (stripped.length === 0) {
          endIdx--;
          continue;
        }
        asciiLines[endIdx - 1] = stripped;
      }
      break;
    }
  }

  const sliced = asciiLines.slice(startIdx, endIdx).filter((line) => {
    if (opts.stripLinePatterns === undefined) return true;
    return !opts.stripLinePatterns.some((re) => re.test(line));
  });
  const collapsedBlanks: string[] = [];
  let consecutiveBlanks = 0;
  for (const line of sliced) {
    if (line.length === 0) {
      consecutiveBlanks++;
      if (consecutiveBlanks <= 1 && collapsedBlanks.length > 0) {
        collapsedBlanks.push("");
      }
    } else {
      consecutiveBlanks = 0;
      collapsedBlanks.push(line);
    }
  }
  while (collapsedBlanks.length > 0 && collapsedBlanks[collapsedBlanks.length - 1] === "") {
    collapsedBlanks.pop();
  }
  return collapsedBlanks.join("\n");
}

export function collapseRepetitions(lines: readonly string[]): readonly string[] {
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const cur = lines[i] ?? "";
    let j = i + 1;
    while (j < lines.length && lines[j] === cur) {
      j++;
    }
    const run = j - i;
    if (run >= 3 && cur.length > 0) {
      out.push(cur);
      out.push(`... (x${run - 1} more)`);
    } else {
      for (let k = i; k < j; k++) {
        out.push(lines[k] ?? "");
      }
    }
    i = j;
  }
  return out;
}

export interface BudgetResult {
  readonly lines: readonly string[];
  readonly truncated: boolean;
  readonly omittedLines: number;
  readonly logCommand: string | null;
}

export function truncateLinesBudget(
  lines: readonly string[],
  maxLines: number,
  maxBytes: number,
  logHintId: string,
  startLineNumber: number,
): BudgetResult {
  const safeMaxBytes = Math.max(0, Math.floor(maxBytes));
  const measureLines = (arr: readonly string[]): number =>
    arr.length === 0 ? 0 : utf8ByteLength(arr.join("\n"));

  const totalBytes = measureLines(lines);
  if (lines.length <= maxLines && totalBytes <= safeMaxBytes) {
    return { lines, truncated: false, omittedLines: 0, logCommand: null };
  }

  const effectiveMaxLines = Math.max(1, Math.min(maxLines, lines.length));
  let headCount = Math.max(0, Math.floor(effectiveMaxLines * 0.4));
  let tailCount = Math.max(0, effectiveMaxLines - headCount - 1);
  if (headCount + tailCount >= lines.length) {
    headCount = Math.max(0, Math.floor(lines.length / 2) - 1);
    tailCount = Math.max(0, lines.length - headCount - 1);
  }

  const buildMarker = (
    h: number,
    t: number,
  ): { readonly marker: string; readonly logCommand: string; readonly omitted: number } => {
    const omitted = Math.max(1, lines.length - h - t);
    const omitStart = startLineNumber + h;
    const omitEnd = omitStart + omitted - 1;
    const logCommand = `cm-pty log ${logHintId} --lines ${omitStart}-${omitEnd}`;
    const marker = `... [omitted ${omitted} lines; inspect: ${logCommand}]`;
    return { marker, logCommand, omitted };
  };

  let h = headCount;
  let t = tailCount;
  const candidateFor = (hh: number, tt: number): readonly string[] => {
    const { marker } = buildMarker(hh, tt);
    return [...lines.slice(0, hh), marker, ...(tt > 0 ? lines.slice(lines.length - tt) : [])];
  };

  while (measureLines(candidateFor(h, t)) > safeMaxBytes && h + t > 0) {
    if (t >= h && t > 0) t--;
    else if (h > 0) h--;
    else break;
  }

  const built = buildMarker(h, t);
  let resultLines: string[] = [...candidateFor(h, t)];

  if (h === 0 && t === 0) {
    const markerBytes = utf8ByteLength(built.marker);
    const firstLine = lines[0] ?? "";
    const remForHead = safeMaxBytes - markerBytes - 4;
    if (markerBytes <= safeMaxBytes && remForHead >= 16 && firstLine.length > 0) {
      const headPreview = `${sliceUtf8Safe(firstLine, remForHead)}...`;
      resultLines = [headPreview, built.marker];
    } else if (markerBytes > safeMaxBytes) {
      resultLines = safeMaxBytes === 0 ? [] : [sliceUtf8Safe(built.marker, safeMaxBytes)];
    }
  }

  if (measureLines(resultLines) > safeMaxBytes) {
    resultLines = safeMaxBytes === 0 ? [] : [sliceUtf8Safe(resultLines.join("\n"), safeMaxBytes)];
  }

  return {
    lines: resultLines,
    truncated: true,
    omittedLines: built.omitted,
    logCommand: built.logCommand,
  };
}
