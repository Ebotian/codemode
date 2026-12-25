import path from "node:path";
import type { ProfileName, ResolvedProfileName } from "./protocol.ts";

export interface ResolvedProfile {
  readonly name: ResolvedProfileName;
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly promptRegex: RegExp | null;
  readonly defaultOpenTimeoutMs: number;
  readonly defaultSendTimeoutMs: number;
  readonly idleSettleMs: number;
  readonly diffDebugger: boolean;
  readonly initStripPatterns?: readonly RegExp[];
  readonly isTui?: boolean;
}

const TUI_BINARIES = new Set([
  "top",
  "htop",
  "btop",
  "atop",
  "iotop",
  "nvtop",
  "glances",
  "ncdu",
  "csysdig",
  "iftop",
  "nethogs",
  "termshark",
  "mtr",
  "vim",
  "nvim",
  "less",
  "fzf",
]);

export interface ProfileResolveOptions {
  readonly prompt?: string;
  readonly withInit?: boolean;
}

const GDB_SENTINEL = "<<CM_PTY_GDB>> ";
const LLDB_SENTINEL = "<<CM_PTY_LLDB>> ";

const PYTHON_VALUE_FLAGS = new Set(["-W", "-X", "--check-hash-based-pycs"]);
const R2_VALUE_FLAGS = new Set([
  "-e",
  "-c",
  "-i",
  "-s",
  "-b",
  "-a",
  "-k",
  "-p",
  "-P",
  "-m",
  "-B",
  "-F",
  "-I",
  "-l",
  "-o",
  "-H",
]);

function isInteractivePythonArgv(rawArgv: readonly string[]): boolean {
  let sawInteractive = false;
  for (let i = 1; i < rawArgv.length; i++) {
    const tok = rawArgv[i] ?? "";
    if (PYTHON_VALUE_FLAGS.has(tok)) {
      i++;
      continue;
    }
    if (
      tok.startsWith("-W") ||
      tok.startsWith("-X") ||
      tok.startsWith("--check-hash-based-pycs=")
    ) {
      continue;
    }
    if (tok === "-m") {
      return sawInteractive || rawArgv[i + 1] === "pdb";
    }
    if (tok === "-c" || tok === "--" || tok === "-") {
      return sawInteractive;
    }
    if (tok.startsWith("-")) {
      if (tok === "-i" || (/^-[A-Za-z]+$/.test(tok) && tok.includes("i"))) {
        sawInteractive = true;
      }
      continue;
    }
    return sawInteractive;
  }
  return true;
}

function stripR2QuietFlags(rest: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const tok = rest[i] ?? "";
    if (tok === "--") {
      out.push(...rest.slice(i));
      break;
    }
    if (R2_VALUE_FLAGS.has(tok)) {
      out.push(tok);
      if (i + 1 < rest.length) {
        out.push(rest[++i] ?? "");
      }
      continue;
    }
    if (tok === "-q" || tok === "-qq" || tok === "-q0" || tok === "-Q" || tok === "--quiet") {
      continue;
    }
    if (/^-[A-Za-z]+$/.test(tok) && (tok.includes("q") || tok.includes("Q"))) {
      const stripped = tok.slice(1).replace(/[qQ]/g, "");
      if (stripped.length > 0) out.push(`-${stripped}`);
      continue;
    }
    out.push(tok);
  }
  return out;
}

export function detectAutoProfile(rawArgv: readonly string[]): ResolvedProfileName {
  const cmd = rawArgv[0] ?? "";
  const base = path.basename(cmd);
  if (TUI_BINARIES.has(base)) {
    return "tui";
  }
  if (base === "tracexec" && rawArgv[1] === "tui") {
    return "tui";
  }
  if (base === "pwndbg" || base === "pwndbg-lldb") {
    return "pwndbg";
  }
  if (base === "gdb" || base === "gdb-multiarch") {
    if (rawArgv.some((arg) => arg === "-tui" || arg === "--tui")) {
      return "tui";
    }
    if (rawArgv.some((arg) => arg.includes("gef.py"))) {
      return "gef";
    }
    return "gdb";
  }
  if (base === "gef") {
    return "gef";
  }
  if (base === "lldb") {
    return "lldb";
  }
  if (base === "r2" || base === "radare2" || base === "rizin") {
    return "r2";
  }
  if (base === "python" || base === "python3" || /^python3?\.\d+$/.test(base)) {
    return isInteractivePythonArgv(rawArgv) ? "python" : "raw";
  }
  if (base === "rr" && rawArgv[1] === "replay") {
    return "gdb";
  }
  return "raw";
}

function buildCustomPromptRegex(pattern: string): RegExp {
  return new RegExp(pattern, "m");
}

const SENTINEL_DEFAULTS: Readonly<Record<string, readonly string[]>> = {
  gdb: ["(gdb)", "(gdb) ", "gdb>"],
  lldb: ["(lldb)", "(lldb) "],
};

