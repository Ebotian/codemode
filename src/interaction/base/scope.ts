import type { TriState } from "./types.ts";

export type { TriState };

export type Permission = "read" | "write" | "exec";

/** Discrete execution scope & epoch contract guarding cache/arg/snapshot reuse. */
export interface ScopeEpoch {
  readonly scopeId: string;
  readonly actor: string;
  readonly cwd: string;
  readonly epoch: number;
  readonly permissions: ReadonlySet<Permission>;
  readonly expiresAtUtc: string;
}

/** Unique object binding record scoped to an actor, workspace directory, and epoch. */
export interface ObjectBinding {
  readonly refId: string;
  readonly canonicalTarget: string;
  readonly scopeId: string;
  readonly actor: string;
  readonly cwd: string;
  readonly epoch: number;
  readonly requiredPermissions: readonly Permission[];
  readonly compacted: boolean;
}

export function isExpired(scope: ScopeEpoch, nowUtc: string): boolean {
  return scope.expiresAtUtc <= nowUtc;
}

export function hasPermission(scope: ScopeEpoch, perm: Permission): boolean {
  return scope.permissions.has(perm);
}

/**
 * Check exact epoch & identity compatibility between an active execution scope
 * and a candidate or historical scope snapshot (optionally checking expiry & permissions).
 */
export function sameEpoch(
  current: ScopeEpoch,
  expected: Pick<ScopeEpoch, "scopeId" | "actor" | "cwd" | "epoch">,
  requiredPermissions: readonly Permission[] = [],
  nowUtc?: string,
): boolean {
  if (current.scopeId !== expected.scopeId) return false;
  if (current.actor !== expected.actor) return false;
  if (current.cwd !== expected.cwd) return false;
  if (current.epoch !== expected.epoch || current.epoch < 0) return false;
  if (nowUtc !== undefined && isExpired(current, nowUtc)) return false;
  for (const perm of requiredPermissions) {
    if (!hasPermission(current, perm)) return false;
  }
  return true;
}

export type BindResult =
  | { readonly ok: true; readonly binding: ObjectBinding }
  | { readonly ok: false; readonly reason: string };

/**
 * Uniquely bind a candidate object inside the active ScopeEpoch.
 * Rejects compaction-evicted refs, zero matches, or >1 ambiguous candidates.
 */
export function bindObject(
  candidates: readonly ObjectBinding[],
  active: ScopeEpoch,
  nowUtc?: string,
): BindResult {
  const valid: ObjectBinding[] = [];
  for (const c of candidates) {
    if (c.compacted) continue;
    const match = sameEpoch(
      active,
      { scopeId: c.scopeId, actor: c.actor, cwd: c.cwd, epoch: c.epoch },
      c.requiredPermissions,
      nowUtc,
    );
    if (match) valid.push(c);
  }
  if (valid.length === 0) {
    return { ok: false, reason: "no valid uncompacted binding in current scope epoch" };
  }
  if (valid.length > 1) {
    return {
      ok: false,
      reason: `ambiguous object binding: ${valid.length} candidates in active scope`,
    };
  }
  const only = valid[0];
  if (only === undefined) {
    return { ok: false, reason: "internal missing unique candidate" };
  }
  return { ok: true, binding: only };
}
