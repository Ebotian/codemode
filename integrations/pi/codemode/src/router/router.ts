import path from "node:path";
import {
  formatShellCommand,
  hasBatchGdbFlags,
  hasInfoOrBatchTuiFlag,
  hasPythonInteractiveFlag,
  hasPythonPdbModule,
  splitTopLevelShellSegments,
  unwrapContainerExec,
} from "./shell-parse.ts";

export type RouteDecision =
  | {
      readonly blocked: true;
      readonly code: "ROUTE_PTY" | "ROUTE_BASH";
      readonly reason: string;
      readonly fix: string;
    }
  | {
      readonly hint: true;
      readonly code: "ROUTE_BATCH";
      readonly reason: string;
      readonly fix: string;
    };

export function formatRouteJsonl(decision: RouteDecision): string {
  return JSON.stringify(decision);
}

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
const PTY_SPAWN_RE = /\b(?:pty\.openpty|pty\.spawn|pexpect\.spawn)\b/;
const PROMPT_DRIVEN_PROFILES = new Set(["gdb", "lldb", "pwndbg", "gef", "r2", "python"]);

function isPythonBin(lower: string): boolean {
  return lower === "python" || lower === "python3" || /^python3?\.\d+$/.test(lower);
}

export function checkBashShouldUsePty(command: string): RouteDecision | null {
  const trimmed = command.trim();
  if (!trimmed) return null;

  for (const seg of splitTopLevelShellSegments(trimmed)) {
    const { tokens, hasFeed } = seg;
    const cmd = path.posix.basename(tokens[0] ?? "");
    const lower = cmd.toLowerCase();

    if (
      (isPythonBin(lower) ||
        ((lower === "bash" || lower === "sh") && /\bpython3?\b/.test(seg.raw))) &&
      !/\bpytest\b/.test(seg.raw) &&
      (PTY_SPAWN_RE.test(seg.raw) ||
        (seg.heredocBody !== undefined && PTY_SPAWN_RE.test(seg.heredocBody)))
    ) {
      return {
        blocked: true,
        code: "ROUTE_PTY",
        reason:
          "use tools.cm_pty instead of ad-hoc pty/pexpect scripts in bash for interactive sessions",
        fix: "const r = await tools.cm_pty({ action: 'open', id: 'sess', profile: 'raw', argv: ['sh'] }); return r.output;",
      };
    }

    if (INTERACTIVE_TUIS.has(lower)) {
      if (hasInfoOrBatchTuiFlag(lower, tokens)) {
        continue;
      }
      if ((lower === "less" || lower === "more") && hasFeed) {
        continue;
      }
      return {
        blocked: true,
        code: "ROUTE_PTY",
        reason: `open 2D TUI '${cmd}' in tools.cm_pty instead of bash`,
        fix: `const r = await tools.cm_pty({ action: 'open', id: 'tui', profile: 'tui', argv: ['${cmd}'] }); return r.output;`,
      };
    }

    if (lower === "top" && !tokens.includes("-b") && !tokens.includes("-l")) {
      if (hasInfoOrBatchTuiFlag(lower, tokens)) {
        continue;
      }
      return {
        blocked: true,
        code: "ROUTE_PTY",
        reason: "open interactive 'top' in tools.cm_pty (or pass -b batch flag in bash)",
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
        blocked: true,
        code: "ROUTE_PTY",
        reason: `do not launch interactive '${cmd}' inside bash; use tools.cm_pty for persistent debugger state`,
        fix: `const r = await tools.cm_pty({ action: 'open', id: 'dbg', profile: 'gdb', argv: ['${cmd}', '<target>'] }); return r.output;`,
      };
    }

    if (
      (lower === "python" || lower === "python3") &&
      !hasFeed &&
      (tokens.length === 1 || hasPythonInteractiveFlag(tokens))
    ) {
      return {
        blocked: true,
        code: "ROUTE_PTY",
        reason: "open interactive Python REPL in tools.cm_pty instead of hanging bash",
        fix: "const r = await tools.cm_pty({ action: 'open', id: 'py', profile: 'python', argv: ['python3'] }); return r.output;",
      };
    }

    if ((lower === "python" || lower === "python3") && hasPythonPdbModule(tokens) && !hasFeed) {
      return {
        blocked: true,
        code: "ROUTE_PTY",
        reason: "open interactive pdb in tools.cm_pty instead of bash",
        fix: "const r = await tools.cm_pty({ action: 'open', id: 'pdb', profile: 'python', prompt: '\\\\(Pdb\\\\)\\\\s*$', argv: ['python3', '-m', 'pdb', '<script>'] }); return r.output;",
      };
    }
  }

  return null;
}