export function resolveExpectRegex(
  profile: ResolvedProfile,
  expectPattern: string | undefined,
): RegExp | null {
  if (expectPattern === undefined || expectPattern.length === 0) return profile.promptRegex;
  const custom = buildCustomPromptRegex(expectPattern);
  const defaults = SENTINEL_DEFAULTS[profile.name];
  if (profile.promptRegex !== null && defaults?.some((sample) => custom.test(sample))) {
    return new RegExp(`(?:${custom.source})|(?:${profile.promptRegex.source})`, "m");
  }
  return custom;
}

const CONTAINER_EXEC_BINS = new Set(["docker", "podman", "nerdctl"]);
const EXEC_VALUE_FLAGS = new Set([
  "-u",
  "--user",
  "-w",
  "--workdir",
  "-e",
  "--env",
  "--env-file",
  "--detach-keys",
]);

export interface ContainerExecParts {
  readonly execHead: readonly string[];
  readonly container: string;
  readonly innerArgv: readonly string[];
}

export function splitContainerExecWrapper(rawArgv: readonly string[]): ContainerExecParts | null {
  const binBase = path.basename(rawArgv[0] ?? "").toLowerCase();
  if (!CONTAINER_EXEC_BINS.has(binBase) || rawArgv[1] !== "exec") {
    return null;
  }
  let i = 2;
  while (i < rawArgv.length) {
    const tok = rawArgv[i] ?? "";
    if (tok === "--") {
      i++;
      break;
    }
    if (EXEC_VALUE_FLAGS.has(tok)) {
      i += 2;
      continue;
    }
    if (tok.startsWith("-")) {
      i++;
      continue;
    }
    break;
  }
  const container = rawArgv[i];
  const innerArgv = rawArgv.slice(i + 1);
  if (container === undefined || container.length === 0 || innerArgv.length === 0) {
    return null;
  }
  return {
    execHead: rawArgv.slice(0, i),
    container,
    innerArgv,
  };
}

export function resolveProfile(
  requested: ProfileName,
  rawArgv: readonly string[],
  opts: ProfileResolveOptions = {},
): ResolvedProfile {
  const wrapped = splitContainerExecWrapper(rawArgv);
  if (wrapped !== null) {
    const inner = resolveDirectProfile(requested, wrapped.innerArgv, opts);
    const envFlags: string[] = [];
    for (const [key, val] of Object.entries(inner.env)) {
      envFlags.push("-e", `${key}=${val}`);
    }
    return {
      ...inner,
      argv: [...wrapped.execHead, ...envFlags, wrapped.container, ...inner.argv],
    };
  }
  return resolveDirectProfile(requested, rawArgv, opts);
}

