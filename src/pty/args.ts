import { type OutputFormat, type ProfileName, PTY_VERSION } from "./protocol.ts";

export const PTY_HELP_TEXT = `cm-pty ${PTY_VERSION} - atomic streaming PTY driver for coding agents

Usage:
  cm-pty [--socket PATH] <command> [options]

Commands:
  open [--id NAME] [--profile P] [--prompt RE] [--with-init] [--timeout MS] [--idle MS]
       [--max-lines N] [--max-bytes N] [--bare|--json] -- <cmd...>
  send <id> [command] [--expect RE] [--timeout MS] [--idle MS] [--max-lines N]
       [--max-bytes N] [--full] [--bare|--json]
  read <id> [--expect RE] [--timeout MS] [--idle MS] [--max-lines N] [--max-bytes N]
       [--full] [--bare|--json]
  interrupt <id> [--timeout MS] [--idle MS] [--bare|--json]
  log <id> [--lines A-B | --tail N] [--bare|--json]
  repro <id> [--json]
  status <id> [--bare|--json]
  list [--bare|--json]
  close <id | --all> [--json]
  daemon-stop [--json]

Standalone flags:
  --prime               Print compact 1D zero-shot agent protocol card
  --selftest            Run embedded unit and live daemon self-tests
  --version | -V        Print version and driver SHA-256
  --help | -h           Show this help

Profiles (-p / --profile):
  auto (default), gdb, lldb, pwndbg, gef, r2, python, raw

Exit codes: 0 = ok, 1 = session/runtime error, 2 = usage error, 3 = internal error`;

