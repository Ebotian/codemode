import path from "node:path";

export interface RouteDecision {
  kind: "route";
  level: "MUST" | "SHOULD";
  code: "ROUTE_PTY" | "ROUTE_BASH" | "ROUTE_BATCH";
  rule: string;
  fix: string;
}

export function formatRouteJsonl(decision: RouteDecision): string {
  return JSON.stringify(decision);
}

function quotePosixArg(arg: string): string {
  if (arg.length > 0 && /^[A-Za-z0-9_./:@+-]+$/.test(arg)) {
    return arg;
  }
  return `'${arg.replace(/'/g, "'\\''")}'`;
}

function formatShellCommand(argv: readonly string[]): string {
  return argv.map(quotePosixArg).join(" ");
}

const CONTAINER_ENGINES = new Set(["docker", "podman", "nerdctl"]);
const CONTAINER_VALUE_FLAGS = new Set(
  "-u --user -w --workdir -e --env --env-file --detach-keys".split(" "),
);

const ONESHOT_STATIC_TOOLS = new Set(
  [
    "strings objdump readelf nm file checksec ropgadget ropper one_gadget",
    "ls cat head tail grep rg fd find xxd hexdump od curl xh jq base64",
    "tar unzip chmod cp mv rm mkdir pwd which env id uname",
  ]
    .join(" ")
    .split(" "),
);

const INTERACTIVE_TUIS = new Set(
  "htop btop glances ncdu less more tracexec vim nvim nano".split(" "),
);

const INTERACTIVE_DEBUGGERS = new Set(["gdb", "lldb", "pdb", "pwndbg", "gef"]);

function unwrapContainerExec(argv: string[]): string[] {
  if (argv.length < 3) return argv;
  const bin = path.posix.basename(argv[0] ?? "");
  if (!CONTAINER_ENGINES.has(bin) || argv[1] !== "exec") {
    return argv;
  }
  let i = 2;
  while (i < argv.length) {
    const tok = argv[i] ?? "";
    if (!tok.startsWith("-")) {
      return i + 1 < argv.length ? argv.slice(i + 1) : argv;
    }
    if (CONTAINER_VALUE_FLAGS.has(tok)) {
      i += 2;
      continue;
    }
    i += 1;
  }
  return argv;
}

function splitSimpleTokens(segment: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i] ?? "";
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur.length > 0) {
        out.push(cur);
        cur = "";
      }
      continue;
    }
    cur += ch;
  }
  if (cur.length > 0) out.push(cur);
  return out;
}

const TIMEOUT_VALUE_FLAGS = new Set(["-k", "-s", "--signal", "--kill-after"]);
const STDBUF_VALUE_FLAGS = new Set(["-i", "--input", "-o", "--output", "-e", "--error"]);

function stripLeadingEnv(tokens: string[]): string[] {
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i] ?? "";
    if (t === "env" || t === "nohup" || t === "setsid") {
      i += 1;
      continue;
    }
    if (t === "nice") {
      i += 1;
      if (tokens[i] === "-n" && i + 1 < tokens.length) i += 2;
      continue;
    }
    if (t === "stdbuf") {
      i += 1;
      while (i < tokens.length && (tokens[i] ?? "").startsWith("-")) {
        const flag = tokens[i] ?? "";
        i += STDBUF_VALUE_FLAGS.has(flag) ? 2 : 1;
      }
      continue;
    }
    if (t === "timeout") {
      i += 1;
      while (i < tokens.length && (tokens[i] ?? "").startsWith("-")) {
        const flag = tokens[i] ?? "";
        i += TIMEOUT_VALUE_FLAGS.has(flag) ? 2 : 1;
      }
      if (i < tokens.length) i += 1; // skip duration token
      continue;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) {
      i += 1;
      continue;
    }
    break;
  }
  return tokens.slice(i);
}

function hasBatchGdbFlags(tokens: string[]): boolean {
  return tokens.some(
    (t) =>
      t === "-batch" ||
      t === "--batch" ||
      t === "--batch-silent" ||
      t === "-batch-silent" ||
      (t === "-nx" && tokens.includes("-batch")),
  );
}

