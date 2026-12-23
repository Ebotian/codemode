import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { findUpwardTddRoot } from "../../core/boundary.ts";
import type { DiagnosticCode } from "../../core/codes.ts";
import { type CmConfig, DEFAULT_CONFIG, loadConfig } from "../../core/config.ts";
import { type Diagnostic, sanitizeSingleLine } from "../../core/diagnostics/diagnostic.ts";

export const MAX_DENIAL_REASON_LEN = 2400;
export const TOOL_PRIORITY_CODES: readonly ("W203" | "W204")[] = ["W203", "W204"];

export function toPureAscii(text: string): string {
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

export function readStringField(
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

export function pickExistingDir(candidates: readonly (string | undefined)[]): string {
  for (const cand of candidates) {
    if (cand !== undefined && cand.length > 0 && existsSync(cand)) {
      return path.resolve(cand);
    }
  }
  return process.cwd();
}

export function resolveHookCwd(rawCwd: string | undefined): {
  readonly cwd: string;
  readonly cwdUncertain: boolean;
} {
  if (rawCwd === undefined) {
    return { cwd: process.cwd(), cwdUncertain: false };
  }
  if (rawCwd.trim().length === 0) {
    return { cwd: process.cwd(), cwdUncertain: true };
  }
  try {
    const st = statSync(rawCwd);
    if (st.isDirectory()) {
      return { cwd: path.resolve(rawCwd), cwdUncertain: false };
    }
  } catch (err) {
    void err;
  }
  return { cwd: path.resolve(rawCwd), cwdUncertain: true };
}

export function joinOsPath(cwd: string, target: string): string {
  if (path.isAbsolute(target)) return target;
  const trimmed = cwd.replace(/\/+$/, "");
  return `${trimmed.length > 0 ? trimmed : "/"}/${target}`;
}

export function isInsideDir(baseDir: string, absTarget: string): boolean {
  const rel = path.relative(baseDir, absTarget);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

export function findNearestExistingDir(targetPath: string): string | null {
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

export function findUpwardCmConfigDir(startDir: string): string | null {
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

export function resolveBaseDirForTarget(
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

export function shouldHookPromoteToolCode(code: "W203" | "W204", config: CmConfig): boolean {
  const diag = config.diagnostics;
  if (diag.error.includes(code)) return true;
  if (diag.off.includes(code) || diag.warn.includes(code)) return false;
  if (diag.off.includes("toolchain") || diag.warn.includes("toolchain")) return false;
  return true;
}

export function buildHookCommandConfig(config: CmConfig): CmConfig {
  if (config.toolPriority.mode === "off" || config.toolPriority.hookGate === "off") {
    return config;
  }
  const extraErrors: DiagnosticCode[] = [];
  for (const code of TOOL_PRIORITY_CODES) {
    if (shouldHookPromoteToolCode(code, config) && !config.diagnostics.error.includes(code)) {
      extraErrors.push(code);
    }
  }
  if (extraErrors.length === 0) {
    return config;
  }
  return {
    ...config,
    diagnostics: {
      ...config.diagnostics,
      error: [...config.diagnostics.error, ...extraErrors],
    },
  };
}

export function safeLoadConfig(dir: string): CmConfig {
  const res = loadConfig(dir);
  return res.ok ? res.config : DEFAULT_CONFIG;
}

export function readStdinUtf8():
  | { readonly ok: true; readonly data: string }
  | { readonly ok: false } {
  try {
    return { ok: true, data: readFileSync(0, "utf8") };
  } catch (err) {
    // Fail open if stdin cannot be read
    void err;
    return { ok: false };
  }
}

function buildReasonText(d: Diagnostic): string {
  const msg = sanitizeSingleLine(toPureAscii(d.message), 200);
  if (d.code === "E101") {
    return `sleep-poll forbidden (${msg}); await readiness or use cm_pty`;
  }
  if (d.code === "E301" || d.code === "E302" || d.code === "E303") {
    return `protected @RO path or approve forbidden (${msg})`;
  }
  return msg;
}

export function formatBlockedJsonl(
  diagnostics: readonly Diagnostic[],
  kind: "command" | "path" | "codemode",
  config: CmConfig,
): string {
  const errorDiags = diagnostics.filter((d) => d.severity === "error");
  const selected = (errorDiags.length > 0 ? errorDiags : diagnostics).slice(0, 8);
  const lines: string[] = [];

  for (const d of selected) {
    const isToolPrio = d.code === "W203" || d.code === "W204";
    const canExempt = kind !== "path" && isToolPrio && config.toolPriority.hookGate !== "strict";
    const includeCoords =
      d.span.startLine > 1 || (kind === "codemode" && (d.code === "E403" || d.code === "E004"));
    const entry: Record<string, unknown> = {
      blocked: true,
      code: d.code,
      ...(includeCoords ? { line: d.span.startLine } : {}),
      ...(kind === "codemode" && (d.code === "E403" || d.code === "E004")
        ? { col: d.span.startCol }
        : {}),
      reason: buildReasonText(d),
      ...(d.snippet !== undefined && d.snippet.length > 0
        ? { snippet: sanitizeSingleLine(toPureAscii(d.snippet), 80) }
        : {}),
      ...(d.fix !== undefined && d.fix.length > 0
        ? { fix: sanitizeSingleLine(toPureAscii(d.fix), 220) }
        : {}),
      ...(canExempt
        ? {
            exempt:
              kind === "codemode"
                ? `// cm-allow[${d.code}]: <reason>`
                : `# cm-allow[${d.code}]: <reason>`,
          }
        : {}),
    };
    lines.push(toPureAscii(JSON.stringify(entry)));
  }

  const joined = lines.join("\n");
  if (joined.length <= MAX_DENIAL_REASON_LEN) {
    return joined;
  }

  const kept: string[] = [];
  let used = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const omitted = lines.length - kept.length;
    const truncLine = JSON.stringify({ blocked: true, truncated: true, omitted });
    const addedLen = (kept.length > 0 ? 1 : 0) + line.length;
    if (used + addedLen + 1 + truncLine.length > MAX_DENIAL_REASON_LEN && kept.length > 0) {
      kept.push(truncLine);
      return kept.join("\n");
    }
    if (used + addedLen > MAX_DENIAL_REASON_LEN && kept.length === 0) {
      kept.push(JSON.stringify({ blocked: true, truncated: true, omitted: lines.length }));
      return kept.join("\n");
    }
    kept.push(line);
    used += addedLen;
  }
  return kept.join("\n");
}
