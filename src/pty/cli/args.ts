import type { ProfileName } from "../protocol.ts";
import {
  type CommonFlags,
  type ParsePtyArgsResult,
  parseLineRange,
  parsePosInt,
  takeVal,
  tryConsumeCommonFlag,
  VALID_PROFILES,
} from "./args-helpers.ts";

export type { ParsedPtyAction, ParsePtyArgsResult } from "./args-helpers.ts";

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
  if (head === "--prime" || head === "prime") return { ok: true, action: { kind: "prime" } };
  if (head === "--selftest") return { ok: true, action: { kind: "selftest" } };
  if (head === "--daemon") return { ok: true, action: { kind: "daemon", ...sockOpt } };

  const tail = rest.slice(1);
  const common: CommonFlags = { full: false, format: "default" };

  if (head === "daemon-stop" || head === "list") {
    for (const tok of tail) {
      if (tok === "--json") common.format = "json";
      else if (tok === "--bare") common.format = "bare";
      else return { ok: false, error: `unknown option '${tok}' for ${head}` };
    }
    return { ok: true, action: { kind: head, ...sockOpt, format: common.format } };
  }

  if (head === "open") {
    let id: string | undefined;
    let profile: ProfileName = "auto";
    let cols: number | undefined;
    let rows: number | undefined;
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
      } else if (tok === "--cols") {
        const v = takeVal(tail, i, tok);
        if (!v.ok) return v;
        const n = parsePosInt(v.val, tok);
        if (!n.ok) return n;
        cols = n.val;
        i = v.nextIdx;
      } else if (tok === "--rows") {
        const v = takeVal(tail, i, tok);
        if (!v.ok) return v;
        const n = parsePosInt(v.val, tok);
        if (!n.ok) return n;
        rows = n.val;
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
        ...(cols !== undefined ? { cols } : {}),
        ...(rows !== undefined ? { rows } : {}),
        ...(prompt !== undefined ? { prompt } : {}),
        withInit,
        ...(common.timeoutMs !== undefined ? { timeoutMs: common.timeoutMs } : {}),
        ...(common.idleMs !== undefined ? { idleMs: common.idleMs } : {}),
        ...(common.maxLines !== undefined ? { maxLines: common.maxLines } : {}),
        ...(common.maxBytes !== undefined ? { maxBytes: common.maxBytes } : {}),
        ...(common.focusPane !== undefined ? { focusPane: common.focusPane } : {}),
        format: common.format,
      },
    };
  }

  if (head === "send" || head === "key" || head === "read" || head === "interrupt") {
    const pos: string[] = [];
    for (let i = 0; i < tail.length; i++) {
      const c = tryConsumeCommonFlag(tail, i, common, head !== "interrupt");
      if (!c.ok) return c;
      if (c.handled) {
        i = c.nextIdx;
        continue;
      }
      const tok = tail[i] ?? "";
      if (tok.startsWith("-") && head !== "key") {
        return { ok: false, error: `unknown option '${tok}' for ${head}` };
      }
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
      ...(common.focusPane !== undefined ? { focusPane: common.focusPane } : {}),
      full: common.full,
      format: common.format,
    };
    if (head === "read") return { ok: true, action: { kind: "read", ...sockOpt, id, ...stepOpts } };
    if (head === "key") {
      const keys = pos.slice(1);
      if (keys.length === 0) return { ok: false, error: "key requires at least one key token" };
      return { ok: true, action: { kind: "key", ...sockOpt, id, keys, ...stepOpts } };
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

  if (head === "screen") {
    let pane: number | undefined;
    let startLine: number | undefined;
    let endLine: number | undefined;
    let rawGrid = false;
    const pos: string[] = [];
    for (let i = 0; i < tail.length; i++) {
      const tok = tail[i] ?? "";
      if (tok === "--json") common.format = "json";
      else if (tok === "--bare") common.format = "bare";
      else if (tok === "--full") common.full = true;
      else if (tok === "--raw-grid") rawGrid = true;
      else if (tok === "--pane") {
        const v = takeVal(tail, i, tok);
        if (!v.ok) return v;
        const n = parsePosInt(v.val, tok);
        if (!n.ok) return n;
        pane = n.val;
        i = v.nextIdx;
      } else if (tok === "--lines") {
        const v = takeVal(tail, i, tok);
        if (!v.ok) return v;
        const r = parseLineRange(v.val);
        if (!r.ok) return r;
        startLine = r.start;
        endLine = r.end;
        i = v.nextIdx;
      } else if (tok.startsWith("-"))
        return { ok: false, error: `unknown option '${tok}' for screen` };
      else pos.push(tok);
    }
    const id = pos[0];
    if (id === undefined) return { ok: false, error: "screen requires <id>" };
    return {
      ok: true,
      action: {
        kind: "screen",
        ...sockOpt,
        id,
        ...(pane !== undefined ? { pane } : {}),
        ...(startLine !== undefined ? { startLine } : {}),
        ...(endLine !== undefined ? { endLine } : {}),
        full: common.full,
        rawGrid,
        format: common.format,
      },
    };
  }

  if (head === "resize") {
    const pos: string[] = [];
    for (const tok of tail) {
      if (tok === "--json") common.format = "json";
      else if (tok.startsWith("-"))
        return { ok: false, error: `unknown option '${tok}' for resize` };
      else pos.push(tok);
    }
    const id = pos[0];
    const cRaw = pos[1];
    const rRaw = pos[2];
    if (id === undefined || cRaw === undefined || rRaw === undefined) {
      return { ok: false, error: "resize requires <id> <cols> <rows>" };
    }
    const cols = parsePosInt(cRaw, "cols");
    if (!cols.ok) return cols;
    const rows = parsePosInt(rRaw, "rows");
    if (!rows.ok) return rows;
    return {
      ok: true,
      action: {
        kind: "resize",
        ...sockOpt,
        id,
        cols: cols.val,
        rows: rows.val,
        format: common.format,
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
        const r = parseLineRange(v.val);
        if (!r.ok) return r;
        startLine = r.start;
        endLine = r.end;
        i = v.nextIdx;
      } else if (tok === "--tail") {
        const v = takeVal(tail, i, tok);
        if (!v.ok) return v;
        const n = parsePosInt(v.val, tok);
        if (!n.ok) return n;
        tailCount = n.val;
        i = v.nextIdx;
      } else if (tok.startsWith("-"))
        return { ok: false, error: `unknown option '${tok}' for log` };
      else pos.push(tok);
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