export function checkBashShouldUsePty(command: string): RouteDecision | null {
  const trimmed = command.trim();
  if (!trimmed) return null;

  if (
    /\b(?:pty\.openpty|pty\.spawn|pexpect\.spawn)\b/.test(trimmed) &&
    !/\bpytest\b/.test(trimmed)
  ) {
    return {
      kind: "route",
      level: "MUST",
      code: "ROUTE_PTY",
      rule: "MUST use tools.cm_pty instead of ad-hoc pty/pexpect scripts in bash for interactive sessions.",
      fix: "const r = await tools.cm_pty({ action: 'open', id: 'sess', profile: 'raw', argv: ['sh'] }); return r.output;",
    };
  }

  const segments = trimmed.split(/&&|\|\||;|\n/);
  for (const rawSeg of segments) {
    const seg = rawSeg.trim();
    if (!seg || seg.startsWith("#")) continue;
    const hasFeed = /\||</.test(seg);
    const tokens = stripLeadingEnv(splitSimpleTokens(seg));
    if (tokens.length === 0) continue;

    const cmd = path.posix.basename(tokens[0] ?? "");
    const lower = cmd.toLowerCase();

    if (INTERACTIVE_TUIS.has(lower)) {
      return {
        kind: "route",
        level: "MUST",
        code: "ROUTE_PTY",
        rule: `MUST open 2D TUI '${cmd}' in tools.cm_pty instead of bash.`,
        fix: `const r = await tools.cm_pty({ action: 'open', id: 'tui', profile: 'tui', argv: ['${cmd}'] }); return r.output;`,
      };
    }

    if (lower === "top" && !tokens.includes("-b") && !tokens.includes("-l")) {
      return {
        kind: "route",
        level: "MUST",
        code: "ROUTE_PTY",
        rule: "MUST open interactive 'top' in tools.cm_pty (or pass -b batch flag in bash).",
        fix: "const r = await tools.cm_pty({ action: 'open', id: 'top', profile: 'tui', argv: ['top'] }); return r.output;",
      };
    }

    if (
      INTERACTIVE_DEBUGGERS.has(lower) &&
      !hasBatchGdbFlags(tokens) &&
      !hasFeed &&
      !tokens.includes("--version") &&
      !tokens.includes("-v") &&
      !tokens.includes("--help") &&
      !tokens.includes("-h")
    ) {
      return {
        kind: "route",
        level: "MUST",
        code: "ROUTE_PTY",
        rule: `MUST NOT launch interactive '${cmd}' inside bash; use tools.cm_pty for persistent debugger state.`,
        fix: `const r = await tools.cm_pty({ action: 'open', id: 'dbg', profile: 'gdb', argv: ['${cmd}', '<target>'] }); return r.output;`,
      };
    }

    if (
      (lower === "python" || lower === "python3") &&
      !hasFeed &&
      (tokens.length === 1 || tokens.includes("-i"))
    ) {
      return {
        kind: "route",
        level: "MUST",
        code: "ROUTE_PTY",
        rule: "MUST open interactive Python REPL in tools.cm_pty instead of hanging bash.",
        fix: "const r = await tools.cm_pty({ action: 'open', id: 'py', profile: 'python', argv: ['python3'] }); return r.output;",
      };
    }

    if (
      (lower === "python" || lower === "python3") &&
      tokens.some((t, idx) => t === "-m" && tokens[idx + 1] === "pdb") &&
      !hasFeed
    ) {
      return {
        kind: "route",
        level: "MUST",
        code: "ROUTE_PTY",
        rule: "MUST open interactive pdb in tools.cm_pty instead of bash.",
        fix: "const r = await tools.cm_pty({ action: 'open', id: 'pdb', profile: 'python', prompt: '\\\\(Pdb\\\\)\\\\s*$', argv: ['python3', '-m', 'pdb', '<script>'] }); return r.output;",
      };
    }
  }

  return null;
}

