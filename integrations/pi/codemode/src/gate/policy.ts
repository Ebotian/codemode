import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { PiHookPolicy } from "./client.ts";

export const POLICY_ENTRY_TYPE = "cm-policy";

export interface MutablePolicyState {
  readonlyGlobs: string[];
  tddmathcheck: "off" | "auto";
  readonlyExec: string;
  toolGate: "soft" | "strict" | "off";
  forbidShell: boolean;
  autofix: "on" | "off";
  availableTools: string[] | undefined;
}

function readExplicitAutofixValue(
  rawFlag: unknown,
  rawEnv: string | undefined,
): "on" | "off" | undefined {
  const chosen =
    typeof rawFlag === "string" && rawFlag.trim().length > 0
      ? rawFlag.trim().toLowerCase()
      : typeof rawEnv === "string" && rawEnv.trim().length > 0
        ? rawEnv.trim().toLowerCase()
        : undefined;
  if (chosen === undefined) return undefined;
  return chosen === "off" || chosen === "0" || chosen === "false" ? "off" : "on";
}

function parseAutofix(rawFlag: unknown, rawEnv: string | undefined): "on" | "off" {
  return readExplicitAutofixValue(rawFlag, rawEnv) ?? "on";
}

function parseGlobsFlag(raw: string | boolean | undefined): string[] {
  if (typeof raw !== "string" || raw.trim().length === 0) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function parseToolGate(raw: unknown): "soft" | "strict" | "off" {
  if (raw === "strict" || raw === "off" || raw === "soft") {
    return raw;
  }
  return "soft";
}

function parseAvailableTools(rawFlag: unknown, rawEnv: string | undefined): string[] | undefined {
  const chosen =
    typeof rawFlag === "string" && rawFlag.trim().length > 0
      ? rawFlag.trim()
      : typeof rawEnv === "string" && rawEnv.trim().length > 0
        ? rawEnv.trim()
        : "";
  if (chosen.length === 0) return undefined;
  if (chosen === "none" || chosen === "-") return [];
  return chosen
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export class PolicyController {
  private readonly pi: ExtensionAPI;
  private policy: MutablePolicyState;

  constructor(pi: ExtensionAPI) {
    this.pi = pi;
    this.policy = this.readBasePolicy();
  }

  public get current(): MutablePolicyState {
    return this.policy;
  }

  public readBasePolicy(): MutablePolicyState {
    const execRaw = this.pi.getFlag("cm-ro-exec");
    return {
      readonlyGlobs: parseGlobsFlag(this.pi.getFlag("cm-ro")),
      tddmathcheck: this.pi.getFlag("cm-ro-tddmc") === true ? "auto" : "off",
      readonlyExec: typeof execRaw === "string" ? execRaw.trim() : "",
      toolGate: parseToolGate(this.pi.getFlag("cm-tool-gate")),
      forbidShell: this.pi.getFlag("cm-forbid-shell") === true,
      autofix: parseAutofix(this.pi.getFlag("cm-autofix"), process.env.CM_AUTOFIX),
      availableTools: parseAvailableTools(
        this.pi.getFlag("cm-available-tools"),
        process.env.CM_AVAILABLE_TOOLS,
      ),
    };
  }

  public restoreFromBranch(ctx: ExtensionContext): void {
    const base = this.readBasePolicy();
    this.policy = base;
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type !== "custom" || entry.customType !== POLICY_ENTRY_TYPE) continue;
      const data = entry.data as Partial<MutablePolicyState> | undefined;
      if (data === undefined || data === null) continue;
      if (Array.isArray(data.readonlyGlobs)) {
        this.policy.readonlyGlobs = data.readonlyGlobs.filter(
          (x): x is string => typeof x === "string",
        );
      }
      if (data.tddmathcheck === "auto" || data.tddmathcheck === "off") {
        this.policy.tddmathcheck = data.tddmathcheck;
      }
      if (typeof data.readonlyExec === "string") {
        this.policy.readonlyExec = data.readonlyExec.trim();
      }
      if (data.toolGate !== undefined) {
        this.policy.toolGate = parseToolGate(data.toolGate);
      }
      if (typeof data.forbidShell === "boolean") {
        this.policy.forbidShell = data.forbidShell;
      }
      if (data.autofix === "on" || data.autofix === "off") {
        this.policy.autofix = data.autofix;
      }
      if (Array.isArray(data.availableTools)) {
        this.policy.availableTools = data.availableTools.filter(
          (x): x is string => typeof x === "string" && x.trim().length > 0,
        );
      }
    }
    // Enforce strict precedence: CLI > ENV > Session History > Built-in Default
    const explicitAutofix = readExplicitAutofixValue(
      this.pi.getFlag("cm-autofix"),
      process.env.CM_AUTOFIX,
    );
    if (explicitAutofix !== undefined) {
      this.policy.autofix = explicitAutofix;
    }
    const explicitTools = parseAvailableTools(
      this.pi.getFlag("cm-available-tools"),
      process.env.CM_AVAILABLE_TOOLS,
    );
    if (explicitTools !== undefined) {
      this.policy.availableTools = explicitTools;
    }
    if (parseGlobsFlag(this.pi.getFlag("cm-ro")).length > 0) {
      this.policy.readonlyGlobs = base.readonlyGlobs;
    }
    if (this.pi.getFlag("cm-ro-tddmc") === true) {
      this.policy.tddmathcheck = "auto";
    }
    const rawRoExec = this.pi.getFlag("cm-ro-exec");
    if (typeof rawRoExec === "string" && rawRoExec.trim().length > 0) {
      this.policy.readonlyExec = rawRoExec.trim();
    }
    if (this.pi.getFlag("cm-forbid-shell") === true) {
      this.policy.forbidShell = true;
    }
  }

  public toHookPolicy(): PiHookPolicy {
    return {
      readonlyGlobs: this.policy.readonlyGlobs,
      tddmathcheck: this.policy.tddmathcheck,
      ...(this.policy.readonlyExec.length > 0 ? { readonlyExec: this.policy.readonlyExec } : {}),
      toolGate: this.policy.toolGate,
      forbidShell: this.policy.forbidShell,
      autofix: this.policy.autofix,
      ...(this.policy.availableTools !== undefined
        ? { availableTools: this.policy.availableTools }
        : {}),
    };
  }

  public hasRoConstraint(): boolean {
    return (
      this.policy.readonlyGlobs.length > 0 ||
      this.policy.tddmathcheck === "auto" ||
      this.policy.readonlyExec.length > 0
    );
  }

  public registerCmRoCommand(): void {
    this.pi.registerCommand("cm-ro", {
      description: "Inspect or update @RO boundary policy (list|add|rm|clear|tddmc|exec|gate)",
      handler: async (rawArgs, ctx) => {
        const trimmed = rawArgs.trim();
        const parts = trimmed.length === 0 ? ["list"] : trimmed.split(/\s+/);
        const sub = parts[0] ?? "list";
        const rest = parts.slice(1).join(" ").trim();
        let mutated = false;

        if (sub === "add" && rest.length > 0) {
          if (!this.policy.readonlyGlobs.includes(rest)) {
            this.policy.readonlyGlobs.push(rest);
            mutated = true;
          }
        } else if (sub === "rm" && rest.length > 0) {
          this.policy.readonlyGlobs = this.policy.readonlyGlobs.filter((g) => g !== rest);
          mutated = true;
        } else if (sub === "clear") {
          this.policy.readonlyGlobs = [];
          this.policy.tddmathcheck = "off";
          this.policy.readonlyExec = "";
          mutated = true;
        } else if (sub === "tddmc") {
          if (rest === "on" || rest === "auto") {
            this.policy.tddmathcheck = "auto";
            mutated = true;
          } else if (rest === "off") {
            this.policy.tddmathcheck = "off";
            mutated = true;
          }
        } else if (sub === "exec") {
          this.policy.readonlyExec = rest === "off" || rest === "none" ? "" : rest;
          mutated = true;
        } else if (sub === "gate" && (rest === "soft" || rest === "strict" || rest === "off")) {
          this.policy.toolGate = rest;
          mutated = true;
        }

        if (mutated) {
          // Persist only the @RO and gate fields managed by /cm-ro, never unrelated autofix overrides
          this.pi.appendEntry(POLICY_ENTRY_TYPE, {
            readonlyGlobs: this.policy.readonlyGlobs,
            tddmathcheck: this.policy.tddmathcheck,
            readonlyExec: this.policy.readonlyExec,
            toolGate: this.policy.toolGate,
          });
        }
        if (ctx.hasUI) {
          ctx.ui.notify(JSON.stringify({ kind: "cm-policy", ...this.toHookPolicy() }), "info");
        }
      },
    });
  }
}
