import { describe, expect, test } from "bun:test";
import { checkReceipt } from "../../scripts/verify/interaction/oracle.ts";
import type { ScopeEpoch } from "../../src/interaction/base/scope.ts";
import {
  CancelBarrier,
  nextEvent,
  type WatchContext,
  writeState,
} from "../../src/interaction/ops/watch.ts";
import { deriveWatchStateForStep } from "../../src/pty/session/helpers.ts";
import { SessionCancelFence } from "../../src/pty/session/io.ts";

describe("REQ-INT-06/07: 7-state async watch FSM, write=unknown non-retry, and cancel barrier", () => {
  const scope: ScopeEpoch = {
    scopeId: "s-run",
    actor: "agent-0",
    cwd: "/repo",
    epoch: 1,
    permissions: new Set(["read", "write", "exec"]),
    expiresAtUtc: "20261231T000000Z",
  };

  const makeCtx = (state: WatchContext["state"]): WatchContext => ({
    jobId: "7",
    batchId: "b-1",
    state,
    eventSeq: 1,
    activeScope: scope,
    expectedScope: { scopeId: "s-run", actor: "agent-0", cwd: "/repo", epoch: 1 },
    nowUtc: "20261224T120000Z",
  });

  test("forbids write retry in WRITING_UNCONFIRMED and separates silence vs need-input vs EOF", () => {
    const dispatched = nextEvent(makeCtx("IDLE"), "SEND_WRITE");
    expect(dispatched.ok).toBe(true);
    expect(dispatched.nextState).toBe("WRITING_UNCONFIRMED");

    // Non-idempotent retry blocked while unconfirmed
    const retry = writeState(makeCtx("WRITING_UNCONFIRMED"), "SEND_WRITE");
    expect(retry.ok).toBe(false);
    expect(retry.allowWrite).toBe(false);
    expect(retry.statusHint).toBe("job=7 write=unknown next=status");

    // Silence must stay running, never TERMINATED_OK
    const silence = nextEvent(makeCtx("RUNNING_CONFIRMED"), "SILENCE_TIMEOUT");
    expect(silence.nextState).toBe("RUNNING_CONFIRMED");

    // Slow first byte -> ack -> need input -> progress -> exit_ok
    expect(nextEvent(makeCtx("WRITING_UNCONFIRMED"), "RECEIPT_ACK").nextState).toBe(
      "RUNNING_CONFIRMED",
    );
    expect(nextEvent(makeCtx("RUNNING_CONFIRMED"), "PROMPT_INPUT").nextState).toBe("NEED_INPUT");
    expect(nextEvent(makeCtx("RUNNING_CONFIRMED"), "DISCONNECT").nextState).toBe("STREAM_CLOSED");
    expect(nextEvent(makeCtx("RUNNING_CONFIRMED"), "EXIT_OK").nextState).toBe("TERMINATED_OK");

    const stepWatch = deriveWatchStateForStep({
      jobId: "7",
      state: "RUNNING_CONFIRMED",
      timedOut: true,
      exited: false,
      exitCode: null,
      scope,
      nowUtc: "20261224T120000Z",
    });
    expect(stepWatch.nextState).toBe("RUNNING_CONFIRMED");
  });

  test("enforces zero post-cancel sibling commits via CancelBarrier and independent receiver count", () => {
    const barrier = new CancelBarrier();
    let receiverCommitted = 0;
    if (barrier.tryCommitSibling("b-1", "sib-1")) receiverCommitted++;
    expect(receiverCommitted).toBe(1);

    barrier.cancel("b-1");
    let postCancelCommits = 0;
    for (const h of ["sib-2", "sib-3", "sib-4"]) {
      if (barrier.tryCommitSibling("b-1", h)) postCancelCommits++;
    }
    expect(postCancelCommits).toBe(0);
    expect(barrier.committedForBatch("b-1")).toBe(1);

    const fence = new SessionCancelFence();
    fence.cancelBatch("sess-batch");
    expect(fence.canCommitHandle("sess-batch", "h2")).toBe(false);

    const oracle = checkReceipt([
      {
        eventId: "watch-cancel",
        canonicalId: "b-1",
        isAlias: false,
        rawBytes: 128,
        visibleUtf8Bytes: 64,
        anchorsBefore: ["job=7 write=unknown next=status"],
        anchorsAfter: ["job=7 write=unknown next=status"],
        cancelled: true,
        postCancelSiblingCommits: postCancelCommits,
      },
    ]);
    expect(oracle.ok).toBe(true);
  });
});