export function checkPtyShouldUseBash(rawArgv: string[]): RouteDecision | null {
  const argv = unwrapContainerExec(rawArgv);
  if (argv.length === 0) return null;

  const cmd = path.posix.basename(argv[0] ?? "");
  const lower = cmd.toLowerCase();

  if (ONESHOT_STATIC_TOOLS.has(lower)) {
    return {
      kind: "route",
      level: "MUST",
      code: "ROUTE_BASH",
      rule: `MUST NOT open cm_pty for one-shot static command '${cmd}'; run it via tools.bash.`,
      fix: `const r = await tools.bash({ command: ${JSON.stringify(formatShellCommand(argv))} }); return r.output;`,
    };
  }

  if (INTERACTIVE_DEBUGGERS.has(lower) && hasBatchGdbFlags(argv)) {
    return {
      kind: "route",
      level: "MUST",
      code: "ROUTE_BASH",
      rule: `MUST run non-interactive '${cmd} -batch' via tools.bash, or drop -batch to keep a persistent cm_pty debugger.`,
      fix: `const r = await tools.bash({ command: ${JSON.stringify(formatShellCommand(argv))} }); return r.output;`,
    };
  }

  if ((lower === "r2" || lower === "radare2") && argv.includes("-c") && argv.includes("-q")) {
    return {
      kind: "route",
      level: "MUST",
      code: "ROUTE_BASH",
      rule: "MUST run non-interactive one-shot radare2 (-q -c) via tools.bash instead of cm_pty.",
      fix: `const r = await tools.bash({ command: ${JSON.stringify(formatShellCommand(argv))} }); return r.output;`,
    };
  }

  if (lower === "python" || lower === "python3" || lower === "node") {
    const hasInteractiveFlag = argv.includes("-i");
    const isPdbModule = argv.some((t, idx) => t === "-m" && argv[idx + 1] === "pdb");
    const hasEvalFlag = argv.includes("-c") || argv.includes("-e");
    const hasScriptPositional = argv.slice(1).some((t, idx) => {
      if (t.startsWith("-")) return false;
      const prev = argv[idx] ?? "";
      return prev !== "-m";
    });
    if (!hasInteractiveFlag && !isPdbModule && (hasEvalFlag || hasScriptPositional)) {
      return {
        kind: "route",
        level: "MUST",
        code: "ROUTE_BASH",
        rule: `MUST run file-backed or -c/-e ${cmd} script via tools.bash; reserve cm_pty python profile for bare interactive REPL or pdb.`,
        fix: `const r = await tools.bash({ command: ${JSON.stringify(formatShellCommand(argv))} }); return r.output;`,
      };
    }
  }

  if (lower === "sqlite3") {
    const positionals = argv.slice(1).filter((t) => !t.startsWith("-"));
    if (positionals.length >= 2) {
      return {
        kind: "route",
        level: "MUST",
        code: "ROUTE_BASH",
        rule: "MUST run one-shot sqlite3 SQL query via tools.bash instead of cm_pty.",
        fix: `const r = await tools.bash({ command: ${JSON.stringify(formatShellCommand(argv))} }); return r.output;`,
      };
    }
  }

  return null;
}

function isBatchDebuggerCommand(command: string): boolean {
  const segments = command.split(/&&|\|\||;|\n/);
  for (const rawSeg of segments) {
    const seg = rawSeg.trim();
    if (!seg || seg.startsWith("#")) continue;
    const stages = seg.split("|");
    for (let stageIdx = 0; stageIdx < stages.length; stageIdx += 1) {
      const stage = (stages[stageIdx] ?? "").trim();
      if (!stage) continue;
      const tokens = stripLeadingEnv(splitSimpleTokens(stage));
      if (tokens.length === 0) continue;
      const cmd = path.posix.basename(tokens[0] ?? "").toLowerCase();
      if (cmd !== "gdb" && cmd !== "lldb") continue;
      if (hasBatchGdbFlags(tokens) || stageIdx > 0 || /</.test(stage)) {
        return true;
      }
    }
  }
  return false;
}

export class SessionToolRouter {
  private ptyOpened = false;
  private gdbBatchCount = 0;
  private readonly pendingBashById = new Map<string, string>();

  reset(): void {
    this.ptyOpened = false;
    this.gdbBatchCount = 0;
    this.pendingBashById.clear();
  }

  notePtyOpen(): void {
    this.ptyOpened = true;
  }

  rememberBashCall(toolCallId: string | undefined, command: string): void {
    if (toolCallId) {
      this.pendingBashById.set(toolCallId, command);
    }
  }

