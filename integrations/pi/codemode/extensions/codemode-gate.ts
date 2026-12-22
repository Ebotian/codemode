import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { CmPiClient, type PiHookPolicy, resolveBinary } from "./cm-client.ts";
import { buildGateSection } from "./cm-gate-prompt.ts";
import { registerCmPtyTool } from "./cm-tools.ts";
import { checkOfflineNetGate } from "./net-gate.ts";
import { PtySocketClient } from "./pty-socket-client.ts";
import {
  checkBashShouldUsePty,
  formatRouteJsonl,
  PtyStepCache,
  SessionToolRouter,
} from "./tool-router.ts";

const POLICY_ENTRY_TYPE = "cm-policy";

interface MutablePolicyState {
  readonlyGlobs: string[];
  tddmathcheck: "off" | "auto";
  readonlyExec: string;
  toolGate: "soft" | "strict" | "off";
  forbidShell: boolean;
  availableTools: string[] | undefined;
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

function extractCodesFromReason(reason: string): string {
  const codes: string[] = [];
  for (const line of reason.split("\n")) {
    if (line.trim().length === 0) continue;
    try {
      const obj = JSON.parse(line) as { code?: unknown };
      if (typeof obj.code === "string" && !codes.includes(obj.code)) {
        codes.push(obj.code);
      }
    } catch (err) {
      void err;
    }
  }
  return codes.join(",");
}

export default function codemodeGateExtension(pi: ExtensionAPI): void {
  pi.registerFlag("cm-ro", {
    description: "Comma-separated @RO path globs (default: none, all @RW)",
    type: "string",
    default: "",
  });
  pi.registerFlag("cm-ro-tddmc", {
    description: "Enable tddmathcheck scope --json @RO enforcement",
    type: "boolean",
    default: false,
  });
  pi.registerFlag("cm-ro-exec", {
    description:
      "Executable @RO verifier command receiving target path (exit 0 = @RW, non-zero = @RO)",
    type: "string",
    default: "",
  });
  pi.registerFlag("cm-tool-gate", {
    description: "Tool priority gate mode: soft|strict|off (default: soft)",
    type: "string",
    default: "soft",
  });
  pi.registerFlag("cm-forbid-shell", {
    description: "Forbid raw shell invocation inside codemode scripts (E105)",
    type: "boolean",
    default: false,
  });
  pi.registerFlag("cm-available-tools", {
    description:
      "Comma-separated tools available in target env (unset = probe host; 'none' = empty set)",
    type: "string",
    default: "",
  });

  const ptyPath = resolveBinary("cm-pty", "CM_PTY_BIN");
  const ptyClient = ptyPath !== null ? new PtySocketClient(ptyPath) : null;
  const ptyStepCache = new PtyStepCache();
  if (ptyClient !== null) {
    registerCmPtyTool(pi, ptyClient, ptyStepCache);
  }

  const client = new CmPiClient();

  const readBasePolicy = (): MutablePolicyState => {
    const execRaw = pi.getFlag("cm-ro-exec");
    return {
      readonlyGlobs: parseGlobsFlag(pi.getFlag("cm-ro")),
      tddmathcheck: pi.getFlag("cm-ro-tddmc") === true ? "auto" : "off",
      readonlyExec: typeof execRaw === "string" ? execRaw.trim() : "",
      toolGate: parseToolGate(pi.getFlag("cm-tool-gate")),
      forbidShell: pi.getFlag("cm-forbid-shell") === true,
      availableTools: parseAvailableTools(
        pi.getFlag("cm-available-tools"),
        process.env.CM_AVAILABLE_TOOLS,
      ),
    };
  };

  let policy: MutablePolicyState = readBasePolicy();

  const restorePolicyFromBranch = (ctx: ExtensionContext): void => {
    policy = readBasePolicy();
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type !== "custom" || entry.customType !== POLICY_ENTRY_TYPE) continue;
      const data = entry.data as Partial<MutablePolicyState> | undefined;
      if (data === undefined || data === null) continue;
      if (Array.isArray(data.readonlyGlobs)) {
        policy.readonlyGlobs = data.readonlyGlobs.filter((x): x is string => typeof x === "string");
      }
      if (data.tddmathcheck === "auto" || data.tddmathcheck === "off") {
        policy.tddmathcheck = data.tddmathcheck;
      }
      if (typeof data.readonlyExec === "string") {
        policy.readonlyExec = data.readonlyExec.trim();
      }
      if (data.toolGate !== undefined) {
        policy.toolGate = parseToolGate(data.toolGate);
      }
      if (typeof data.forbidShell === "boolean") {
        policy.forbidShell = data.forbidShell;
      }
      if (Array.isArray(data.availableTools)) {
        policy.availableTools = data.availableTools.filter(
          (x): x is string => typeof x === "string" && x.trim().length > 0,
        );
      }
    }
  };

  const toHookPolicy = (): PiHookPolicy => ({
    readonlyGlobs: policy.readonlyGlobs,
    tddmathcheck: policy.tddmathcheck,
    ...(policy.readonlyExec.length > 0 ? { readonlyExec: policy.readonlyExec } : {}),
    toolGate: policy.toolGate,
    forbidShell: policy.forbidShell,
    ...(policy.availableTools !== undefined ? { availableTools: policy.availableTools } : {}),
  });

  const router = new SessionToolRouter();

  const hasRoConstraint = (): boolean =>
    policy.readonlyGlobs.length > 0 ||
    policy.tddmathcheck === "auto" ||
    policy.readonlyExec.length > 0;

  pi.on("session_start", (_event, ctx) => {
    restorePolicyFromBranch(ctx);
    router.reset();
    ptyStepCache.clear();
  });

  pi.on("session_shutdown", () => {
    client.close();
    ptyClient?.close();
  });

  pi.on("before_agent_start", (event) => {
    event.systemPromptOptions.sections.codemode_gate = buildGateSection({
      hasPty: ptyPath !== null,
      hasRo: hasRoConstraint(),
      toolGate: policy.toolGate,
      availableTools: policy.availableTools,
    });
  });

  pi.on("tool_call", async (event, ctx) => {
    const toolName = event.toolName;
    if (toolName === "cm_pty") {
      if (event.input?.action === "open") {
        router.notePtyOpen();
      }
      return undefined;
    }
    if (
      toolName !== "codemode" &&
      toolName !== "bash" &&
      toolName !== "write" &&
      toolName !== "edit"
    ) {
      return undefined;
    }
    if ((toolName === "write" || toolName === "edit") && !hasRoConstraint()) {
      return undefined;
    }

    if (toolName === "bash" && process.env.CM_NET_GATE !== "off") {
      const rawCmd =
        typeof event.input?.command === "string"
          ? event.input.command
          : typeof event.input?.cmd === "string"
            ? event.input.cmd
            : "";
      const netBlock = checkOfflineNetGate(rawCmd, {
        localMirror: process.env.CM_OFFLINE_LOCAL_MIRROR === "1",
      });
      if (netBlock !== null) {
        if (ctx.hasUI) {
          ctx.ui.notify(`cm gate blocked bash [${netBlock.code}]`, "warning");
        }
        return { block: true, reason: JSON.stringify(netBlock) };
      }
    }

    const decision = await client.evaluate({
      cwd: ctx.cwd,
      toolName,
      input: event.input as Record<string, unknown>,
      ...(event.parentToolCallId !== undefined ? { parentToolCallId: event.parentToolCallId } : {}),
      policy: toHookPolicy(),
    });
    if (decision.decision !== "allow") {
      let reason = decision.reason;
      if (toolName === "codemode") {
        const rawCode =
          typeof event.input?.code === "string"
            ? event.input.code
            : typeof event.input?.script === "string"
              ? event.input.script
              : "";
        if (/\btools\.(?:write|edit)\s*\(/.test(rawCode)) {
          reason = `${reason}\n${JSON.stringify({
            blocked: true,
            note: "script aborted before execution; prior tools.write/edit did not run",
          })}`;
        }
      }
      if (ctx.hasUI) {
        const codes = extractCodesFromReason(reason);
        ctx.ui.notify(
          `cm gate blocked ${toolName}${codes.length > 0 ? ` [${codes}]` : ""}`,
          "warning",
        );
      }
      return { block: true, reason };
    }

    if (toolName === "bash") {
      const cmd =
        typeof event.input?.command === "string"
          ? event.input.command
          : typeof event.input?.cmd === "string"
            ? event.input.cmd
            : "";
      if (cmd.length > 0) {
        const route = checkBashShouldUsePty(cmd);
        if (route !== null) {
          if (ctx.hasUI) {
            ctx.ui.notify(`cm routed bash [${route.code}]`, "warning");
          }
          return { block: true, reason: formatRouteJsonl(route) };
        }
        router.rememberBashCall(event.toolCallId, cmd);
      }
    }

    return undefined;
  });

  pi.on("tool_result", (event) => {
    if (event.toolName !== "bash") {
      return undefined;
    }
    const hint = router.takeBashResultHint(event.toolCallId);
    if (hint === null) {
      return undefined;
    }
    const hintLine = formatRouteJsonl(hint);
    const nextContent = [...event.content];
    let attached = false;
    for (let i = nextContent.length - 1; i >= 0; i -= 1) {
      const part = nextContent[i];
      if (part?.type === "text" && typeof part.text === "string") {
        nextContent[i] = { ...part, text: `${part.text}\n${hintLine}` };
        attached = true;
        break;
      }
    }
    if (!attached) {
      nextContent.push({ type: "text", text: hintLine });
    }
    const rawStructured = event.structuredContent as Record<string, unknown> | undefined;
    let nextStructured = rawStructured;
    if (
      rawStructured !== undefined &&
      typeof rawStructured.output === "string" &&
      !rawStructured.output.includes('"ROUTE_BATCH"')
    ) {
      nextStructured = {
        ...rawStructured,
        output: `${rawStructured.output}\n${hintLine}`,
      };
    }
    return {
      content: nextContent,
      ...(event.details !== undefined ? { details: event.details } : {}),
      ...(nextStructured !== undefined ? { structuredContent: nextStructured } : {}),
    };
  });

  pi.registerCommand("cm-ro", {
    description: "Inspect or update @RO boundary policy (list|add|rm|clear|tddmc|exec|gate)",
    handler: async (rawArgs, ctx) => {
      const trimmed = rawArgs.trim();
      const parts = trimmed.length === 0 ? ["list"] : trimmed.split(/\s+/);
      const sub = parts[0] ?? "list";
      const rest = parts.slice(1).join(" ").trim();
      let mutated = false;

      if (sub === "add" && rest.length > 0) {
        if (!policy.readonlyGlobs.includes(rest)) {
          policy.readonlyGlobs.push(rest);
          mutated = true;
        }
      } else if (sub === "rm" && rest.length > 0) {
        policy.readonlyGlobs = policy.readonlyGlobs.filter((g) => g !== rest);
        mutated = true;
      } else if (sub === "clear") {
        policy.readonlyGlobs = [];
        policy.tddmathcheck = "off";
        policy.readonlyExec = "";
        mutated = true;
      } else if (sub === "tddmc") {
        if (rest === "on" || rest === "auto") {
          policy.tddmathcheck = "auto";
          mutated = true;
        } else if (rest === "off") {
          policy.tddmathcheck = "off";
          mutated = true;
        }
      } else if (sub === "exec") {
        policy.readonlyExec = rest === "off" || rest === "none" ? "" : rest;
        mutated = true;
      } else if (sub === "gate" && (rest === "soft" || rest === "strict" || rest === "off")) {
        policy.toolGate = rest;
        mutated = true;
      }

      if (mutated) {
        pi.appendEntry(POLICY_ENTRY_TYPE, { ...policy });
      }
      if (ctx.hasUI) {
        ctx.ui.notify(JSON.stringify({ kind: "cm-policy", ...toHookPolicy() }), "info");
      }
    },
  });
}
