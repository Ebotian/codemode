import {
  type AuthRequest,
  type IntentPlanInput,
  type ObserveInput,
  render,
  type SwitchRenderResult,
  selectPath,
} from "../policy/switch.ts";

export interface DirectCallPayload {
  readonly callId: string;
  readonly action: IntentPlanInput["action"];
  readonly input: Readonly<Record<string, unknown>>;
  readonly vetoCodes: readonly string[];
  readonly activeScope: IntentPlanInput["activeScope"];
  readonly candidates: IntentPlanInput["candidates"];
  readonly nowUtc: string;
  readonly rawLines: readonly string[];
  readonly budgetBytes: number;
}

/** Normalize a synchronous direct tool call into L2 plan & observe payloads. */
export function normalizeDirect(payload: DirectCallPayload): {
  readonly plan: IntentPlanInput;
  readonly observe: ObserveInput;
} {
  const plan: IntentPlanInput = {
    callId: payload.callId,
    action: payload.action,
    rawInput: payload.input,
    vetoCodes: payload.vetoCodes,
    candidates: payload.candidates,
    activeScope: payload.activeScope,
    nowUtc: payload.nowUtc,
  };
  const observe: ObserveInput = {
    eventId: `${payload.callId}:obs`,
    watchCtx: {
      jobId: payload.callId,
      batchId: payload.callId,
      state: "IDLE",
      eventSeq: 0,
      activeScope: payload.activeScope,
      expectedScope: {
        scopeId: payload.activeScope.scopeId,
        actor: payload.activeScope.actor,
        cwd: payload.activeScope.cwd,
        epoch: payload.activeScope.epoch,
      },
      nowUtc: payload.nowUtc,
    },
    watchEvent: "PROGRESS_BYTES",
    rawLines: payload.rawLines,
    baselineCompacted: false,
    budgetBytes: payload.budgetBytes,
    taskSucceededQuietly: true,
    childErrorConsumedByParent: false,
  };
  return { plan, observe };
}

/** Invoke L3 switch exclusively on direct synchronous host path (default 0 B bypass when uncertified). */
export function invokeDirect(authReq: AuthRequest, payload: DirectCallPayload): SwitchRenderResult {
  const norm = normalizeDirect(payload);
  selectPath(authReq, norm.plan);
  return render(authReq, norm.plan, norm.observe);
}
