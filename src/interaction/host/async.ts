import {
  type AuthRequest,
  type IntentPlanInput,
  type ObserveInput,
  render,
  type SwitchRenderResult,
  selectPath,
} from "../policy/switch.ts";

export interface AsyncJobPayload {
  readonly jobId: string;
  readonly batchId: string;
  readonly watchState: ObserveInput["watchCtx"]["state"];
  readonly watchEvent: ObserveInput["watchEvent"];
  readonly eventSeq: number;
  readonly activeScope: IntentPlanInput["activeScope"];
  readonly expectedEpoch: number;
  readonly nowUtc: string;
  readonly rawLines: readonly string[];
  readonly baselineText?: string;
  readonly budgetBytes: number;
}

/** Normalize an asynchronous PTY/background job tick into L2 plan & observe payloads. */
export function normalizeJob(payload: AsyncJobPayload): {
  readonly plan: IntentPlanInput;
  readonly observe: ObserveInput;
} {
  const plan: IntentPlanInput = {
    callId: payload.jobId,
    action: "log",
    rawInput: {},
    vetoCodes: [],
    candidates: [
      {
        refId: payload.jobId,
        canonicalTarget: `job:${payload.jobId}`,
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
    eventId: `${payload.jobId}:${payload.eventSeq}`,
    watchCtx: {
      jobId: payload.jobId,
      batchId: payload.batchId,
      state: payload.watchState,
      eventSeq: payload.eventSeq,
      activeScope: payload.activeScope,
      expectedScope: {
        scopeId: payload.activeScope.scopeId,
        actor: payload.activeScope.actor,
        cwd: payload.activeScope.cwd,
        epoch: payload.expectedEpoch,
      },
      nowUtc: payload.nowUtc,
    },
    watchEvent: payload.watchEvent,
    rawLines: payload.rawLines,
    ...(payload.baselineText !== undefined ? { baselineText: payload.baselineText } : {}),
    baselineCompacted: false,
    budgetBytes: payload.budgetBytes,
    taskSucceededQuietly: false,
    childErrorConsumedByParent: false,
  };
  return { plan, observe };
}

/** Invoke L3 switch on async stream/job host boundary (honoring write=unknown & silence invariants). */
export function invokeJob(authReq: AuthRequest, payload: AsyncJobPayload): SwitchRenderResult {
  const norm = normalizeJob(payload);
  selectPath(authReq, norm.plan);
  return render(authReq, norm.plan, norm.observe);
}
