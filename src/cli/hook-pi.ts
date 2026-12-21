import { statSync } from "node:fs";
import path from "node:path";
import * as readline from "node:readline";
import {
  type BoundaryContext,
  buildBoundaryContext,
  createPermissiveBoundary,
  findUpwardTddRoot,
  type ReadonlyCheckFn,
} from "../core/boundary.ts";
import { type CmConfig, DEFAULT_CONFIG, type ToolPriorityHookGate } from "../core/config.ts";
import { evaluateCodemode, evaluateCommand, evaluatePathWrite } from "../core/engine.ts";
import {
  createHostToolAvailability,
  createSetToolAvailability,
  type ToolAvailabilityOverride,
} from "../core/tool-probe.ts";
import {
  buildHookCommandConfig,
  formatDiagnosticsJsonlRfc2119,
  pickExistingDir,
  readStdinUtf8,
  readStringField,
} from "./hook-common.ts";

export interface PiHookPolicy {
  readonly readonlyGlobs?: readonly string[];
  readonly tddmathcheck?: "off" | "auto";
  readonly readonlyExec?: string;
  readonly toolGate?: ToolPriorityHookGate;
  readonly forbidShell?: boolean;
  readonly availableTools?: readonly string[];
}

export interface PiHookPayload {
  readonly id?: string | number;
  readonly cwd?: string;
  readonly toolName?: string;
  readonly input?: Record<string, unknown>;
  readonly parentToolCallId?: string;
  readonly policy?: PiHookPolicy;
}

export type PiHookDecision =
  | { readonly id?: string | number; readonly decision: "allow" }
  | { readonly id?: string | number; readonly decision: "deny"; readonly reason: string };

const READONLY_EXEC_TIMEOUT_MS = 3000;

interface CachedTddEntry {
  readonly manifestMtimeMs: number | null;
  readonly boundary: BoundaryContext | null;
}

export interface CachedReadonlyVerdict {
  readonly blocked: boolean;
  readonly reason?: string;
}

export interface PiHookEvalContext {
  readonly availableTools?: ToolAvailabilityOverride;
  readonly tddCache?: Map<string, CachedTddEntry>;
}

function withId(
  id: string | number | undefined,
  res: { readonly decision: "allow" } | { readonly decision: "deny"; readonly reason: string },
): PiHookDecision {
  return id !== undefined ? { id, ...res } : res;
}

function normalizeGlobs(raw: readonly string[] | undefined): readonly string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((g) => (typeof g === "string" ? g.trim() : "")).filter((g) => g.length > 0);
}

function normalizeToolGate(raw: unknown): ToolPriorityHookGate {
  if (raw === "strict" || raw === "off" || raw === "soft") {
    return raw;
  }
  return "soft";
}

function resolvePolicyAvailableTools(
  policy: PiHookPolicy | undefined,
  fallback?: ToolAvailabilityOverride,
): ToolAvailabilityOverride | undefined {
  if (!Array.isArray(policy?.availableTools)) {
    return fallback;
  }
  const items = policy.availableTools
    .map((t) => (typeof t === "string" ? t.trim() : ""))
    .filter((t) => t.length > 0);
  return createSetToolAvailability(items);
}

function buildPiConfig(policy: PiHookPolicy | undefined, globs: readonly string[]): CmConfig {
  const toolGate = normalizeToolGate(policy?.toolGate);
  const tddMode = policy?.tddmathcheck === "auto" ? "auto" : "off";
  return {
    ...DEFAULT_CONFIG,
    readonly: globs,
    boundary: { contractEdit: "strict" },
    codemode: { forbidShell: policy?.forbidShell === true },
    tddmathcheck: tddMode,
    toolPriority: {
      ...DEFAULT_CONFIG.toolPriority,
      hookGate: toolGate,
    },
  };
}

function resolveTddBoundary(
  cwd: string,
  tddCache?: Map<string, CachedTddEntry>,
): BoundaryContext | null {
  const tddRoot = findUpwardTddRoot(cwd);
  if (tddRoot === null) {
    return null;
  }
  const manifestPath = path.join(tddRoot, ".tddmc", "manifest.json");
  let mtimeMs: number | null = null;
  try {
    mtimeMs = statSync(manifestPath).mtimeMs;
  } catch (err) {
    void err;
    mtimeMs = null;
  }
  const cached = tddCache?.get(tddRoot);
  if (cached !== undefined && cached.manifestMtimeMs === mtimeMs) {
    return cached.boundary;
  }
  const built = buildBoundaryContext(cwd, [], "auto");
  const boundary = built.ok ? built.boundary : null;
  tddCache?.set(tddRoot, { manifestMtimeMs: mtimeMs, boundary });
  return boundary;
}

