import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { DiagnosticCode } from "../../core/codes.ts";
import {
  resolveToolAvailability,
  type ToolAvailabilityOverride,
} from "../../core/config/tool-probe.ts";
import type { CmConfig } from "../../core/config.ts";
import { type Diagnostic, formatShellRepro } from "../../core/diagnostics/diagnostic.ts";
import type { InspectedCommand } from "../../frontends/shell/unwrap.ts";
import { evaluateToolPriority } from "../tool-priority/evaluate.ts";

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

export function isUvToolchainActive(cwd: string, config: CmConfig, only?: DiagnosticCode): boolean {
  if (config.toolchain.python === "uv" || only === "E201") {
    return true;
  }
  if (config.toolchain.python === "auto") {
    return findUpwardPredicate(cwd, hasUvMarkers);
  }
  return false;
}

export function isBunToolchainActive(
  cwd: string,
  config: CmConfig,
  only?: DiagnosticCode,
): boolean {
  if (config.toolchain.js === "bun" || only === "E202") {
    return true;
  }
  if (config.toolchain.js === "auto") {
    return findUpwardPredicate(cwd, hasBunMarkers);
  }
  return false;
}

export function detectActiveToolchains(
  cwd: string,
  config: CmConfig,
  only?: DiagnosticCode,
): ActiveToolchains {
  return {
    uvActive: isUvToolchainActive(cwd, config, only),
    bunActive: isBunToolchainActive(cwd, config, only),
  };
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

export function evaluateShellToolchain(
  commands: readonly InspectedCommand[],
  config: CmConfig,
  fullCommand: string,
  only?: DiagnosticCode,
  availableTools?: ToolAvailabilityOverride,
): readonly Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  let cachedRepro: string | undefined;
  const getRepro = (): string => {
    if (cachedRepro === undefined) {
      cachedRepro = formatShellRepro(fullCommand);
    }
    return cachedRepro;
  };
  const availability = resolveToolAvailability(config.toolPriority.mode, availableTools);
  const uvCache = new Map<string, boolean>();
  const bunCache = new Map<string, boolean>();

  const checkUvActive = (cwd: string): boolean => {
    const cached = uvCache.get(cwd);
    if (cached !== undefined) return cached;
    const active = isUvToolchainActive(cwd, config, only);
    uvCache.set(cwd, active);
    return active;
  };

  const checkBunActive = (cwd: string): boolean => {
    const cached = bunCache.get(cwd);
    if (cached !== undefined) return cached;
    const active = isBunToolchainActive(cwd, config, only);
    bunCache.set(cwd, active);
    return active;
  };

  const coInvokedTools = new Set(commands.map((c) => c.commandName));
  for (const cmd of commands) {
    // E201: pip / pip3 (or python -m pip) in uv-managed workspace
    if (cmd.commandName === "pip" || cmd.commandName === "pip3") {
      if (checkUvActive(cmd.cwd)) {
        const argVals = cmd.args.map((w) => w.value);
        diagnostics.push({
          code: "E201",
          severity: "error",
          span: cmd.span,
          message: `forbidden '${cmd.commandName}' in uv-managed workspace`,
          snippet: `${cmd.commandName} ${argVals.join(" ")}`.trim(),
          fix: rewritePipToUv(argVals),
          repro: getRepro(),
        });
      }
    } else if (
      (cmd.commandName === "python" || cmd.commandName === "python3") &&
      cmd.args[0]?.value === "-m" &&
      cmd.args[1]?.value === "pip"
    ) {
      if (checkUvActive(cmd.cwd)) {
        const argVals = cmd.args.map((w) => w.value);
        diagnostics.push({
          code: "E201",
          severity: "error",
          span: cmd.span,
          message: `forbidden '${cmd.commandName} -m pip' in uv-managed workspace`,
          snippet: `${cmd.commandName} ${argVals.join(" ")}`.trim(),
          fix: rewritePipToUv(argVals.slice(2)),
          repro: getRepro(),
        });
      }
    } else if (
      cmd.commandName === "npm" ||
      cmd.commandName === "npx" ||
      cmd.commandName === "yarn" ||
      cmd.commandName === "pnpm"
    ) {
      // E202: npm / npx / yarn / pnpm in bun-managed workspace
      if (checkBunActive(cmd.cwd)) {
        const argVals = cmd.args.map((w) => w.value);
        diagnostics.push({
          code: "E202",
          severity: "error",
          span: cmd.span,
          message: `forbidden '${cmd.commandName}' in bun-managed workspace`,
          snippet: `${cmd.commandName} ${argVals.join(" ")}`.trim(),
          fix: rewriteJsToolToBun(cmd.commandName, argVals),
          repro: getRepro(),
        });
      }
    }

    // W203 / W204: dynamic host-aware tool priority resolution
    if (config.toolPriority.mode !== "off") {
      const priorityDiag = evaluateToolPriority(
        cmd,
        config,
        availability,
        fullCommand,
        coInvokedTools,
      );
      if (priorityDiag !== null) {
        diagnostics.push(priorityDiag);
      }
    }
  }

  return diagnostics;
}
