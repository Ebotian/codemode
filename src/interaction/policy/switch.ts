import { createHash } from "node:crypto";
import { type DomainEndpoints, dominates } from "../base/metric.ts";
import { type IntentPlanInput, type StagedIntent, stage } from "../plan/intent.ts";
import { frame, type ObserveInput, type ObserveReceipt } from "../plan/observe.ts";

export type { IntentPlanInput, ObserveInput, ObserveReceipt, StagedIntent };

export interface RuntimeFingerprint {
  readonly hostVersion: string;
  readonly modelId: string;
  readonly quant: string;
  readonly templateSha256: string;
  readonly kvCacheType: string;
  readonly probeRev: number;
  readonly domainId: string;
  readonly nowUtc: string;
}

export interface ActivationCertificate {
  readonly certId: string;
  readonly hostVersion: string;
  readonly modelId: string;
  readonly quant: string;
  readonly templateSha256: string;
  readonly kvCacheType: string;
  readonly probeRev: number;
  readonly expiresAtUtc: string;
  readonly revoked: boolean;
  readonly domainId: string;
  readonly signatureSha256: string;
}

export type UnsignedActivationCertificate = Omit<ActivationCertificate, "signatureSha256">;

/** Compute canonical SHA-256 signature binding all 6 runtime fields + expiry + domain. */
export function computeCertificateDigest(
  cert: UnsignedActivationCertificate,
  signingKeyLabel: string,
): string {
  const payload = JSON.stringify({
    certId: cert.certId,
    hostVersion: cert.hostVersion,
    modelId: cert.modelId,
    quant: cert.quant,
    templateSha256: cert.templateSha256,
    kvCacheType: cert.kvCacheType,
    probeRev: cert.probeRev,
    expiresAtUtc: cert.expiresAtUtc,
    revoked: cert.revoked,
    domainId: cert.domainId,
    keyLabel: signingKeyLabel,
  });
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

export function signActivationCertificate(
  cert: UnsignedActivationCertificate,
  signingKeyLabel = "local-cert-verifier-v1",
): ActivationCertificate {
  return {
    ...cert,
    signatureSha256: computeCertificateDigest(cert, signingKeyLabel),
  };
}

export interface AuthRequest {
  readonly certificate: ActivationCertificate | null;
  readonly runtime: RuntimeFingerprint;
  readonly domains: readonly DomainEndpoints[];
  readonly kTotal: number;
  readonly alpha?: number;
  readonly signingKeyLabel?: string;
}

export interface AuthDecision {
  readonly ok: boolean;
  readonly reason: string;
}

/**
 * Authorize runtime activation ONLY if a valid, unrevoked, unexpired, matching
 * ActivationCertificate is presented AND 3-class dominance passes over `domains`.
 */
export function authorized(req: AuthRequest): AuthDecision {
  const cert = req.certificate;
  if (cert === null) {
    return { ok: false, reason: "missing activation certificate" };
  }
  if (cert.revoked) {
    return { ok: false, reason: `certificate ${cert.certId} is revoked` };
  }
  if (cert.expiresAtUtc <= req.runtime.nowUtc) {
    return { ok: false, reason: `certificate ${cert.certId} expired at ${cert.expiresAtUtc}` };
  }
  const { signatureSha256, ...unsigned } = cert;
  const expectedSig = computeCertificateDigest(
    unsigned,
    req.signingKeyLabel ?? "local-cert-verifier-v1",
  );
  if (signatureSha256 !== expectedSig) {
    return { ok: false, reason: `certificate ${cert.certId} signature verification failed` };
  }
  const mismatches: string[] = [];
  if (cert.hostVersion !== req.runtime.hostVersion) mismatches.push("hostVersion");
  if (cert.modelId !== req.runtime.modelId) mismatches.push("modelId");
  if (cert.quant !== req.runtime.quant) mismatches.push("quant");
  if (cert.templateSha256 !== req.runtime.templateSha256) mismatches.push("templateSha256");
  if (cert.kvCacheType !== req.runtime.kvCacheType) mismatches.push("kvCacheType");
  if (cert.probeRev !== req.runtime.probeRev) mismatches.push("probeRev");
  if (cert.domainId !== req.runtime.domainId) mismatches.push("domainId");
  if (mismatches.length > 0) {
    return { ok: false, reason: `runtime drift detected (${mismatches.join(",")})` };
  }
  const scopedDomains = req.domains.filter((d) => d.domainId === req.runtime.domainId);
  if (scopedDomains.length === 0) {
    return { ok: false, reason: `domain ${req.runtime.domainId} is uncertified` };
  }
  const dom = dominates(scopedDomains, req.kTotal, req.alpha ?? 0.05);
  if (!dom.ok) {
    return { ok: false, reason: `dominance failed: ${dom.reason}` };
  }
  return { ok: true, reason: `certified active domain ${cert.domainId}` };
}

export interface SwitchPathSelection {
  readonly mode: "active" | "bypass";
  readonly deltaBytes: number;
  readonly intentInput: Readonly<Record<string, unknown>>;
  readonly staged: StagedIntent | null;
  readonly reason: string;
}

/** Select active L2 staged path if authorized, otherwise immediate 0 B byte-identical bypass. */
export function selectPath(authReq: AuthRequest, plan: IntentPlanInput): SwitchPathSelection {
  const auth = authorized(authReq);
  if (!auth.ok) {
    return {
      mode: "bypass",
      deltaBytes: 0,
      intentInput: plan.rawInput,
      staged: null,
      reason: auth.reason,
    };
  }
  const staged = stage(plan);
  if (!staged.ok) {
    return {
      mode: "bypass",
      deltaBytes: 0,
      intentInput: plan.rawInput,
      staged: null,
      reason: staged.reason,
    };
  }
  return {
    mode: "active",
    deltaBytes: staged.changed ? Buffer.byteLength(JSON.stringify(staged.stagedInput), "utf8") : 0,
    intentInput: staged.stagedInput,
    staged,
    reason: auth.reason,
  };
}

export interface SwitchRenderResult {
  readonly mode: "active" | "bypass";
  readonly deltaBytes: number;
  readonly outputText: string;
  readonly selectedInput: Readonly<Record<string, unknown>>;
  readonly receipt: ObserveReceipt | null;
  readonly reason: string;
}

/** Render final host output: on bypass, return exact raw input lines (0 B added). */
export function render(
  authReq: AuthRequest,
  plan: IntentPlanInput,
  observeInput: ObserveInput,
): SwitchRenderResult {
  const sel = selectPath(authReq, plan);
  if (sel.mode === "bypass") {
    return {
      mode: "bypass",
      deltaBytes: 0,
      outputText: observeInput.rawLines.join("\n"),
      selectedInput: plan.rawInput,
      receipt: null,
      reason: sel.reason,
    };
  }
  const receipt = frame(observeInput);
  return {
    mode: "active",
    deltaBytes: receipt.hintEscapedBytes,
    outputText: receipt.visibleText,
    selectedInput: sel.intentInput,
    receipt,
    reason: sel.reason,
  };
}
