import {
  type AuthRequest,
  type IntentPlanInput,
  type ObserveInput,
  render,
  type SwitchRenderResult,
  selectPath,
} from "../policy/switch.ts";

export interface ScriptTreePayload {
  readonly parentCallId: string;
  readonly childCallId: string;
  readonly action: IntentPlanInput["action"];
  readonly input: Readonly<Record<string, unknown>>;
  readonly vetoCodes: readonly string[];
  readonly activeScope: IntentPlanInput["activeScope"];
  readonly nowUtc: string;
  readonly rawLines: readonly string[];
  readonly childErrorConsumedByParent: boolean;
  readonly budgetBytes: number;
}

/** Normalize parent-child scripted invocation into L2 plan & observe payloads. */
export function normalizeTree(payload: ScriptTreePayload): {
  readonly plan: IntentPlanInput;
  readonly observe: ObserveInput;
} {
  const plan: IntentPlanInput = {
    callId: payload.childCallId,
    action: payload.action,
    rawInput: payload.input,
    vetoCodes: payload.vetoCodes,
    candidates: [
      {
        refId: payload.childCallId,
        canonicalTarget: `tree:${payload.parentCallId}/${payload.childCallId}`,
        scopeId: payload.activeScope.scopeId,
        actor: payload.activeScope.actor,
        cwd: payload.activeScope.cwd,
        epoch: payload.activeScope.epoch,
        requiredPermissions: ["read"],
        compacted: false,
      },
    ],
    activeScope: payload.activeScope,
    nowUtc: payload.nowUtc,
  };
  const observe: ObserveInput = {
    eventId: `${payload.parentCallId}:${payload.childCallId}`,
    watchCtx: {
      jobId: payload.childCallId,
      batchId: payload.parentCallId,
      state: "RUNNING_CONFIRMED",
      eventSeq: 1,
      activeScope: payload.activeScope,
      expectedScope: {
        scopeId: payload.activeScope.scopeId,
        actor: payload.activeScope.actor,
        cwd: payload.activeScope.cwd,
        epoch: payload.activeScope.epoch,
      },
      nowUtc: payload.nowUtc,
    },
    watchEvent: "EXIT_OK",
    rawLines: payload.rawLines,
    baselineCompacted: false,
    budgetBytes: payload.budgetBytes,
    taskSucceededQuietly: false,
    childErrorConsumedByParent: payload.childErrorConsumedByParent,
  };
  return { plan, observe };
}

/** Invoke L3 switch on scripted sub-call tree (0 B added when child error already consumed). */
export function invokeTree(authReq: AuthRequest, payload: ScriptTreePayload): SwitchRenderResult {
  const norm = normalizeTree(payload);
  selectPath(authReq, norm.plan);
  return render(authReq, norm.plan, norm.observe);
}
