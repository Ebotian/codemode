import { describe, expect, test } from "bun:test";
import type { DomainEndpoints } from "../../src/interaction/base/metric.ts";
import {
  authorized,
  type RuntimeFingerprint,
  render,
  selectPath,
  signActivationCertificate,
} from "../../src/interaction/policy/switch.ts";

describe("REQ-INT-15: L3 ActivationCertificate switch & byte-identical bypass", () => {
  const runtime: RuntimeFingerprint = {
    hostVersion: "pi-1.0.0",
    modelId: "Qwen4-35B-A3B",
    quant: "Q4_K_XL",
    templateSha256: "abc123",
    kvCacheType: "Q8_0",
    probeRev: 1,
    domainId: "gpu-paired",
    nowUtc: "20261224T120000Z",
  };

  const cert = signActivationCertificate({
    certId: "CERT-001",
    hostVersion: "pi-1.0.0",
    modelId: "Qwen4-35B-A3B",
    quant: "Q4_K_XL",
    templateSha256: "abc123",
    kvCacheType: "Q8_0",
    probeRev: 1,
    expiresAtUtc: "20261231T000000Z",
    revoked: false,
    domainId: "gpu-paired",
  });

  const domains: readonly DomainEndpoints[] = [
    {
      domainId: "gpu-paired",
      hard: [{ id: "h1", deltaState: { kind: "known", value: 0 }, counterexamples: 0 }],
      behavior: [
        {
          id: "beh",
          clusterDiffs: { kind: "known", value: Array.from({ length: 120 }, () => -0.5) },
          rangeWidth: 2,
        },
      ],
      protected: [
        {
          id: "pass_rate",
          clusterDiffs: { kind: "known", value: Array.from({ length: 60 }, () => 0) },
          rangeWidth: 1,
          tau: 0.25,
          structuralZeroProof: false,
        },
      ],
    },
  ];

  const scope = {
    scopeId: "s1",
    actor: "a1",
    cwd: "/repo",
    epoch: 1,
    permissions: new Set(["read", "write", "exec"] as const),
    expiresAtUtc: "20261231T000000Z",
  };

  const binding = {
    refId: "f1",
    canonicalTarget: "logs/a.log",
    scopeId: "s1",
    actor: "a1",
    cwd: "/repo",
    epoch: 1,
    requiredPermissions: ["read"] as const,
    compacted: false,
  };

  test("activates on valid cert + passing dominance and returns 0B byte-identical bypass on any drift", () => {
    expect(authorized({ certificate: cert, runtime, domains, kTotal: 4 }).ok).toBe(true);

    const driftFields: readonly Partial<RuntimeFingerprint>[] = [
      { hostVersion: "pi-2.0.0" },
      { modelId: "other-model" },
      { quant: "Q8_0" },
      { templateSha256: "drifted" },
      { kvCacheType: "F16" },
      { probeRev: 2 },
      { domainId: "unknown-domain" },
      { nowUtc: "20261231T000000Z" },
    ];

    for (const d of driftFields) {
      expect(
        authorized({ certificate: cert, runtime: { ...runtime, ...d }, domains, kTotal: 4 }).ok,
      ).toBe(false);
    }
    expect(
      authorized({ certificate: { ...cert, revoked: true }, runtime, domains, kTotal: 4 }).ok,
    ).toBe(false);
    expect(
      authorized({
        certificate: { ...cert, signatureSha256: "deadbeef" },
        runtime,
        domains,
        kTotal: 4,
      }).ok,
    ).toBe(false);

    const rawLines = ["alpha", "FAIL test_1", "omega"];
    const planInput = {
      callId: "c1",
      action: "log" as const,
      rawInput: { lines: 10 },
      vetoCodes: [],
      candidates: [binding],
      activeScope: scope,
      nowUtc: "20261224T120000Z",
    };
    const obsInput = {
      eventId: "e1",
      watchCtx: {
        jobId: "1",
        batchId: "b1",
        state: "RUNNING_CONFIRMED" as const,
        eventSeq: 1,
        activeScope: scope,
        expectedScope: { scopeId: "s1", actor: "a1", cwd: "/repo", epoch: 1 },
        nowUtc: "20261224T120000Z",
      },
      watchEvent: "SILENCE_TIMEOUT" as const,
      rawLines,
      baselineCompacted: false,
      budgetBytes: 512,
      taskSucceededQuietly: false,
      childErrorConsumedByParent: false,
    };

    const active = render({ certificate: cert, runtime, domains, kTotal: 4 }, planInput, obsInput);
    expect(active.mode).toBe("active");
    expect(active.selectedInput.lines).toBe("1-10");

    const bypassed = render(
      { certificate: { ...cert, revoked: true }, runtime, domains, kTotal: 4 },
      planInput,
      obsInput,
    );
    expect(bypassed.mode).toBe("bypass");
    expect(bypassed.deltaBytes).toBe(0);
    expect(bypassed.selectedInput).toEqual({ lines: 10 });
    expect(bypassed.outputText).toBe(rawLines.join("\n"));

    expect(selectPath({ certificate: null, runtime, domains, kTotal: 4 }, planInput).mode).toBe(
      "bypass",
    );
  });
});