const VALID_PROFILES = new Set<ProfileName>([
  "auto",
  "gdb",
  "lldb",
  "pwndbg",
  "gef",
  "r2",
  "python",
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
      readonly prompt?: string;
      readonly withInit: boolean;
      readonly timeoutMs?: number;
      readonly idleMs?: number;
      readonly maxLines?: number;
      readonly maxBytes?: number;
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
      readonly full: boolean;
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

interface CommonFlags {
  expect?: string;
  timeoutMs?: number;
  idleMs?: number;
  maxLines?: number;
  maxBytes?: number;
  full: boolean;
  format: OutputFormat;
}

function takeVal(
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

function parsePosInt(
  raw: string,
  flag: string,
): { readonly ok: true; readonly val: number } | { readonly ok: false; readonly error: string } {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0
    ? { ok: true, val: n }
    : { ok: false, error: `${flag} expects a positive integer, got '${raw}'` };
}

function tryConsumeCommonFlag(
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
  const intFlagMap: Record<string, "timeoutMs" | "idleMs" | "maxLines" | "maxBytes"> = {
    "--timeout": "timeoutMs",
    "--idle": "idleMs",
    ...(allowStepExtras ? { "--max-lines": "maxLines", "--max-bytes": "maxBytes" } : {}),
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

export function parsePtyArgs(argv: readonly string[], cwd: string): ParsePtyArgsResult {
  if (argv.length === 0) return { ok: true, action: { kind: "help" } };

  let socket: string | undefined;
  const rest: string[] = [];
  let dashDashIdx = -1;
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i] ?? "";
    if (tok === "--") {
      dashDashIdx = rest.length;
      rest.push(...argv.slice(i));
      break;
    }
    if (tok === "--socket") {
      const next = takeVal(argv, i, tok);
      if (!next.ok) return next;
      socket = next.val;
      i = next.nextIdx;
      continue;
    }
    rest.push(tok);
  }

  const head = rest[0] ?? "";
  const sockOpt = socket !== undefined ? { socket } : {};
  if (head === "--help" || head === "-h" || head === "help")
    return { ok: true, action: { kind: "help" } };
  if (head === "--version" || head === "-V") return { ok: true, action: { kind: "version" } };
  if (head === "--prime") return { ok: true, action: { kind: "prime" } };
  if (head === "--selftest") return { ok: true, action: { kind: "selftest" } };
  if (head === "--daemon") return { ok: true, action: { kind: "daemon", ...sockOpt } };

  const tail = rest.slice(1);
  const common: CommonFlags = { full: false, format: "default" };

  if (head === "daemon-stop" || head === "list") {
    for (let i = 0; i < tail.length; i++) {
      const tok = tail[i] ?? "";
      if (tok === "--json") common.format = "json";
      else if (tok === "--bare") common.format = "bare";
      else return { ok: false, error: `unknown option '${tok}' for ${head}` };
    }
    return { ok: true, action: { kind: head, ...sockOpt, format: common.format } };
  }

  if (head === "open") {
    let id: string | undefined;
    let profile: ProfileName = "auto";
    let prompt: string | undefined;
    let withInit = false;
    const limit = dashDashIdx >= 1 ? dashDashIdx - 1 : tail.length;
    const pos: string[] = [];

    for (let i = 0; i < limit; i++) {
      const c = tryConsumeCommonFlag(tail, i, common, true);
      if (!c.ok) return c;
      if (c.handled) {
        i = c.nextIdx;
        continue;
      }
      const tok = tail[i] ?? "";
      if (tok === "--with-init") {
        withInit = true;
      } else if (tok === "--id") {
        const v = takeVal(tail, i, tok);
        if (!v.ok) return v;
        id = v.val;
        i = v.nextIdx;
      } else if (tok === "--profile" || tok === "-p") {
        const v = takeVal(tail, i, tok);
        if (!v.ok) return v;
        if (!VALID_PROFILES.has(v.val as ProfileName)) {
          return { ok: false, error: `unknown profile '${v.val}'` };
        }
        profile = v.val as ProfileName;
        i = v.nextIdx;
      } else if (tok === "--prompt") {
        const v = takeVal(tail, i, tok);
        if (!v.ok) return v;
        prompt = v.val;
        i = v.nextIdx;
      } else if (tok.startsWith("-")) {
        return { ok: false, error: `unknown option '${tok}' for open` };
      } else {
        pos.push(...tail.slice(i, limit));
        break;
      }
    }
    const cmdArgv = dashDashIdx >= 1 ? rest.slice(dashDashIdx + 1) : pos;
    if (cmdArgv.length === 0)
      return { ok: false, error: "open requires a target command after '--'" };
    return {
      ok: true,
      action: {
        kind: "open",
        ...sockOpt,
        ...(id !== undefined ? { id } : {}),
        profile,
        argv: cmdArgv,
        cwd,
        ...(prompt !== undefined ? { prompt } : {}),
        withInit,
        ...(common.timeoutMs !== undefined ? { timeoutMs: common.timeoutMs } : {}),
        ...(common.idleMs !== undefined ? { idleMs: common.idleMs } : {}),
        ...(common.maxLines !== undefined ? { maxLines: common.maxLines } : {}),
        ...(common.maxBytes !== undefined ? { maxBytes: common.maxBytes } : {}),
        format: common.format,
      },
    };
  }

  if (head === "send" || head === "read" || head === "interrupt") {
    const pos: string[] = [];
    for (let i = 0; i < tail.length; i++) {
      const c = tryConsumeCommonFlag(tail, i, common, head !== "interrupt");
      if (!c.ok) return c;
      if (c.handled) {
        i = c.nextIdx;
        continue;
      }
      const tok = tail[i] ?? "";
      if (tok.startsWith("-")) return { ok: false, error: `unknown option '${tok}' for ${head}` };
      pos.push(tok);
    }
    const id = pos[0];
    if (id === undefined || id.length === 0) return { ok: false, error: `${head} requires <id>` };
    const timingOpts = {
      ...(common.timeoutMs !== undefined ? { timeoutMs: common.timeoutMs } : {}),
      ...(common.idleMs !== undefined ? { idleMs: common.idleMs } : {}),
    };
    if (head === "interrupt") {
      return {
        ok: true,
        action: { kind: "interrupt", ...sockOpt, id, ...timingOpts, format: common.format },
      };
    }
    const stepOpts = {
      ...timingOpts,
      ...(common.expect !== undefined ? { expect: common.expect } : {}),
      ...(common.maxLines !== undefined ? { maxLines: common.maxLines } : {}),
      ...(common.maxBytes !== undefined ? { maxBytes: common.maxBytes } : {}),
      full: common.full,
      format: common.format,
    };
    if (head === "read") {
      return { ok: true, action: { kind: "read", ...sockOpt, id, ...stepOpts } };
    }
    const command = pos.length > 1 ? pos.slice(1).join(" ") : undefined;
    return {
      ok: true,
      action: {
        kind: "send",
        ...sockOpt,
        id,
        ...(command !== undefined ? { command } : {}),
        ...stepOpts,
      },
    };
  }

  if (head === "log") {
    let startLine: number | undefined;
    let endLine: number | undefined;
    let tailCount: number | undefined;
    const pos: string[] = [];
    for (let i = 0; i < tail.length; i++) {
      const tok = tail[i] ?? "";
      if (tok === "--json") common.format = "json";
      else if (tok === "--bare") common.format = "bare";
      else if (tok === "--lines") {
        const v = takeVal(tail, i, tok);
        if (!v.ok) return v;
        const m = /^(\d+)-(\d+)$/.exec(v.val);
        if (m === null) return { ok: false, error: `--lines expects A-B range, got '${v.val}'` };
        startLine = Number(m[1]);
        endLine = Number(m[2]);
        i = v.nextIdx;
      } else if (tok === "--tail") {
        const v = takeVal(tail, i, tok);
        if (!v.ok) return v;
        const n = parsePosInt(v.val, tok);
        if (!n.ok) return n;
        tailCount = n.val;
        i = v.nextIdx;
      } else if (tok.startsWith("-")) {
        return { ok: false, error: `unknown option '${tok}' for log` };
      } else {
        pos.push(tok);
      }
    }
    const id = pos[0];
    if (id === undefined) return { ok: false, error: "log requires <id>" };
    return {
      ok: true,
      action: {
        kind: "log",
        ...sockOpt,
        id,
        ...(startLine !== undefined ? { startLine } : {}),
        ...(endLine !== undefined ? { endLine } : {}),
        ...(tailCount !== undefined ? { tail: tailCount } : {}),
        format: common.format,
      },
    };
  }

  if (head === "repro" || head === "status" || head === "close") {
    let all = false;
    const pos: string[] = [];
    for (const tok of tail) {
      if (tok === "--json") common.format = "json";
      else if (tok === "--bare" && head !== "repro" && head !== "close") common.format = "bare";
      else if (tok === "--all" && head === "close") all = true;
      else if (tok.startsWith("-"))
        return { ok: false, error: `unknown option '${tok}' for ${head}` };
      else pos.push(tok);
    }
    const id = pos[0];
    if (head === "close") {
      if (!all && id === undefined) return { ok: false, error: "close requires <id> or --all" };
      return {
        ok: true,
        action: {
          kind: "close",
          ...sockOpt,
          ...(id !== undefined ? { id } : {}),
          all,
          format: common.format,
        },
      };
    }
    if (id === undefined) return { ok: false, error: `${head} requires <id>` };
    return { ok: true, action: { kind: head, ...sockOpt, id, format: common.format } };
  }

  return { ok: false, error: `unknown command '${head}'` };
}
