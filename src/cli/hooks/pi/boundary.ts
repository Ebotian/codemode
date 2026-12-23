import { statSync } from "node:fs";
import path from "node:path";
import {
  type BoundaryContext,
  buildBoundaryContext,
  createPermissiveBoundary,
  findUpwardTddRoot,
  type ReadonlyCheckFn,
} from "../../../core/boundary.ts";
import type { PiHookPolicy } from "./policy.ts";

export const READONLY_EXEC_TIMEOUT_MS = 3000;

export interface CachedTddEntry {
  readonly manifestMtimeMs: number | null;
  readonly boundary: BoundaryContext | null;
}

export interface CachedReadonlyVerdict {
  readonly blocked: boolean;
  readonly reason?: string;
}

export function resolveTddBoundary(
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

export function createReadonlyExecCheck(execCmd: string, cwd: string): ReadonlyCheckFn {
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

export async function runReadonlyExecAsync(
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

export function buildPiBoundary(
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
