import { describe, expect, test } from "bun:test";
import type { ObjectBinding, ScopeEpoch } from "../../src/interaction/base/scope.ts";
import { stage } from "../../src/interaction/plan/intent.ts";
import { frame } from "../../src/interaction/plan/observe.ts";

describe("REQ-INT-11: L2 pure intent planner and minimal-receipt observe framer", () => {
  const scope: ScopeEpoch = {
    scopeId: "s-plan",
    actor: "planner",
    cwd: "/repo",
    epoch: 2,
    permissions: new Set(["read", "write", "exec"]),
    expiresAtUtc: "20261231T000000Z",
  };
  const binding: ObjectBinding = {
    refId: "log-7",
    canonicalTarget: "logs/run.txt",
    scopeId: "s-plan",
    actor: "planner",
    cwd: "/repo",
    epoch: 2,
    requiredPermissions: ["read"],
    compacted: false,
  };

  test("intent::stage prepares expanded/repaired/composed candidate with 0 side-effect executions", () => {
    const res = stage({
      callId: "c1",
      action: "log",
      rawInput: { lines: 25 },
      vetoCodes: [],
      candidates: [binding],
      activeScope: scope,
      nowUtc: "20261224T120000Z",
      snapshot: {
        snapshotId: "snap-log-7",
        epoch: 2,
        lines: ["ok 1", "FAIL test_9", "ok 2", "FAIL test_12"],
        writeConflict: false,
        liveStream: false,
        binding,
      },
      composeFilter: { literalPattern: "FAIL", sliceStartLine: 1, sliceEndLine: 2 },
    });
    expect(res.ok).toBe(true);
    expect(res.executedSideEffects).toBe(0);
    expect(res.stagedInput.target).toBe("logs/run.txt");
    expect(res.stagedInput.lines).toBe("1-25");
    expect(res.composedResult?.matchedLines).toEqual(["FAIL test_9", "FAIL test_12"]);
  });

  test("observe::frame emits 0 extra bytes on quiet/consumed success and caps hint <= 96 B escaped", () => {
    const suppressed = frame({
      eventId: "obs-1",
      watchCtx: {
        jobId: "4",
        batchId: "b1",
        state: "RUNNING_CONFIRMED",
        eventSeq: 1,
        activeScope: scope,
        expectedScope: { scopeId: "s-plan", actor: "planner", cwd: "/repo", epoch: 2 },
        nowUtc: "20261224T120000Z",
      },
      watchEvent: "EXIT_OK",
      rawLines: ["child error handled already", "final summary: ok"],
      baselineCompacted: false,
      budgetBytes: 512,
      taskSucceededQuietly: false,
      childErrorConsumedByParent: true,
    });
    expect(suppressed.hintLine).toBeNull();
    expect(suppressed.hintEscapedBytes).toBe(0);
    expect(suppressed.visibleText).toBe("child error handled already\nfinal summary: ok");

    const longHint = `${"next=status ".repeat(20)}"quoted"`;
    const hinted = frame({
      eventId: "obs-2",
      watchCtx: {
        jobId: "4",
        batchId: "b1",
        state: "WRITING_UNCONFIRMED",
        eventSeq: 2,
        activeScope: scope,
        expectedScope: { scopeId: "s-plan", actor: "planner", cwd: "/repo", epoch: 2 },
        nowUtc: "20261224T120000Z",
      },
      watchEvent: "DISCONNECT",
      rawLines: ["line-a", "FAIL middle_anchor", "line-z"],
      baselineCompacted: false,
      budgetBytes: 320,
      taskSucceededQuietly: false,
      childErrorConsumedByParent: false,
      suggestedNextAction: longHint,
    });
    expect(hinted.ok).toBe(true);
    expect(hinted.hintEscapedBytes).toBeLessThanOrEqual(96);
    expect(hinted.totalUtf8Bytes).toBeLessThanOrEqual(320);
  });
});
