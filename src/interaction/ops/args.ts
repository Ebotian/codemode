import { bindObject, type ObjectBinding, type ScopeEpoch } from "../base/scope.ts";

export interface ExpandArgsRequest {
  readonly actionKind: "read" | "write" | "exec";
  readonly explicitArgs: Readonly<Record<string, unknown>>;
  readonly candidates: readonly ObjectBinding[];
  readonly activeScope: ScopeEpoch;
  readonly nowUtc: string;
}

export interface ExpandArgsResult {
  readonly ok: boolean;
  readonly resolvedArgs: Readonly<Record<string, unknown>>;
  readonly expandedTarget: string | null;
  readonly usedExplicitOverride: boolean;
  readonly reason: string;
}

/** Resolve unique candidate binding inside current scope after checking read-only safety & compaction. */
export function bindingSet(req: ExpandArgsRequest): {
  readonly ok: boolean;
  readonly binding?: ObjectBinding;
  readonly reason: string;
} {
  if (req.actionKind !== "read") {
    return {
      ok: false,
      reason: `scoped arg expansion forbidden for non-readonly action '${req.actionKind}'`,
    };
  }
  const bound = bindObject(req.candidates, req.activeScope, req.nowUtc);
  if (!bound.ok) return { ok: false, reason: bound.reason };
  return { ok: true, binding: bound.binding, reason: "unique binding resolved" };
}

/**
 * Expand omitted readonly target from unique binding; explicit argument ALWAYS wins.
 * Rejects compaction-evicted refs, cross-actor/cross-cwd leakage, and ambiguity.
 */
export function expand(req: ExpandArgsRequest): ExpandArgsResult {
  const explicitTarget = req.explicitArgs.target;
  if (typeof explicitTarget === "string" && explicitTarget.trim().length > 0) {
    return {
      ok: true,
      resolvedArgs: { ...req.explicitArgs, target: explicitTarget },
      expandedTarget: explicitTarget,
      usedExplicitOverride: true,
      reason: "explicit target takes strict precedence",
    };
  }

  const resolved = bindingSet(req);
  if (!resolved.ok || resolved.binding === undefined) {
    return {
      ok: false,
      resolvedArgs: req.explicitArgs,
      expandedTarget: null,
      usedExplicitOverride: false,
      reason: resolved.reason,
    };
  }

  return {
    ok: true,
    resolvedArgs: { ...req.explicitArgs, target: resolved.binding.canonicalTarget },
    expandedTarget: resolved.binding.canonicalTarget,
    usedExplicitOverride: false,
    reason: `expanded unique binding ${resolved.binding.refId}`,
  };
}
