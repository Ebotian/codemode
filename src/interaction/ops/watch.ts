import { type ScopeEpoch, sameEpoch } from "../base/scope.ts";

export type WatchFsmState =
  | "IDLE"
  | "WRITING_UNCONFIRMED"
  | "RUNNING_CONFIRMED"
  | "NEED_INPUT"
  | "TERMINATED_OK"
  | "TERMINATED_ERR"
  | "STREAM_CLOSED";

export type WatchEventKind =
  | "SEND_WRITE"
  | "RECEIPT_ACK"
  | "DISCONNECT"
  | "PROMPT_INPUT"
  | "PROGRESS_BYTES"
  | "SILENCE_TIMEOUT"
  | "EXIT_OK"
  | "EXIT_ERR"
  | "EOF";

export interface WatchContext {
  readonly jobId: string;
  readonly batchId: string;
  readonly state: WatchFsmState;
  readonly eventSeq: number;
  readonly activeScope: ScopeEpoch;
  readonly expectedScope: Pick<ScopeEpoch, "scopeId" | "actor" | "cwd" | "epoch">;
  readonly nowUtc: string;
}

export interface WatchTransition {
  readonly ok: boolean;
  readonly nextState: WatchFsmState;
  readonly allowWrite: boolean;
  readonly isTerminal: boolean;
  readonly eventSeq: number;
  readonly statusHint: string;
  readonly reason: string;
}

const TERMINAL_STATES: ReadonlySet<WatchFsmState> = new Set([
  "TERMINATED_OK",
  "TERMINATED_ERR",
  "STREAM_CLOSED",
]);

/**
 * Evaluate write/commit permission under the active ScopeEpoch and current FSM state.
 * Iron law: WRITING_UNCONFIRMED forbids any retry; only read-only status inspection is allowed.
 */
export function writeState(ctx: WatchContext, event: WatchEventKind): WatchTransition {
  const epochOk = sameEpoch(ctx.activeScope, ctx.expectedScope, ["read"], ctx.nowUtc);
  if (!epochOk) {
    return {
      ok: false,
      nextState: ctx.state,
      allowWrite: false,
      isTerminal: TERMINAL_STATES.has(ctx.state),
      eventSeq: ctx.eventSeq,
      statusHint: `job=${ctx.jobId} epoch=stale next=status`,
      reason: "scope epoch mismatch or expired: write blocked",
    };
  }

  if (ctx.state === "WRITING_UNCONFIRMED" && event === "SEND_WRITE") {
    return {
      ok: false,
      nextState: "WRITING_UNCONFIRMED",
      allowWrite: false,
      isTerminal: false,
      eventSeq: ctx.eventSeq,
      statusHint: `job=${ctx.jobId} write=unknown next=status`,
      reason: "WRITING_UNCONFIRMED prohibits non-idempotent write retry",
    };
  }

  if (event === "SEND_WRITE") {
    const canWrite =
      (ctx.state === "IDLE" || ctx.state === "NEED_INPUT") &&
      ctx.activeScope.permissions.has("write");
    if (!canWrite) {
      return {
        ok: false,
        nextState: ctx.state,
        allowWrite: false,
        isTerminal: TERMINAL_STATES.has(ctx.state),
        eventSeq: ctx.eventSeq,
        statusHint: `job=${ctx.jobId} state=${ctx.state} next=status`,
        reason: `write denied in state ${ctx.state}`,
      };
    }
    return {
      ok: true,
      nextState: "WRITING_UNCONFIRMED",
      allowWrite: true,
      isTerminal: false,
      eventSeq: ctx.eventSeq + 1,
      statusHint: `job=${ctx.jobId} write=sent`,
      reason: "write dispatched awaiting receipt ACK",
    };
  }

  return {
    ok: true,
    nextState: ctx.state,
    allowWrite: false,
    isTerminal: TERMINAL_STATES.has(ctx.state),
    eventSeq: ctx.eventSeq,
    statusHint: `job=${ctx.jobId} state=${ctx.state}`,
    reason: "non-write transition admitted",
  };
}

/**
 * Advance the 7-state async wait/commit FSM deterministically on explicit events.
 * Silence/timeouts NEVER promote state to TERMINATED_OK.
 */
export function nextEvent(ctx: WatchContext, event: WatchEventKind): WatchTransition {
  const checked = writeState(ctx, event);
  if (!checked.ok || event === "SEND_WRITE") return checked;
  if (TERMINAL_STATES.has(ctx.state)) {
    return {
      ok: false,
      nextState: ctx.state,
      allowWrite: false,
      isTerminal: true,
      eventSeq: ctx.eventSeq,
      statusHint: `job=${ctx.jobId} terminal=${ctx.state}`,
      reason: `already terminal (${ctx.state})`,
    };
  }

  let next: WatchFsmState = ctx.state;
  let hint = `job=${ctx.jobId} event=${event}`;
  switch (event) {
    case "RECEIPT_ACK":
      next = ctx.state === "WRITING_UNCONFIRMED" ? "RUNNING_CONFIRMED" : ctx.state;
      break;
    case "DISCONNECT":
      if (ctx.state === "WRITING_UNCONFIRMED") {
        next = "STREAM_CLOSED";
        hint = `job=${ctx.jobId} write=unknown next=status`;
      } else {
        next = "STREAM_CLOSED";
      }
      break;
    case "PROMPT_INPUT":
      next = "NEED_INPUT";
      hint = `job=${ctx.jobId} input=required`;
      break;
    case "PROGRESS_BYTES":
      next = "RUNNING_CONFIRMED";
      break;
    case "SILENCE_TIMEOUT":
      // Critical invariant: silence never means finished/OK
      next = ctx.state === "WRITING_UNCONFIRMED" ? "WRITING_UNCONFIRMED" : "RUNNING_CONFIRMED";
      hint =
        ctx.state === "WRITING_UNCONFIRMED"
          ? `job=${ctx.jobId} write=unknown next=status`
          : `job=${ctx.jobId} state=running silence=true`;
      break;
    case "EXIT_OK":
      next = "TERMINATED_OK";
      break;
    case "EXIT_ERR":
      next = "TERMINATED_ERR";
      break;
    case "EOF":
      next = "STREAM_CLOSED";
      break;
  }

  return {
    ok: true,
    nextState: next,
    allowWrite: false,
    isTerminal: TERMINAL_STATES.has(next),
    eventSeq: ctx.eventSeq + 1,
    statusHint: hint,
    reason: `transition ${ctx.state} -> ${next}`,
  };
}

/** Batch cancel fence ensuring zero sibling handle commits once cancel(batchId) fires. */
export class CancelBarrier {
  private readonly cancelledBatches = new Set<string>();
  private readonly commits: { readonly batchId: string; readonly handleId: string }[] = [];

  cancel(batchId: string): void {
    this.cancelledBatches.add(batchId);
  }

  isCancelled(batchId: string): boolean {
    return this.cancelledBatches.has(batchId);
  }

  tryCommitSibling(batchId: string, handleId: string): boolean {
    if (this.cancelledBatches.has(batchId)) return false;
    this.commits.push({ batchId, handleId });
    return true;
  }

  committedForBatch(batchId: string): number {
    return this.commits.filter((c) => c.batchId === batchId).length;
  }
}