  takeBashResultHint(
    toolCallId: string | undefined,
    commandOverride?: string,
  ): RouteDecision | null {
    const command =
      commandOverride ?? (toolCallId ? this.pendingBashById.get(toolCallId) : undefined);
    if (toolCallId) {
      this.pendingBashById.delete(toolCallId);
    }
    if (!command || !isBatchDebuggerCommand(command)) return null;

    this.gdbBatchCount += 1;
    const shouldEmit =
      this.gdbBatchCount === 2 || (this.gdbBatchCount > 2 && (this.gdbBatchCount - 2) % 4 === 0);
    if (shouldEmit && !this.ptyOpened) {
      return {
        kind: "route",
        level: "SHOULD",
        code: "ROUTE_BATCH",
        rule: `Repeated batch gdb invocations (${this.gdbBatchCount}) without a persistent session; SHOULD use cm_pty (profile 'gdb') so state persists across turns without respawning gdb.`,
        fix: "await tools.cm_pty({ action: 'open', id: 'gdb', profile: 'gdb', argv: ['gdb', '<target>'] }); const r = await tools.cm_pty({ action: 'send', id: 'gdb', command: 'info functions' }); return r.output;",
      };
    }
    return null;
  }
}

export interface PtyStepSnapshot {
  readonly action: string;
  readonly state: string;
  readonly output: string;
  readonly profile?: string;
  readonly seq?: number;
}

export function buildShortCircuitReadStructured(
  id: string,
  hit: PtyStepSnapshot,
): Record<string, unknown> {
  return {
    ok: true,
    action: "read",
    id,
    ...(hit.profile !== undefined ? { profile: hit.profile } : {}),
    ...(hit.seq !== undefined ? { seq: hit.seq } : {}),
    state: hit.state,
    elapsedMs: 0,
    timedOut: false,
    output: hit.output,
    fix: "Prior open/send/key already settled and returned this output in r.output; omit redundant read().",
  };
}

export class PtyStepCache {
  private readonly lastById = new Map<string, PtyStepSnapshot>();

  record(id: string, snap: PtyStepSnapshot): void {
    if (snap.action === "open" || snap.action === "send" || snap.action === "key") {
      this.lastById.set(id, snap);
    }
  }

  clear(id?: string): void {
    if (id !== undefined && id.length > 0) {
      this.lastById.delete(id);
    } else {
      this.lastById.clear();
    }
  }

  private isPromptExpect(expect: string): boolean {
    const trimmed = expect.trim();
    if (trimmed.includes("<<CM_PTY_")) return true;
    return /^(?:\(gdb\)|\(lldb\)|\(pdb\)|>>>|\.\.\.|sqlite>|pwndbg>|gef>|[$#>])$/i.test(trimmed);
  }

  tryShortCircuitRead(id: string, expect?: string): PtyStepSnapshot | null {
    const cached = this.lastById.get(id);
    if (cached === undefined) return null;
    const hasExpect = typeof expect === "string" && expect.length > 0;
    const condA = hasExpect && cached.output.includes(expect);
    const condB = cached.state === "ready" && (!hasExpect || this.isPromptExpect(expect));
    if (!condA && !condB) {
      return null;
    }
    this.lastById.delete(id);
    return cached;
  }

  tryShortCircuitReadStructured(id: string, expect?: string): Record<string, unknown> | null {
    const hit = this.tryShortCircuitRead(id, expect);
    return hit === null ? null : buildShortCircuitReadStructured(id, hit);
  }

  syncAfterStep(
    action: string,
    params: { readonly id?: string; readonly all?: boolean },
    structured: Record<string, unknown>,
  ): void {
    if (action === "close") {
      this.clear(params.all === true ? undefined : params.id);
      return;
    }
    if (action === "read" && typeof params.id === "string") {
      this.clear(params.id);
      return;
    }
    if (
      (action === "open" || action === "send" || action === "key") &&
      typeof structured.id === "string"
    ) {
      this.record(structured.id, {
        action,
        state: typeof structured.state === "string" ? structured.state : "",
        output: typeof structured.output === "string" ? structured.output : "",
        ...(typeof structured.profile === "string" ? { profile: structured.profile } : {}),
        ...(typeof structured.seq === "number" ? { seq: structured.seq } : {}),
      });
    }
  }
}
