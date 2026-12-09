import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { findUpwardTddRoot } from "../core/boundary.ts";
import { DEFAULT_CONFIG, loadConfig } from "../core/config.ts";
import { type Diagnostic, renderDiagnosticsAscii } from "../core/diagnostic.ts";
import { evaluateCommand, evaluatePathWrite } from "../core/engine.ts";

export type AgyHookDecision =
  | { readonly decision: "allow" }
  | { readonly decision: "deny"; readonly reason: string };

interface AgyHookPayload {
  readonly cwd?: string;
  readonly workspacePaths?: readonly string[];
  readonly toolCall?: {
    readonly name?: string;
    readonly args?: Record<string, unknown>;
  };
}

const MAX_DENIAL_REASON_LEN = 2400;

function toPureAscii(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || (code >= 0x20 && code <= 0x7e)) {
      out += text[i] ?? "";
    } else if (code !== 0x0d) {
      out += "?";
    }
  }
  return out;
}

function readStringField(
  obj: Record<string, unknown> | undefined,
  keys: readonly string[],
): string {
  if (obj === undefined) return "";
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string" && val.length > 0) {
      return val;
    }
  }
  return "";
}

function pickExistingDir(candidates: readonly (string | undefined)[]): string {
  for (const cand of candidates) {
    if (cand !== undefined && cand.length > 0 && existsSync(cand)) {
      return path.resolve(cand);
    }
  }
  return process.cwd();
}

function isInsideDir(baseDir: string, absTarget: string): boolean {
  const rel = path.relative(baseDir, absTarget);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function findNearestExistingDir(targetPath: string): string | null {
  let cur = path.dirname(path.resolve(targetPath));
  while (true) {
    if (existsSync(cur)) {
      return cur;
    }
    const parent = path.dirname(cur);
    if (parent === cur) {
      return null;
    }
    cur = parent;
  }
}

function findUpwardCmConfigDir(startDir: string): string | null {
  let cur = path.resolve(startDir);
  while (true) {
    if (existsSync(path.join(cur, "cm.config.json"))) {
      return cur;
    }
    const parent = path.dirname(cur);
    if (parent === cur) {
      return null;
    }
    cur = parent;
  }
}

function resolveBaseDirForTarget(
  absTarget: string,
  fallbackCwd: string,
  workspacePaths: readonly string[],
): string {
  const targetDir = findNearestExistingDir(absTarget);
  if (targetDir !== null) {
    const tddRoot = findUpwardTddRoot(targetDir);
    if (tddRoot !== null) {
      return tddRoot;
    }
    const cfgDir = findUpwardCmConfigDir(targetDir);
    if (cfgDir !== null) {
      return cfgDir;
    }
  }
  for (const ws of workspacePaths) {
    if (ws.length > 0 && existsSync(ws)) {
      const resolvedWs = path.resolve(ws);
      if (isInsideDir(resolvedWs, absTarget)) {
        return resolvedWs;
      }
    }
  }
  if (isInsideDir(fallbackCwd, absTarget)) {
    return fallbackCwd;
  }
  return targetDir ?? fallbackCwd;
}

function formatDenialReason(diagnostics: readonly Diagnostic[], kind: "command" | "path"): string {
  const errorDiags = diagnostics.filter((d) => d.severity === "error");
  const selected = (errorDiags.length > 0 ? errorDiags : diagnostics).slice(0, 8);
  const parts: string[] = [renderDiagnosticsAscii(selected)];

  const codes = new Set(selected.map((d) => d.code));
  if (kind === "command" && codes.has("E101")) {
    parts.push(
      "AGY hint[E101]: do not sleep-poll in shell; wait for reactive task completion notification, use the schedule tool, or run an explicit readiness check.",
    );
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

function safeLoadConfig(dir: string) {
  const res = loadConfig(dir);
  return res.ok ? res.config : DEFAULT_CONFIG;
}

export function evaluateAgyHookInput(rawStdin: string): AgyHookDecision {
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
    const verdict = evaluateCommand({ command: cmd, cwd }, config);
    if (verdict.ok) {
      return { decision: "allow" };
    }
    return {
      decision: "deny",
      reason: formatDenialReason(verdict.diagnostics, "command"),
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
      reason: formatDenialReason(verdict.diagnostics, "path"),
    };
  }

  return { decision: "allow" };
}

export function runAgyHook(): number {
  let raw = "";
  try {
    raw = readFileSync(0, "utf8");
  } catch (err) {
    // Fail open if stdin cannot be read
    void err;
    process.stdout.write(`${JSON.stringify({ decision: "allow" })}\n`);
    return 0;
  }
  const decision = evaluateAgyHookInput(raw);
  process.stdout.write(`${JSON.stringify(decision)}\n`);
  return 0;
}
