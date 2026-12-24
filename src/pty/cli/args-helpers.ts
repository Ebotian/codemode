import type { OutputFormat, ProfileName } from "../protocol.ts";

export const VALID_PROFILES = new Set<ProfileName>([
  "auto",
  "gdb",
  "lldb",
  "pwndbg",
  "gef",
  "r2",
  "python",
  "tui",
  "raw",
]);

export type ParsedPtyAction =
  | { readonly kind: "help" }
  | { readonly kind: "version" }
  | { readonly kind: "prime" }
  | { readonly kind: "selftest" }
  | { readonly kind: "daemon"; readonly socket?: string }
  | { readonly kind: "daemon-stop"; readonly socket?: string; readonly format: OutputFormat }
  | {
      readonly kind: "open";
      readonly socket?: string;
      readonly id?: string;
      readonly profile: ProfileName;
      readonly argv: readonly string[];
      readonly cwd: string;
      readonly cols?: number;
      readonly rows?: number;
      readonly prompt?: string;
      readonly withInit: boolean;
      readonly timeoutMs?: number;
      readonly idleMs?: number;
      readonly maxLines?: number;
      readonly maxBytes?: number;
      readonly focusPane?: number;
      readonly format: OutputFormat;
    }
  | {
      readonly kind: "send";
      readonly socket?: string;
      readonly id: string;
      readonly command?: string;
      readonly expect?: string;
      readonly timeoutMs?: number;
      readonly idleMs?: number;
      readonly maxLines?: number;
      readonly maxBytes?: number;
      readonly focusPane?: number;
      readonly full: boolean;
      readonly format: OutputFormat;
    }
  | {
      readonly kind: "key";
      readonly socket?: string;
      readonly id: string;
      readonly keys: readonly string[];
      readonly timeoutMs?: number;
      readonly idleMs?: number;
      readonly maxLines?: number;
      readonly maxBytes?: number;
      readonly focusPane?: number;
      readonly full: boolean;
      readonly format: OutputFormat;
    }
  | {
      readonly kind: "read";
      readonly socket?: string;
      readonly id: string;
      readonly expect?: string;
      readonly timeoutMs?: number;
      readonly idleMs?: number;
      readonly maxLines?: number;
      readonly maxBytes?: number;
      readonly focusPane?: number;
      readonly full: boolean;
      readonly format: OutputFormat;
    }
  | {
      readonly kind: "screen";
      readonly socket?: string;
      readonly id: string;
      readonly pane?: number;
      readonly startLine?: number;
      readonly endLine?: number;
      readonly full: boolean;
      readonly rawGrid: boolean;
      readonly format: OutputFormat;
    }
  | {
      readonly kind: "resize";
      readonly socket?: string;
      readonly id: string;
      readonly cols: number;
      readonly rows: number;
      readonly format: OutputFormat;
    }
  | {
      readonly kind: "interrupt";
      readonly socket?: string;
      readonly id: string;
      readonly timeoutMs?: number;
      readonly idleMs?: number;
      readonly format: OutputFormat;
    }
  | {
      readonly kind: "log";
      readonly socket?: string;
      readonly id: string;
      readonly startLine?: number;
      readonly endLine?: number;
      readonly tail?: number;
      readonly format: OutputFormat;
    }
  | {
      readonly kind: "repro";
      readonly socket?: string;
      readonly id: string;
      readonly format: OutputFormat;
    }
  | {
      readonly kind: "status";
      readonly socket?: string;
      readonly id: string;
      readonly format: OutputFormat;
    }
  | { readonly kind: "list"; readonly socket?: string; readonly format: OutputFormat }
  | {
      readonly kind: "close";
      readonly socket?: string;
      readonly id?: string;
      readonly all: boolean;
      readonly format: OutputFormat;
    };

export type ParsePtyArgsResult =
  | { readonly ok: true; readonly action: ParsedPtyAction }
  | { readonly ok: false; readonly error: string };

export interface CommonFlags {
  expect?: string;
  timeoutMs?: number;
  idleMs?: number;
  maxLines?: number;
  maxBytes?: number;
  focusPane?: number;
  full: boolean;
  format: OutputFormat;
}

export function takeVal(
  argv: readonly string[],
  i: number,
  flag: string,
):
  | { readonly ok: true; readonly val: string; readonly nextIdx: number }
  | { readonly ok: false; readonly error: string } {
  const val = argv[i + 1];
  return val === undefined
    ? { ok: false, error: `missing value for ${flag}` }
    : { ok: true, val, nextIdx: i + 1 };
}

export function parsePosInt(
  raw: string,
  flag: string,
): { readonly ok: true; readonly val: number } | { readonly ok: false; readonly error: string } {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0
    ? { ok: true, val: n }
    : { ok: false, error: `${flag} expects a positive integer, got '${raw}'` };
}

export function parseLineRange(
  raw: string,
):
  | { readonly ok: true; readonly start: number; readonly end: number }
  | { readonly ok: false; readonly error: string } {
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    const end = Number(trimmed);
    if (end >= 1) {
      return { ok: true, start: 1, end };
    }
  }
  const m = /^(\d+)-(\d+)$/.exec(trimmed);
  if (m === null) {
    return { ok: false, error: `--lines expects positive integer N or A-B range, got '${raw}'` };
  }
  const start = Number(m[1]);
  const end = Number(m[2]);
  if (start < 1 || end < start) {
    return { ok: false, error: `--lines expects 1 <= A <= B, got '${raw}'` };
  }
  return { ok: true, start, end };
}

export function tryConsumeCommonFlag(
  tail: readonly string[],
  i: number,
  flags: CommonFlags,
  allowStepExtras: boolean,
):
  | { readonly ok: true; readonly handled: boolean; readonly nextIdx: number }
  | { readonly ok: false; readonly error: string } {
  const tok = tail[i] ?? "";
  if (tok === "--json") {
    flags.format = "json";
    return { ok: true, handled: true, nextIdx: i };
  }
  if (tok === "--bare") {
    flags.format = "bare";
    return { ok: true, handled: true, nextIdx: i };
  }
  if (allowStepExtras && tok === "--full") {
    flags.full = true;
    return { ok: true, handled: true, nextIdx: i };
  }
  if (allowStepExtras && tok === "--expect") {
    const v = takeVal(tail, i, tok);
    if (!v.ok) return v;
    flags.expect = v.val;
    return { ok: true, handled: true, nextIdx: v.nextIdx };
  }
  const intFlagMap: Record<string, "timeoutMs" | "idleMs" | "maxLines" | "maxBytes" | "focusPane"> =
    {
      "--timeout": "timeoutMs",
      "--idle": "idleMs",
      ...(allowStepExtras
        ? { "--max-lines": "maxLines", "--max-bytes": "maxBytes", "--focus-pane": "focusPane" }
        : {}),
    };
  const targetKey = intFlagMap[tok];
  if (targetKey !== undefined) {
    const v = takeVal(tail, i, tok);
    if (!v.ok) return v;
    const n = parsePosInt(v.val, tok);
    if (!n.ok) return n;
    flags[targetKey] = n.val;
    return { ok: true, handled: true, nextIdx: v.nextIdx };
  }
  return { ok: true, handled: false, nextIdx: i };
}
