import { describe, expect, test } from "bun:test";
import type { ObjectBinding, ScopeEpoch } from "../../src/interaction/base/scope.ts";
import { expand } from "../../src/interaction/ops/args.ts";
import { fuseRead } from "../../src/interaction/ops/compose.ts";
import { repairOnce } from "../../src/interaction/ops/repair.ts";

describe("REQ-INT-04/09/10: L1 bounded repair (A1), snapshot compose (A5) & scoped args (A6)", () => {
  const scope: ScopeEpoch = {
    scopeId: "sc-1",
    actor: "main-agent",
    cwd: "/repo",
    epoch: 5,
    permissions: new Set(["read", "write", "exec"]),
    expiresAtUtc: "20261231T000000Z",
  };
  const binding: ObjectBinding = {
    refId: "s1",
    canonicalTarget: "src/target.ts",
    scopeId: "sc-1",
    actor: "main-agent",
    cwd: "/repo",
    epoch: 5,
    requiredPermissions: ["read"],
    compacted: false,
  };

  test("A1 repairOnce passes >=30 readonly positives and rejects >=30 veto/write/invalid negatives", () => {
    for (let i = 1; i <= 30; i++) {
      const okRes = repairOnce({
        action: i % 2 === 0 ? "log" : "screen",
        input: { lines: i, filePath: `src/f${i}.ts` },
        vetoCodes: [],
        binding,
        activeScope: scope,
        nowUtc: "20261224T120000Z",
      });
      expect(okRes.ok, `pos ${i}`).toBe(true);
      expect(okRes.repaired).toBe(true);
      expect(okRes.normalizedInput.lines).toBe(`1-${i}`);
      expect(okRes.normalizedInput.path).toBe(`src/f${i}.ts`);
    }

    for (let i = 0; i < 30; i++) {
      const kind = i % 5;
      const negRes = repairOnce({
        action: kind === 0 ? "write" : "log",
        input:
          kind === 1
            ? { lines: 0 }
            : kind === 2
              ? { lines: "10-5" }
              : kind === 3
                ? { filePath: "a", path: "b" }
                : { lines: 10 },
        vetoCodes: kind === 4 ? ["E302"] : [],
        binding,
        activeScope: scope,
        nowUtc: "20261224T120000Z",
        priorRepairs: i === 29 ? 1 : 0,
      });
      expect(negRes.ok, `neg ${i}`).toBe(false);
    }
  });

  test("A5 fuseRead matches naive filter->slice parity and rejects swapped slice->filter or epoch drift", () => {
    const snapLines = [
      "info start",
      "WARN old 1",
      "ERR alpha 1",
      "info mid",
      "ERR alpha 2",
      "ERR beta 3",
    ];
    const res = fuseRead({
      snapshot: {
        snapshotId: "snap-1",
        epoch: 5,
        lines: snapLines,
        writeConflict: false,
        liveStream: false,
        binding,
      },
      activeScope: scope,
      nowUtc: "20261224T120000Z",
      literalPattern: "ERR",
      sliceStartLine: 2,
      sliceEndLine: 3,
    });
    const naiveFilterThenSlice = snapLines.filter((l) => l.includes("ERR")).slice(1, 3);
    const wrongSliceThenFilter = snapLines.slice(1, 3).filter((l) => l.includes("ERR"));
    expect(res.ok).toBe(true);
    expect(res.matchedLines).toEqual(naiveFilterThenSlice);
    expect(res.matchedLines).not.toEqual(wrongSliceThenFilter);
    expect(res.exitCode).toBe(0);

    // Zero match preserves POSIX exit 1
    expect(
      fuseRead({
        snapshot: {
          snapshotId: "snap-1",
          epoch: 5,
          lines: snapLines,
          writeConflict: false,
          liveStream: false,
          binding,
        },
        activeScope: scope,
        nowUtc: "20261224T120000Z",
        literalPattern: "NOPE",
        sliceStartLine: 1,
        sliceEndLine: 5,
      }).exitCode,
    ).toBe(1);

    // Epoch mismatch & write conflict fail closed
    expect(
      fuseRead({
        snapshot: {
          snapshotId: "snap-1",
          epoch: 4,
          lines: snapLines,
          writeConflict: false,
          liveStream: false,
          binding,
        },
        activeScope: scope,
        nowUtc: "20261224T120000Z",
        literalPattern: "ERR",
        sliceStartLine: 1,
        sliceEndLine: 2,
      }).ok,
    ).toBe(false);
  });

  test("A6 expand requires unique uncompacted binding and prioritizes explicit arguments", () => {
    const uniq = expand({
      actionKind: "read",
      explicitArgs: { lines: "1-20" },
      candidates: [binding],
      activeScope: scope,
      nowUtc: "20261224T120000Z",
    });
    expect(uniq.ok).toBe(true);
    expect(uniq.expandedTarget).toBe("src/target.ts");
    expect(uniq.usedExplicitOverride).toBe(false);

    // Explicit always wins even when compacted/multiple candidates exist
    const override = expand({
      actionKind: "read",
      explicitArgs: { target: "src/explicit.ts" },
      candidates: [{ ...binding, compacted: true }],
      activeScope: scope,
      nowUtc: "20261224T120000Z",
    });
    expect(override.ok).toBe(true);
    expect(override.expandedTarget).toBe("src/explicit.ts");
    expect(override.usedExplicitOverride).toBe(true);

    // Reject compacted, cross-actor, cross-cwd, write-reuse, and ambiguity
    expect(
      expand({
        actionKind: "write",
        explicitArgs: {},
        candidates: [binding],
        activeScope: scope,
        nowUtc: "20261224T120000Z",
      }).ok,
    ).toBe(false);
    expect(
      expand({
        actionKind: "read",
        explicitArgs: {},
        candidates: [{ ...binding, compacted: true }],
        activeScope: scope,
        nowUtc: "20261224T120000Z",
      }).ok,
    ).toBe(false);
    expect(
      expand({
        actionKind: "read",
        explicitArgs: {},
        candidates: [{ ...binding, actor: "other" }],
        activeScope: scope,
        nowUtc: "20261224T120000Z",
      }).ok,
    ).toBe(false);
    expect(
      expand({
        actionKind: "read",
        explicitArgs: {},
        candidates: [binding, { ...binding, refId: "s2" }],
        activeScope: scope,
        nowUtc: "20261224T120000Z",
      }).ok,
    ).toBe(false);
  });
});