function createReadonlyExecCheck(execCmd: string, cwd: string): ReadonlyCheckFn {
  const verdictCache = new Map<string, CachedReadonlyVerdict>();
  return (absTarget) => {
    const cached = verdictCache.get(absTarget);
    if (cached !== undefined) {
      return cached;
    }
    try {
      const proc = Bun.spawnSync(["sh", "-c", `${execCmd} "$1"`, "_", absTarget], {
        cwd,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        timeout: READONLY_EXEC_TIMEOUT_MS,
      });
      if (proc.exitCode === 0) {
        const allow = { blocked: false } as const;
        verdictCache.set(absTarget, allow);
        return allow;
      }
      const outMsg = (proc.stdout ?? "").toString().trim();
      const errMsg = (proc.stderr ?? "").toString().trim();
      const reason = outMsg || errMsg || `blocked by --cm-ro-exec (exit ${proc.exitCode})`;
      const deny = { blocked: true, reason } as const;
      verdictCache.set(absTarget, deny);
      return deny;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const deny = { blocked: true, reason: `readonly-exec error: ${msg}` } as const;
      verdictCache.set(absTarget, deny);
      return deny;
    }
  };
}

async function runReadonlyExecAsync(
  execCmd: string,
  cwd: string,
  absTarget: string,
  cache: Map<string, CachedReadonlyVerdict>,
): Promise<void> {
  if (cache.has(absTarget)) return;
  let killTimer: ReturnType<typeof setTimeout> | null = null;
  let timedOut = false;
  try {
    const proc = Bun.spawn(["sh", "-c", `${execCmd} "$1"`, "_", absTarget], {
      cwd,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    killTimer = setTimeout(() => {
      timedOut = true;
      try {
        proc.kill();
      } catch (err) {
        void err;
      }
    }, READONLY_EXEC_TIMEOUT_MS);
    const [exitCode, outText, errText] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    clearTimeout(killTimer);
    killTimer = null;
    if (timedOut) {
      cache.set(absTarget, {
        blocked: true,
        reason: `readonly-exec timed out after ${READONLY_EXEC_TIMEOUT_MS}ms`,
      });
      return;
    }
    if (exitCode === 0) {
      cache.set(absTarget, { blocked: false });
      return;
    }
    const reason = outText.trim() || errText.trim() || `blocked by --cm-ro-exec (exit ${exitCode})`;
    cache.set(absTarget, { blocked: true, reason });
  } catch (err) {
    if (killTimer !== null) clearTimeout(killTimer);
    const msg = err instanceof Error ? err.message : String(err);
    cache.set(absTarget, { blocked: true, reason: `readonly-exec error: ${msg}` });
  }
}

function buildPiBoundary(
  cwd: string,
  policy: PiHookPolicy | undefined,
  globs: readonly string[],
  tddCache?: Map<string, CachedTddEntry>,
  roCheckOverride?: ReadonlyCheckFn,
): { readonly boundary: BoundaryContext; readonly hasRoConstraint: boolean } {
  const tddEnabled = policy?.tddmathcheck === "auto";
  const tddBoundary = tddEnabled ? resolveTddBoundary(cwd, tddCache) : null;
  const execCmd = typeof policy?.readonlyExec === "string" ? policy.readonlyExec.trim() : "";
  const readonlyCheck =
    roCheckOverride ?? (execCmd.length > 0 ? createReadonlyExecCheck(execCmd, cwd) : undefined);
  const hasRoConstraint = globs.length > 0 || tddBoundary !== null || readonlyCheck !== undefined;
  const boundary = createPermissiveBoundary(cwd, {
    configGlobs: globs,
    tddBoundary,
    permissiveRw: !tddEnabled || tddBoundary === null,
    ...(readonlyCheck !== undefined ? { readonlyCheck } : {}),
  });
  return { boundary, hasRoConstraint };
}

function parsePiHookPayload(rawStdin: string): PiHookPayload | null {
  if (rawStdin.trim().length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(rawStdin);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    return parsed as PiHookPayload;
  } catch (err) {
    // Fail open if hook receives malformed JSON
    void err;
    return null;
  }
}

function evaluateParsedPiPayload(
  payload: PiHookPayload,
  ctx?: PiHookEvalContext,
  roCheckOverride?: ReadonlyCheckFn,
): PiHookDecision {
  const reqId =
    typeof payload.id === "string" || typeof payload.id === "number" ? payload.id : undefined;
  const toolName = payload.toolName;
  if (
    toolName !== "bash" &&
    toolName !== "write" &&
    toolName !== "edit" &&
    toolName !== "codemode"
  ) {
    return withId(reqId, { decision: "allow" });
  }

  const input = payload.input;
  const cwd = pickExistingDir([payload.cwd]);
  const globs = normalizeGlobs(payload.policy?.readonlyGlobs);
  const config = buildPiConfig(payload.policy, globs);
  const { boundary, hasRoConstraint } = buildPiBoundary(
    cwd,
    payload.policy,
    globs,
    ctx?.tddCache,
    roCheckOverride,
  );

  if (toolName === "write" || toolName === "edit") {
    if (!hasRoConstraint) {
      return withId(reqId, { decision: "allow" });
    }
    const rawTarget = readStringField(input, ["path", "filePath", "Path"]);
    if (rawTarget.trim().length === 0) {
      return withId(reqId, { decision: "allow" });
    }
    const absTarget = path.resolve(cwd, rawTarget);
    const verdict = evaluatePathWrite(
      { filePath: absTarget, cwd, boundary, mode: "strict" },
      config,
    );
    if (verdict.ok) {
      return withId(reqId, { decision: "allow" });
    }
    return withId(reqId, {
      decision: "deny",
      reason: formatDiagnosticsJsonlRfc2119(verdict.diagnostics, "path", config),
    });
  }

  const hookConfig = buildHookCommandConfig(config);
  const availableTools = resolvePolicyAvailableTools(payload.policy, ctx?.availableTools);

  if (toolName === "bash") {
    const cmd = readStringField(input, ["command", "cmd", "CommandLine"]);
    if (cmd.trim().length === 0) {
      return withId(reqId, { decision: "allow" });
    }
    const verdict = evaluateCommand(
      {
        command: cmd,
        cwd,
        boundary,
        ...(availableTools !== undefined ? { availableTools } : {}),
      },
      hookConfig,
    );
    if (verdict.ok) {
      return withId(reqId, { decision: "allow" });
    }
    return withId(reqId, {
      decision: "deny",
      reason: formatDiagnosticsJsonlRfc2119(verdict.diagnostics, "command", hookConfig),
    });
  }

  // Layer 1 preflight: codemode script
  const code = readStringField(input, ["code", "script"]);
  if (code.trim().length === 0) {
    return withId(reqId, { decision: "allow" });
  }
  const verdict = evaluateCodemode(
    {
      code,
      sourceName: "codemode.js",
      cwd,
      boundary,
      allowDynamicShell: true,
      checkStaticPathWrites: hasRoConstraint,
      ...(availableTools !== undefined ? { availableTools } : {}),
    },
    hookConfig,
  );
  if (verdict.ok) {
    return withId(reqId, { decision: "allow" });
  }
  return withId(reqId, {
    decision: "deny",
    reason: formatDiagnosticsJsonlRfc2119(verdict.diagnostics, "codemode", hookConfig),
  });
}

export function evaluatePiHookInput(rawStdin: string, ctx?: PiHookEvalContext): PiHookDecision {
  const payload = parsePiHookPayload(rawStdin);
  if (payload === null) return { decision: "allow" };
  return evaluateParsedPiPayload(payload, ctx);
}

export async function evaluatePiHookInputAsync(
  rawStdin: string,
  ctx?: PiHookEvalContext,
): Promise<PiHookDecision> {
  const payload = parsePiHookPayload(rawStdin);
  if (payload === null) return { decision: "allow" };
  const execCmd =
    typeof payload.policy?.readonlyExec === "string" ? payload.policy.readonlyExec.trim() : "";
  if (execCmd.length === 0) {
    return evaluateParsedPiPayload(payload, ctx);
  }
  const roCache = new Map<string, CachedReadonlyVerdict>();
  const pendingTargets = new Set<string>();
  const recordingCheck: ReadonlyCheckFn = (absTarget) => {
    const cached = roCache.get(absTarget);
    if (cached !== undefined) return cached;
    pendingTargets.add(absTarget);
    return { blocked: false };
  };
  const pass1 = evaluateParsedPiPayload(payload, ctx, recordingCheck);
  if (pendingTargets.size === 0) {
    return pass1;
  }
  const cwd = pickExistingDir([payload.cwd]);
  await Promise.all(
    [...pendingTargets].map((target) => runReadonlyExecAsync(execCmd, cwd, target, roCache)),
  );
  const cacheOnlyCheck: ReadonlyCheckFn = (absTarget) =>
    roCache.get(absTarget) ?? { blocked: false };
  return evaluateParsedPiPayload(payload, ctx, cacheOnlyCheck);
}

export function runPiHook(): number {
  const stdin = readStdinUtf8();
  if (!stdin.ok) {
    process.stdout.write(`${JSON.stringify({ decision: "allow" })}\n`);
    return 0;
  }
  const decision = evaluatePiHookInput(stdin.data);
  process.stdout.write(`${JSON.stringify(decision)}\n`);
  return 0;
}

export async function runPiHookServer(): Promise<number> {
  const availableTools = createHostToolAvailability();
  const tddCache = new Map<string, CachedTddEntry>();
  const ctx: PiHookEvalContext = { availableTools, tddCache };
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });
  const inFlight = new Set<Promise<void>>();
  for await (const line of rl) {
    if (line.trim().length === 0) continue;
    const task = evaluatePiHookInputAsync(line, ctx)
      .catch((): PiHookDecision => ({ decision: "allow" }))
      .then((decision) => {
        process.stdout.write(`${JSON.stringify(decision)}\n`);
      })
      .finally(() => {
        inFlight.delete(task);
      });
    inFlight.add(task);
  }
  await Promise.all(inFlight);
  return 0;
}
