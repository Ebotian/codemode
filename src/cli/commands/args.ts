import { type DiagnosticCode, isDiagnosticCode } from "../../core/codes.ts";
import { APP_VERSION } from "../../version.ts";

export type CliAction =
  | { readonly kind: "help" }
  | { readonly kind: "version" }
  | { readonly kind: "prime" }
  | { readonly kind: "selftest" }
  | {
      readonly kind: "gate";
      readonly dir: string;
      readonly command: string;
      readonly only?: DiagnosticCode;
      readonly json: boolean;
      readonly strict: boolean;
    }
  | {
      readonly kind: "gate-path";
      readonly dir: string;
      readonly filePath: string;
      readonly only?: DiagnosticCode;
      readonly json: boolean;
      readonly strict: boolean;
    }
  | {
      readonly kind: "lint";
      readonly dir: string;
      readonly paths: readonly string[];
      readonly only?: DiagnosticCode;
      readonly json: boolean;
      readonly strict: boolean;
    }
  | {
      readonly kind: "audit";
      readonly dir: string;
      readonly json: boolean;
      readonly strict: boolean;
    }
  | {
      readonly kind: "hook";
      readonly target: "agy";
    }
  | {
      readonly kind: "hook";
      readonly target: "pi";
      readonly serve: boolean;
    }
  | {
      readonly kind: "explain";
      readonly code?: DiagnosticCode;
    };

export type ParseCliResult =
  | { readonly ok: true; readonly action: CliAction }
  | { readonly ok: false; readonly error: string };

export const CM_PRIME_CARD = [
  "@CM       Deterministic agent policy & discipline gatekeeper (pure ASCII, zero MCP).",
  "@CMD      cm gate [--json] [--strict] -- <shell-cmd> | cm gate --path <file>",
  "          cm lint <paths...> [--json] [--strict] | cm audit [--json] | cm hook <agy|pi>",
  "@RULE     Apply reported fix[CODE] or inspect cm explain CODE before retrying.",
  "          E3xx (E301/E302/E303) are non-suppressible hard errors (boundaries & approve).",
  "          Suppress non-hard codes only with reason: // cm-next[CODE]: <reason>.",
  "@EXIT     0=pass | 2=policy-block | 3=usage/config-error | 1=internal-error",
].join("\n");

export const HELP_TEXT = [
  `cm ${APP_VERSION} - deterministic agent policy and engineering-discipline gatekeeper`,
  "",
  "Usage:",
  "  cm [-C DIR] <command> [options] [-- <args>]",
  "",
  "Commands:",
  "  gate [--only CODE] [--json] [--strict] -- <cmd>",
  "                               Evaluate a shell command against policy rules",
  "  gate --path FILE [--only CODE] [--json] [--strict]",
  "                               Evaluate a file write path against boundary rules",
  "  lint <paths...> [--only CODE] [--json] [--strict]",
  "                               Check TS/JS files and suppression pragmas",
  "  audit [--json] [--strict]    Report Git working-tree boundary/contract drift",
  "  hook agy                     Evaluate Antigravity PreToolUse JSON from stdin",
  "  hook pi [--serve]            Evaluate Pi tool_call JSON (or persistent NDJSON with --serve)",
  "  explain [CODE]               Show specification and examples for a code",
  "",
  "Global options:",
  "  -C, --dir DIR                Working directory (default: current directory)",
  "  --path FILE                  Target file path (valid with 'gate' only)",
  "  --only CODE                  Filter output to a single diagnostic code",
  "  --json                       Emit structured JSON verdict",
  "  --strict                     Promote warnings to errors (-Werror)",
  "  --prime                      Print compact 1D zero-shot agent protocol card",
  "  --selftest                   Run embedded adversarial self-tests",
  "  -V, --version                Print version and driver SHA-256",
  "  -h, --help                   Show this help text",
  "",
  "Exit codes: 0 = pass, 2 = policy block, 3 = usage/config error, 1 = internal error",
].join("\n");

