import path from "node:path";
import type { CmConfig } from "../core/config.ts";
import { type Diagnostic, renderDiagnosticsAscii } from "../core/diagnostic.ts";
import { evaluateCommand, evaluatePathWrite } from "../core/engine.ts";
import type { ToolAvailabilityOverride } from "../core/tool-probe.ts";
import {
  buildHookCommandConfig,
  MAX_DENIAL_REASON_LEN,
  pickExistingDir,
  readStdinUtf8,
  readStringField,
  resolveBaseDirForTarget,
  safeLoadConfig,
  TOOL_PRIORITY_CODES,
  toPureAscii,
} from "./hook-common.ts";

export type AgyHookDecision =
  { readonly decision: "allow" } | { readonly decision: "deny"; readonly reason: string };

interface AgyHookPayload {
  readonly cwd?: string;
  readonly workspacePaths?: readonly string[];
  readonly toolCall?: {
    readonly name?: string;
    readonly args?: Record<string, unknown>;
  };
}

function formatDenialReason(
  diagnostics: readonly Diagnostic[],
  kind: "command" | "path",
  config: CmConfig,
): string {
  const errorDiags = diagnostics.filter((d) => d.severity === "error");
  const selected = (errorDiags.length > 0 ? errorDiags : diagnostics).slice(0, 8);
  const parts: string[] = [renderDiagnosticsAscii(selected)];

  const codes = new Set(selected.map((d) => d.code));
  if (kind === "command" && codes.has("E101")) {
    parts.push(
      "AGY hint[E101]: do not sleep-poll in shell; wait for reactive task completion notification, use the schedule tool, or run an explicit readiness check.",
    );
  }
  if (kind === "command" && (codes.has("W203") || codes.has("W204"))) {
    const triggered = TOOL_PRIORITY_CODES.filter((c) => codes.has(c)).join(",");
    if (config.toolPriority.hookGate === "strict") {
      parts.push(
        "AGY hint[W203/W204]: human policy enforces optimal tool priority (hookGate=strict); apply fix[...] above.",
      );
    } else {
      parts.push(
        `AGY hint[W203/W204]: apply fix[...] when suitable, or self-exempt with reason by appending '# cm-allow[${triggered}]: <reason>' (use 'rg -F' for literal/comment search).`,
      );
    }
  }
  if (kind === "path" || codes.has("E301") || codes.has("E302") || codes.has("E303")) {
    parts.push(
      "AGY hint[E3xx]: gatekeeper/sidecar configs (.tddmc, cm.config.json, approve) and shell writes to @RO are forbidden.",
    );
  }

  let reason = toPureAscii(parts.join("\n"));
  if (reason.length > MAX_DENIAL_REASON_LEN) {
    reason = `${reason.slice(0, MAX_DENIAL_REASON_LEN - 16)}\n... (truncated)`;
  }
  return reason;
}

export function evaluateAgyHookInput(
  rawStdin: string,
  availableTools?: ToolAvailabilityOverride,
): AgyHookDecision {
  if (rawStdin.trim().length === 0) {
    return { decision: "allow" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawStdin);
  } catch (err) {
    // Fail open if hook receives malformed JSON on stdin
    void err;
    return { decision: "allow" };
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { decision: "allow" };
  }

  const input = parsed as AgyHookPayload;
  const toolName = input.toolCall?.name;
  const args = input.toolCall?.args;
  const workspacePaths = Array.isArray(input.workspacePaths)
    ? input.workspacePaths.filter((p): p is string => typeof p === "string")
    : [];
  const cwd = pickExistingDir([input.cwd, workspacePaths[0]]);

  if (toolName === "run_command") {
    const cmd = readStringField(args, ["CommandLine", "command"]);
    if (cmd.trim().length === 0) {
      return { decision: "allow" };
    }
    const config = safeLoadConfig(cwd);
    const hookConfig = buildHookCommandConfig(config);
    const verdict = evaluateCommand(
      {
        command: cmd,
        cwd,
        ...(availableTools !== undefined ? { availableTools } : {}),
      },
      hookConfig,
    );
    if (verdict.ok) {
      return { decision: "allow" };
    }
    return {
      decision: "deny",
      reason: formatDenialReason(verdict.diagnostics, "command", hookConfig),
    };
  }

  if (toolName === "write_file" || toolName === "edit_file") {
    const rawTarget = readStringField(args, ["Path", "path", "TargetFile"]);
    if (rawTarget.trim().length === 0) {
      return { decision: "allow" };
    }
    const absTarget = path.resolve(cwd, rawTarget);
    const baseDir = resolveBaseDirForTarget(absTarget, cwd, workspacePaths);
    const config = safeLoadConfig(baseDir);
    const verdict = evaluatePathWrite({ filePath: absTarget, cwd: baseDir }, config);
    if (verdict.ok) {
      return { decision: "allow" };
    }
    return {
      decision: "deny",
      reason: formatDenialReason(verdict.diagnostics, "path", config),
    };
  }

  return { decision: "allow" };
}

export function runAgyHook(): number {
  const stdin = readStdinUtf8();
  if (!stdin.ok) {
    process.stdout.write(`${JSON.stringify({ decision: "allow" })}\n`);
    return 0;
  }
  const decision = evaluateAgyHookInput(stdin.data);
  process.stdout.write(`${JSON.stringify(decision)}\n`);
  return 0;
}
