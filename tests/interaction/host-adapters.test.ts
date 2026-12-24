import { describe, expect, test } from "bun:test";
import type { DomainEndpoints } from "../../src/interaction/base/metric.ts";
import { invokeJob } from "../../src/interaction/host/async.ts";
import { invokeDirect } from "../../src/interaction/host/direct.ts";
import { invokeTree } from "../../src/interaction/host/script.ts";
import { signActivationCertificate } from "../../src/interaction/policy/switch.ts";

describe("REQ-INT-12: isolated L4 host adapters (direct, async, script)", () => {
  const scope = {
    scopeId: "sc-h",
    actor: "host-test",
    cwd: "/repo",
    epoch: 1,
    permissions: new Set(["read", "write", "exec"] as const),
    expiresAtUtc: "20261231T000000Z",
  };
  const runtime = {
    hostVersion: "h-1",
    modelId: "Qwen4-35B-A3B",
    quant: "Q4_K_XL",
    templateSha256: "t1",
    kvCacheType: "Q8_0",
    probeRev: 1,
    domainId: "host-all",
    nowUtc: "20261224T120000Z",
  };
  const cert = signActivationCertificate({
    certId: "CERT-HOST",
    hostVersion: "h-1",
    modelId: "Qwen4-35B-A3B",
    quant: "Q4_K_XL",
    templateSha256: "t1",
    kvCacheType: "Q8_0",
    probeRev: 1,
    expiresAtUtc: "20261231T000000Z",
    revoked: false,
    domainId: "host-all",
  });
  const domains: readonly DomainEndpoints[] = [
    {
      domainId: "host-all",
      hard: [{ id: "h", deltaState: { kind: "known", value: 0 }, counterexamples: 0 }],
      behavior: [
        {
          id: "b",
          clusterDiffs: { kind: "known", value: Array.from({ length: 120 }, () => -0.5) },
          rangeWidth: 2,
        },
      ],
      protected: [
        {
          id: "p",
          clusterDiffs: { kind: "known", value: Array.from({ length: 60 }, () => 0) },
          rangeWidth: 1,
          tau: 0.25,
          structuralZeroProof: false,
        },
      ],
    },
  ];

  test("uncertified adapters produce byte-identical bypass and certified script suppresses child noise", () => {
    const bypassDirect = invokeDirect(
      { certificate: null, runtime, domains, kTotal: 2 },
      {
        callId: "d1",
        action: "log",
        input: { lines: 15 },
        vetoCodes: [],
        activeScope: scope,
        candidates: [],
        nowUtc: "20261224T120000Z",
        rawLines: ["line-1", "FAIL bad"],
        budgetBytes: 256,
      },
    );
    expect(bypassDirect.mode).toBe("bypass");
    expect(bypassDirect.deltaBytes).toBe(0);
    expect(bypassDirect.selectedInput).toEqual({ lines: 15 });

    const jobActive = invokeJob(
      { certificate: cert, runtime, domains, kTotal: 2 },
      {
        jobId: "j9",
        batchId: "b9",
        watchState: "WRITING_UNCONFIRMED",
        watchEvent: "SILENCE_TIMEOUT",
        eventSeq: 2,
        activeScope: scope,
        expectedEpoch: 1,
        nowUtc: "20261224T120000Z",
        rawLines: ["partial output"],
        budgetBytes: 256,
      },
    );
    expect(jobActive.mode).toBe("active");
    expect(jobActive.receipt?.hintLine).toBe("job=j9 write=unknown next=status");

    const scriptSuppressed = invokeTree(
      { certificate: cert, runtime, domains, kTotal: 2 },
      {
        parentCallId: "p1",
        childCallId: "c1",
        action: "read",
        input: {},
        vetoCodes: [],
        activeScope: scope,
        nowUtc: "20261224T120000Z",
        rawLines: ["consumed child error", "ok"],
        childErrorConsumedByParent: true,
        budgetBytes: 256,
      },
    );
    expect(scriptSuppressed.mode).toBe("active");
    expect(scriptSuppressed.deltaBytes).toBe(0);
    expect(scriptSuppressed.outputText).toBe("consumed child error\nok");
  });
});