export function parseCliArgs(argv: readonly string[], defaultCwd: string): ParseCliResult {
  let dir = defaultCwd;
  let gatePath: string | undefined;
  let only: DiagnosticCode | undefined;
  let json = false;
  let strict = false;
  let serve = false;
  let commandName: string | null = null;
  const positional: string[] = [];
  let seenDoubleDash = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (seenDoubleDash) {
      positional.push(arg);
      continue;
    }
    if (arg === "--") {
      seenDoubleDash = true;
      continue;
    }
    if (arg === "-h" || arg === "--help") {
      return { ok: true, action: { kind: "help" } };
    }
    if (arg === "-V" || arg === "--version") {
      return { ok: true, action: { kind: "version" } };
    }
    if (arg === "--prime") {
      return { ok: true, action: { kind: "prime" } };
    }
    if (arg === "--selftest") {
      return { ok: true, action: { kind: "selftest" } };
    }
    if (arg === "-C" || arg === "--dir") {
      const nextVal = argv[i + 1];
      if (nextVal === undefined || nextVal.length === 0) {
        return { ok: false, error: `missing directory argument after '${arg}'` };
      }
      dir = nextVal;
      i++;
      continue;
    }
    if (arg === "--path") {
      const pathVal = argv[i + 1];
      if (pathVal === undefined || pathVal.length === 0) {
        return { ok: false, error: "missing file path after '--path'" };
      }
      gatePath = pathVal;
      i++;
      continue;
    }
    if (arg === "--only") {
      const codeVal = argv[i + 1];
      if (codeVal === undefined || !isDiagnosticCode(codeVal)) {
        return {
          ok: false,
          error: `invalid diagnostic code '${codeVal ?? ""}' for '--only'`,
        };
      }
      only = codeVal;
      i++;
      continue;
    }
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--strict") {
      strict = true;
      continue;
    }
    if (arg === "--serve") {
      serve = true;
      continue;
    }
    if (arg.startsWith("-")) {
      return { ok: false, error: `unknown option '${arg}'` };
    }
    if (commandName === null) {
      commandName = arg;
    } else {
      positional.push(arg);
    }
  }

  if (commandName === null) {
    return { ok: true, action: { kind: "help" } };
  }

  if (gatePath !== undefined && commandName !== "gate") {
    return { ok: false, error: "'--path' is only valid with the 'gate' command" };
  }
  if (serve && commandName !== "hook") {
    return { ok: false, error: "'--serve' is only valid with 'hook pi'" };
  }

  if (commandName === "prime") {
    if (positional.length > 0) {
      return { ok: false, error: "prime accepts no arguments" };
    }
    return { ok: true, action: { kind: "prime" } };
  }

  if (commandName === "hook") {
    const target = positional[0];
    if (positional.length !== 1 || (target !== "agy" && target !== "pi")) {
      return { ok: false, error: "hook requires a supported target (supported: agy, pi)" };
    }
    if (target === "agy") {
      if (serve) {
        return { ok: false, error: "'--serve' is only valid with 'hook pi'" };
      }
      return { ok: true, action: { kind: "hook", target: "agy" } };
    }
    return { ok: true, action: { kind: "hook", target: "pi", serve } };
  }

  if (commandName === "explain") {
    if (positional.length > 1) {
      return { ok: false, error: "explain accepts at most one diagnostic code" };
    }
    const rawCode = positional[0];
    if (rawCode !== undefined) {
      if (!isDiagnosticCode(rawCode)) {
        return { ok: false, error: `unknown diagnostic code '${rawCode}'` };
      }
      return { ok: true, action: { kind: "explain", code: rawCode } };
    }
    return { ok: true, action: { kind: "explain" } };
  }

  if (commandName === "gate") {
    if (gatePath !== undefined) {
      if (positional.length > 0) {
        return { ok: false, error: "gate '--path' cannot be combined with a shell command" };
      }
      return {
        ok: true,
        action: {
          kind: "gate-path",
          dir,
          filePath: gatePath,
          ...(only !== undefined ? { only } : {}),
          json,
          strict,
        },
      };
    }
    const cmdText = positional.join(" ").trim();
    if (cmdText.length === 0) {
      return { ok: false, error: "gate requires a shell command after '--' or '--path FILE'" };
    }
    return {
      ok: true,
      action: {
        kind: "gate",
        dir,
        command: cmdText,
        ...(only !== undefined ? { only } : {}),
        json,
        strict,
      },
    };
  }

  if (commandName === "lint") {
    if (positional.length === 0) {
      return { ok: false, error: "lint requires at least one file or directory path" };
    }
    return {
      ok: true,
      action: {
        kind: "lint",
        dir,
        paths: positional,
        ...(only !== undefined ? { only } : {}),
        json,
        strict,
      },
    };
  }

  if (commandName === "audit") {
    if (positional.length > 0) {
      return { ok: false, error: "audit accepts no positional arguments" };
    }
    if (only !== undefined) {
      return { ok: false, error: "'--only' is not valid with 'audit'" };
    }
    return {
      ok: true,
      action: { kind: "audit", dir, json, strict },
    };
  }

  return { ok: false, error: `unknown command '${commandName}'` };
}