export function checkPtyShouldUseBash(
  rawArgv: string[],
  requestedProfile?: string,
): RouteDecision | null {
  const argv = unwrapContainerExec(rawArgv);
  if (argv.length === 0) return null;

  const cmd = path.posix.basename(argv[0] ?? "");
  const lower = cmd.toLowerCase();

  if (ONESHOT_STATIC_TOOLS.has(lower)) {
    return {
      blocked: true,
      code: "ROUTE_BASH",
      reason: `do not open cm_pty for one-shot static command '${cmd}'; run it via tools.bash`,
      fix: `const r = await tools.bash({ command: ${JSON.stringify(formatShellCommand(argv))} }); return r.output;`,
    };
  }

  if (INTERACTIVE_DEBUGGERS.has(lower) && hasBatchGdbFlags(argv)) {
    return {
      blocked: true,
      code: "ROUTE_BASH",
      reason: `run non-interactive '${cmd} -batch' via tools.bash, or drop -batch to keep a persistent cm_pty debugger`,
      fix: `const r = await tools.bash({ command: ${JSON.stringify(formatShellCommand(argv))} }); return r.output;`,
    };
  }

  if ((lower === "r2" || lower === "radare2") && argv.includes("-c") && argv.includes("-q")) {
    return {
      blocked: true,
      code: "ROUTE_BASH",
      reason: "run non-interactive one-shot radare2 (-q -c) via tools.bash instead of cm_pty",
      fix: `const r = await tools.bash({ command: ${JSON.stringify(formatShellCommand(argv))} }); return r.output;`,
    };
  }

  if (lower === "python" || lower === "python3" || lower === "node") {
    const hasInteractiveFlag = hasPythonInteractiveFlag(argv);
    const isPdbModule = hasPythonPdbModule(argv);
    const hasEvalFlag = argv.includes("-c") || argv.includes("-e");
    const hasScriptPositional = argv.slice(1).some((t, idx) => {
      if (t.startsWith("-")) return false;
      const prev = argv[idx] ?? "";
      return prev !== "-m";
    });
    if (
      requestedProfile !== "raw" &&
      !hasInteractiveFlag &&
      !isPdbModule &&
      (hasEvalFlag || hasScriptPositional)
    ) {
      return {
        blocked: true,
        code: "ROUTE_BASH",
        reason: `run file-backed or -c/-e ${cmd} script via tools.bash; reserve cm_pty python profile for bare interactive REPL or pdb (or pass profile: 'raw' for a persistent interactive/server process)`,
        fix: `const r = await tools.bash({ command: ${JSON.stringify(formatShellCommand(argv))} }); return r.output;`,
      };
    }
  }

  if (lower === "sqlite3") {
    const positionals = argv.slice(1).filter((t) => !t.startsWith("-"));
    if (positionals.length >= 2) {
      return {
        blocked: true,
        code: "ROUTE_BASH",
        reason: "run one-shot sqlite3 SQL query via tools.bash instead of cm_pty",
        fix: `const r = await tools.bash({ command: ${JSON.stringify(formatShellCommand(argv))} }); return r.output;`,
      };
    }
  }

  return null;
}

function isBatchDebuggerCommand(command: string): boolean {
  for (const seg of splitTopLevelShellSegments(command)) {
    const cmd = path.posix.basename(seg.tokens[0] ?? "").toLowerCase();
    if (cmd !== "gdb" && cmd !== "lldb") continue;
    if (hasBatchGdbFlags(seg.tokens) || seg.hasFeed) {
      return true;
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
        hint: true,
        code: "ROUTE_BATCH",
        reason: `repeated batch gdb invocations (${this.gdbBatchCount}) without a persistent session; prefer cm_pty (profile 'gdb') so state persists across turns`,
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

  tryShortCircuitRead(
    id: string,
    expect?: string,
    hasExplicitWait = false,
  ): PtyStepSnapshot | null {
    if (hasExplicitWait) return null;
    const cached = this.lastById.get(id);
    if (cached === undefined) return null;
    if (cached.profile === undefined || !PROMPT_DRIVEN_PROFILES.has(cached.profile)) {
      return null;
    }
    const hasExpect = typeof expect === "string" && expect.length > 0;
    const condA = hasExpect && cached.output.includes(expect);
    const condB = cached.state === "ready" && (!hasExpect || this.isPromptExpect(expect));
    if (!condA && !condB) {
      return null;
    }
    this.lastById.delete(id);
    return cached;
  }

  tryShortCircuitReadStructured(
    id: string,
    expect?: string,
    hasExplicitWait = false,
  ): Record<string, unknown> | null {
    const hit = this.tryShortCircuitRead(id, expect, hasExplicitWait);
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
    if ((action === "read" || action === "interrupt") && typeof params.id === "string") {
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