function resolveDirectProfile(
  requested: ProfileName,
  rawArgv: readonly string[],
  opts: ProfileResolveOptions = {},
): ResolvedProfile {
  const effective = requested === "auto" ? detectAutoProfile(rawArgv) : requested;
  const cmd = rawArgv[0] ?? "sh";
  const rest = rawArgv.slice(1);
  const customPrompt =
    opts.prompt !== undefined && opts.prompt.length > 0
      ? buildCustomPromptRegex(opts.prompt)
      : null;
  const withInit = opts.withInit === true;

  if (effective === "gdb") {
    const isRrReplay = path.basename(cmd) === "rr" && rawArgv[1] === "replay";
    if (isRrReplay) {
      const rrRest = rawArgv.slice(2);
      return {
        name: "gdb",
        argv: [
          cmd,
          "replay",
          ...rrRest,
          "--",
          "-q",
          ...(withInit ? [] : ["-nx"]),
          "-iex",
          "set debuginfod enabled off",
          "-iex",
          "set pagination off",
          "-iex",
          "set confirm off",
          "-iex",
          "set style enabled off",
          "-iex",
          "set print elements 64",
          "-iex",
          "set history save off",
          "-iex",
          `set prompt ${GDB_SENTINEL}`,
        ],
        env: { TERM: "dumb", NO_COLOR: "1", GDBHISTFILE: "/dev/null" },
        promptRegex: customPrompt ?? /<<CM_PTY_GDB>>\s*$/,
        defaultOpenTimeoutMs: 12000,
        defaultSendTimeoutMs: 10000,
        idleSettleMs: 120,
        diffDebugger: false,
      };
    }

    return {
      name: "gdb",
      argv: [
        cmd,
        "-q",
        ...(withInit ? [] : ["-nx"]),
        "-iex",
        "set debuginfod enabled off",
        "-iex",
        "set pagination off",
        "-iex",
        "set confirm off",
        "-iex",
        "set style enabled off",
        "-iex",
        "set print elements 64",
        "-iex",
        "set history save off",
        "-iex",
        `set prompt ${GDB_SENTINEL}`,
        ...rest,
      ],
      env: { TERM: "dumb", NO_COLOR: "1", GDBHISTFILE: "/dev/null" },
      promptRegex: customPrompt ?? /<<CM_PTY_GDB>>\s*$/,
      defaultOpenTimeoutMs: 10000,
      defaultSendTimeoutMs: 10000,
      idleSettleMs: 120,
      diffDebugger: false,
    };
  }

  if (effective === "lldb") {
    return {
      name: "lldb",
      argv: [
        cmd,
        ...(withInit ? [] : ["--no-lldbinit"]),
        "--no-use-colors",
        "-O",
        "settings set use-color false",
        "-O",
        `settings set prompt ${LLDB_SENTINEL}`,
        ...rest,
      ],
      env: { TERM: "dumb", NO_COLOR: "1" },
      promptRegex: customPrompt ?? /<<CM_PTY_LLDB>>\s*$/,
      defaultOpenTimeoutMs: 15000,
      defaultSendTimeoutMs: 12000,
      idleSettleMs: 150,
      diffDebugger: false,
      initStripPatterns: [/^\(lldb\)\s+settings set\s+/],
    };
  }

  if (effective === "pwndbg") {
    return {
      name: "pwndbg",
      argv: [
        cmd,
        "-q",
        "-iex",
        "set debuginfod enabled off",
        "-iex",
        "set pagination off",
        "-iex",
        "set confirm off",
        "-iex",
        "set style enabled off",
        "-ex",
        "set disable-colors on",
        "-ex",
        "set context-clear-screen off",
        "-ex",
        "set show-tips off",
        "-ex",
        "set history save off",
        ...rest,
      ],
      env: { TERM: "dumb", NO_COLOR: "1", PWNDBG_NO_AUTOUPDATE: "1", GDBHISTFILE: "/dev/null" },
      promptRegex: customPrompt ?? /pwndbg>\s*$/,
      defaultOpenTimeoutMs: 15000,
      defaultSendTimeoutMs: 12000,
      idleSettleMs: 150,
      diffDebugger: true,
    };
  }

  if (effective === "gef") {
    const gdbBin = path.basename(cmd) === "gef" ? "gdb" : cmd;
    const hasGefSource = rest.some((arg) => arg.includes("gef.py"));
    const gefInit = hasGefSource ? [] : ["-ex", "source /usr/share/gef/gef.py"];
    return {
      name: "gef",
      argv: [
        gdbBin,
        "-q",
        "-nx",
        "-iex",
        "set debuginfod enabled off",
        "-iex",
        "set pagination off",
        "-iex",
        "set confirm off",
        "-iex",
        "set style enabled off",
        "-iex",
        "set history save off",
        ...gefInit,
        "-ex",
        "gef config gef.disable_color True",
        "-ex",
        "gef config context.clear_screen False",
        ...rest,
      ],
      env: { TERM: "dumb", NO_COLOR: "1", GDBHISTFILE: "/dev/null" },
      promptRegex: customPrompt ?? /gef(?:=>|\u27a4|>)\s*$/,
      defaultOpenTimeoutMs: 15000,
      defaultSendTimeoutMs: 12000,
      idleSettleMs: 150,
      diffDebugger: true,
    };
  }

  if (effective === "r2") {
    return {
      name: "r2",
      argv: [
        cmd,
        "-e",
        "scr.color=0",
        "-e",
        "scr.interactive=false",
        "-e",
        "scr.prompt=true",
        "-e",
        "cfg.fortunes=false",
        ...stripR2QuietFlags(rest),
      ],
      env: { TERM: "dumb", NO_COLOR: "1" },
      promptRegex: customPrompt ?? /\[0x[0-9a-fA-F]+\]>\s*$/,
      defaultOpenTimeoutMs: 8000,
      defaultSendTimeoutMs: 8000,
      idleSettleMs: 150,
      diffDebugger: false,
    };
  }

  if (effective === "python") {
    return {
      name: "python",
      argv: [cmd, "-u", "-q", ...rest],
      env: { TERM: "dumb", NO_COLOR: "1", PYTHONUNBUFFERED: "1", PYTHON_BASIC_REPL: "1" },
      promptRegex: customPrompt ?? /(?:>>>|\.\.\.)\s*$/,
      defaultOpenTimeoutMs: 5000,
      defaultSendTimeoutMs: 8000,
      idleSettleMs: 120,
      diffDebugger: false,
    };
  }

  if (effective === "tui") {
    return {
      name: "tui",
      argv: rawArgv,
      env: { TERM: "xterm-256color", COLORTERM: "truecolor" },
      promptRegex: customPrompt,
      defaultOpenTimeoutMs: 5000,
      defaultSendTimeoutMs: 4000,
      idleSettleMs: 140,
      diffDebugger: false,
      isTui: true,
    };
  }

  return {
    name: "raw",
    argv: rawArgv,
    env: { TERM: "xterm-256color" },
    promptRegex: customPrompt,
    defaultOpenTimeoutMs: 5000,
    defaultSendTimeoutMs: 8000,
    idleSettleMs: 180,
    diffDebugger: false,
  };
}
