import { type ExpandArgsResult, expand } from "../ops/args.ts";
import { type ComposeResult, fuseRead, type ImmutableSnapshot } from "../ops/compose.ts";
import { type RepairOutcome, type RepairRequest, repairOnce } from "../ops/repair.ts";

export type IntentScope = Parameters<typeof expand>[0]["activeScope"];
export type IntentBinding = Parameters<typeof expand>[0]["candidates"][number];

export interface IntentPlanInput {
  readonly callId: string;
  readonly action: RepairRequest["action"];
  readonly rawInput: Readonly<Record<string, unknown>>;
  readonly vetoCodes: readonly string[];
  readonly candidates: readonly IntentBinding[];
  readonly activeScope: IntentScope;
  readonly nowUtc: string;
  readonly snapshot?: ImmutableSnapshot;
  readonly composeFilter?: {
    readonly literalPattern: string;
    readonly sliceStartLine: number;
    readonly sliceEndLine: number;
  };
}

export interface StagedIntent {
  readonly callId: string;
  readonly ok: boolean;
  readonly stagedAction: RepairRequest["action"];
  readonly stagedInput: Readonly<Record<string, unknown>>;
  readonly composedResult: ComposeResult | null;
  readonly executedSideEffects: number;
  readonly changed: boolean;
  readonly reason: string;
}

/** Expand omitted readonly arguments via A6 while preserving explicit overrides. */
export function expandInput(plan: IntentPlanInput): ExpandArgsResult {
  const actionKind =
    plan.action === "read" || plan.action === "log" || plan.action === "screen"
      ? "read"
      : plan.action === "write" || plan.action === "edit"
        ? "write"
        : "exec";
  return expand({
    actionKind,
    explicitArgs: plan.rawInput,
    candidates: plan.candidates,
    activeScope: plan.activeScope,
    nowUtc: plan.nowUtc,
  });
}

/** Build candidate normalized call and optional snapshot-pinned readonly composition without double execution. */
export function candidate(plan: IntentPlanInput): StagedIntent {
  const expanded = expandInput(plan);
  const workingInput = expanded.ok ? expanded.resolvedArgs : plan.rawInput;
  const primaryBinding = plan.candidates[0] ?? {
    refId: "unbound",
    canonicalTarget: "",
    scopeId: plan.activeScope.scopeId,
    actor: plan.activeScope.actor,
    cwd: plan.activeScope.cwd,
    epoch: plan.activeScope.epoch,
    requiredPermissions: ["read"] as const,
    compacted: true,
  };

  let composedResult: ComposeResult | null = null;
  if (plan.snapshot !== undefined && plan.composeFilter !== undefined) {
    composedResult = fuseRead({
      snapshot: plan.snapshot,
      activeScope: plan.activeScope,
      nowUtc: plan.nowUtc,
      literalPattern: plan.composeFilter.literalPattern,
      sliceStartLine: plan.composeFilter.sliceStartLine,
      sliceEndLine: plan.composeFilter.sliceEndLine,
    });
  }

  const repaired: RepairOutcome = repairOnce({
    action: plan.action,
    input: workingInput,
    vetoCodes: plan.vetoCodes,
    binding: primaryBinding,
    activeScope: plan.activeScope,
    nowUtc: plan.nowUtc,
  });

  const changed =
    repaired.ok && (repaired.repaired || (expanded.ok && !expanded.usedExplicitOverride));
  return {
    callId: plan.callId,
    ok: repaired.ok || (composedResult?.ok ?? false),
    stagedAction: plan.action,
    stagedInput: repaired.ok ? repaired.normalizedInput : plan.rawInput,
    composedResult,
    executedSideEffects: 0,
    changed,
    reason: repaired.ok ? repaired.reason : `passthrough: ${repaired.reason}`,
  };
}

/** Finalize an immutable candidate intent (strictly side-effect free). */
export function stage(plan: IntentPlanInput): StagedIntent {
  const built = candidate(plan);
  return { ...built, executedSideEffects: 0 };
}
