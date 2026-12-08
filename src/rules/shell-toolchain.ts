import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { DiagnosticCode } from "../core/codes.ts";
import type { CmConfig } from "../core/config.ts";
import { type Diagnostic, formatShellRepro } from "../core/diagnostic.ts";
import type { InspectedCommand } from "../frontends/shell/unwrap.ts";

export interface ActiveToolchains {
  readonly uvActive: boolean;
  readonly bunActive: boolean;
}

function findUpwardPredicate(startDir: string, predicate: (dir: string) => boolean): boolean {
  let current = path.resolve(startDir);
  while (true) {
    if (predicate(current)) {
      return true;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return false;
    }
    current = parent;
  }
}

function hasUvMarkers(dir: string): boolean {
  if (existsSync(path.join(dir, "uv.lock"))) return true;
  const pyproj = path.join(dir, "pyproject.toml");
  if (!existsSync(pyproj)) return false;
  try {
    const txt = readFileSync(pyproj, "utf8");
    return /\[tool\.uv\]/.test(txt);
  } catch {
    return false;
  }
}

function hasBunMarkers(dir: string): boolean {
  return existsSync(path.join(dir, "bun.lock")) || existsSync(path.join(dir, "bun.lockb"));
}

export function detectActiveToolchains(
  cwd: string,
  config: CmConfig,
  only?: DiagnosticCode,
): ActiveToolchains {
  let uvActive = false;
  if (config.toolchain.python === "uv" || only === "E201") {
    uvActive = true;
  } else if (config.toolchain.python === "auto") {
    uvActive = findUpwardPredicate(cwd, hasUvMarkers);
  }

  let bunActive = false;
  if (config.toolchain.js === "bun" || only === "E202") {
    bunActive = true;
  } else if (config.toolchain.js === "auto") {
    bunActive = findUpwardPredicate(cwd, hasBunMarkers);
  }

  return { uvActive, bunActive };
}

function rewritePipToUv(args: readonly string[]): string {
  const sub = args[0] ?? "";
  const rest = args.slice(1);
  if (sub === "install") {
    if (
      rest.includes("-r") ||
      rest.includes("--requirement") ||
      rest.includes("-e") ||
      rest.includes("--editable")
    ) {
      return `uv pip install ${rest.join(" ")}`.trim();
    }
    const pkgs = rest.filter((a) => !a.startsWith("-"));
    if (pkgs.length > 0) {
      return `uv add ${pkgs.join(" ")}`;
    }
    return `uv pip install ${rest.join(" ")}`.trim();
  }
  if (sub === "uninstall") {
    const pkgs = rest.filter((a) => !a.startsWith("-") || a === "-y");
    const nonFlag = pkgs.filter((a) => a !== "-y");
    if (nonFlag.length > 0) {
      return `uv remove ${nonFlag.join(" ")}`;
    }
    return `uv pip uninstall ${rest.join(" ")}`.trim();
  }
  if (sub === "list" || sub === "freeze" || sub === "show" || sub === "check") {
    return `uv pip ${args.join(" ")}`.trim();
  }
  return `uv run ${args.join(" ")}`.trim();
}

function rewriteJsToolToBun(cmdName: string, args: readonly string[]): string {
  if (cmdName === "npx") {
    return `bunx ${args.join(" ")}`.trim();
  }
  const sub = args[0] ?? "";
  const rest = args.slice(1);
  if (cmdName === "pnpm" && sub === "dlx") {
    return `bunx ${rest.join(" ")}`.trim();
  }
  if (sub === "install" || sub === "i" || sub === "add") {
    const mapped = rest
      .map((a) => (a === "--save-dev" || a === "-D" ? "-d" : a))
      .filter((a) => a !== "--save");
    if (mapped.filter((a) => !a.startsWith("-")).length === 0) {
      return "bun install";
    }
    return `bun add ${mapped.join(" ")}`.trim();
  }
  if (sub === "uninstall" || sub === "remove" || sub === "rm") {
    return `bun remove ${rest.join(" ")}`.trim();
  }
  if (sub === "test" || sub === "t") {
    return `bun test ${rest.join(" ")}`.trim();
  }
  if (sub === "run") {
    return `bun run ${rest.join(" ")}`.trim();
  }
  if (sub === "exec") {
    return `bunx ${rest.join(" ")}`.trim();
  }
  return `bun ${args.join(" ")}`.trim();
}

function getModernCliReplacement(
  cmdName: string,
): { readonly replacement: string; readonly hint: string } | null {
  if (cmdName === "grep" || cmdName === "egrep" || cmdName === "fgrep") {
    return { replacement: "rg", hint: "use 'rg' instead of grep" };
  }
  if (cmdName === "find") {
    return { replacement: "fd", hint: "use 'fd' instead of find" };
  }
  if (cmdName === "sed") {
    return { replacement: "sd", hint: "use 'sd' instead of sed" };
  }
  return null;
}

export function evaluateShellToolchain(
  commands: readonly InspectedCommand[],
  config: CmConfig,
  fullCommand: string,
  only?: DiagnosticCode,
): readonly Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const repro = formatShellRepro(fullCommand);

  for (const cmd of commands) {
    const argVals = cmd.args.map((w) => w.value);
    const active = detectActiveToolchains(cmd.cwd, config, only);

    // E201: pip / pip3 (or python -m pip) in uv-managed workspace
    if (active.uvActive) {
      if (cmd.commandName === "pip" || cmd.commandName === "pip3") {
        diagnostics.push({
          code: "E201",
          severity: "error",
          span: cmd.span,
          message: `forbidden '${cmd.commandName}' in uv-managed workspace`,
          snippet: `${cmd.commandName} ${argVals.join(" ")}`.trim(),
          fix: rewritePipToUv(argVals),
          repro,
        });
      } else if (
        (cmd.commandName === "python" || cmd.commandName === "python3") &&
        argVals[0] === "-m" &&
        argVals[1] === "pip"
      ) {
        diagnostics.push({
          code: "E201",
          severity: "error",
          span: cmd.span,
          message: `forbidden '${cmd.commandName} -m pip' in uv-managed workspace`,
          snippet: `${cmd.commandName} ${argVals.join(" ")}`.trim(),
          fix: rewritePipToUv(argVals.slice(2)),
          repro,
        });
      }
    }

    // E202: npm / npx / yarn / pnpm in bun-managed workspace
    if (
      active.bunActive &&
      (cmd.commandName === "npm" ||
        cmd.commandName === "npx" ||
        cmd.commandName === "yarn" ||
        cmd.commandName === "pnpm")
    ) {
      diagnostics.push({
        code: "E202",
        severity: "error",
        span: cmd.span,
        message: `forbidden '${cmd.commandName}' in bun-managed workspace`,
        snippet: `${cmd.commandName} ${argVals.join(" ")}`.trim(),
        fix: rewriteJsToolToBun(cmd.commandName, argVals),
        repro,
      });
    }

    // W203: legacy grep / find / sed
    const modern = getModernCliReplacement(cmd.commandName);
    if (modern !== null) {
      diagnostics.push({
        code: "W203",
        severity: "warn",
        span: cmd.span,
        message: `legacy command '${cmd.commandName}' (${modern.hint})`,
        snippet: `${cmd.commandName} ${argVals.join(" ")}`.trim(),
        fix: `${modern.replacement} ...`,
        repro,
      });
    }
  }

  return diagnostics;
}
