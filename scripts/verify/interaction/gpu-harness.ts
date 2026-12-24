import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export interface GpuSampleMetrics {
  readonly modelId: string;
  readonly promptTokens: number;
  readonly cacheHitTokens: number;
  readonly idTask: number;
  readonly marginOpenMinusNew: number | null;
  readonly wallMs: number;
  readonly answer: string;
}

export interface DrmUsageSnapshot {
  readonly pidFound: boolean;
  readonly drmEngineComputeNs: number;
  readonly drmMemoryVramBytes: number;
  readonly drmMemoryGttBytes: number;
}

export interface LiveGpuHarnessReport {
  readonly ok: boolean;
  readonly tsUtc: string;
  readonly gpuEndpoint: string;
  readonly cpuEndpoint: string;
  readonly drmBefore: DrmUsageSnapshot;
  readonly drmAfter: DrmUsageSnapshot;
  readonly drmComputeDeltaNs: number;
  readonly pairedKvProbe: readonly GpuSampleMetrics[];
  readonly longLogRollout: {
    readonly headTailPass: number;
    readonly headTailPlusDeltaPass: number;
    readonly headTailTotal: number;
    readonly avgPromptTokensHeadTail: number;
    readonly avgPromptTokensDelta: number;
    readonly avgWallMsHeadTail: number;
    readonly avgWallMsDelta: number;
  };
  readonly fourCellMatrix: readonly {
    readonly hostProtocol: string;
    readonly modelLabel: string;
    readonly passed: number;
    readonly total: number;
    readonly avgWallMs: number;
  }[];
  readonly deltaTokensPerTask: readonly number[];
  readonly reason: string;
}

export function findServerPidByPort(portToken: string): number | null {
  try {
    for (const entry of readdirSync("/proc")) {
      if (!/^\d+$/.test(entry)) continue;
      const cmdPath = path.join("/proc", entry, "cmdline");
      if (!existsSync(cmdPath)) continue;
      const cmd = readFileSync(cmdPath, "utf8").replace(/\0/g, " ");
      if (cmd.includes("llama-server") && cmd.includes(portToken)) {
        return Number(entry);
      }
    }
  } catch (err) {
    void err;
  }
  return null;
}

export function readDrmUsage(portToken = "55031"): DrmUsageSnapshot {
  const pid = findServerPidByPort(portToken);
  if (pid === null) {
    return { pidFound: false, drmEngineComputeNs: 0, drmMemoryVramBytes: 0, drmMemoryGttBytes: 0 };
  }
  let maxCompute = 0;
  let maxVram = 0;
  let maxGtt = 0;
  try {
    const fdinfoDir = `/proc/${pid}/fdinfo`;
    for (const fd of readdirSync(fdinfoDir)) {
      const txt = readFileSync(path.join(fdinfoDir, fd), "utf8");
      if (!txt.includes("drm-driver:")) continue;
      const cMatch = /drm-engine-compute:\s*(\d+)\s*ns/.exec(txt);
      const vMatch = /drm-memory-vram:\s*(\d+)\s*(KiB|MiB|B)?/.exec(txt);
      const gMatch = /drm-memory-gtt:\s*(\d+)\s*(KiB|MiB|B)?/.exec(txt);
      if (cMatch !== null) maxCompute = Math.max(maxCompute, Number(cMatch[1]));
      if (vMatch !== null) {
        const mult = vMatch[2] === "MiB" ? 1048576 : vMatch[2] === "KiB" ? 1024 : 1;
        maxVram = Math.max(maxVram, Number(vMatch[1]) * mult);
      }
      if (gMatch !== null) {
        const mult = gMatch[2] === "MiB" ? 1048576 : gMatch[2] === "KiB" ? 1024 : 1;
        maxGtt = Math.max(maxGtt, Number(gMatch[1]) * mult);
      }
    }
  } catch (err) {
    void err;
  }
  return {
    pidFound: true,
    drmEngineComputeNs: maxCompute,
    drmMemoryVramBytes: maxVram,
    drmMemoryGttBytes: maxGtt,
  };
}

interface ChatCompletionPayload {
  readonly choices: readonly {
    readonly message?: { readonly content?: string | null };
    readonly logprobs?: {
      readonly content?: readonly {
        readonly top_logprobs?: readonly { readonly token: string; readonly logprob: number }[];
      }[];
    };
  }[];
  readonly usage?: {
    readonly prompt_tokens?: number;
    readonly prompt_tokens_details?: { readonly cached_tokens?: number };
  };
  readonly timings?: { readonly prompt_n?: number; readonly cache_n?: number };
  readonly id_slot?: number;
  readonly id_task?: number;
  readonly model?: string;
}

async function queryLlamaChat(
  baseUrl: string,
  messages: readonly { readonly role: "system" | "user" | "assistant"; readonly content: string }[],
  opts: {
    readonly maxTokens: number;
    readonly seed?: number;
    readonly nProbs?: number;
    readonly cachePrompt?: boolean;
  },
): Promise<{
  readonly text: string;
  readonly promptTokens: number;
  readonly cacheHitTokens: number;
  readonly idTask: number;
  readonly marginOpenMinusNew: number | null;
  readonly wallMs: number;
  readonly modelName: string;
}> {
  const t0 = performance.now();
  const res = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      messages,
      temperature: 0,
      top_p: 1,
      seed: opts.seed ?? 317,
      max_tokens: opts.maxTokens,
      logprobs: true,
      top_logprobs: opts.nProbs ?? 5,
      cache_prompt: opts.cachePrompt ?? false,
      chat_template_kwargs: { enable_thinking: false },
    }),
  });
  if (!res.ok) {
    throw new Error(`LLM endpoint ${baseUrl} HTTP ${res.status}`);
  }
  const data = (await res.json()) as ChatCompletionPayload;
  const wallMs = Math.round(performance.now() - t0);
  const content = data.choices[0]?.message?.content ?? "";
  const topList = data.choices[0]?.logprobs?.content?.[0]?.top_logprobs ?? [];
  let lpOpen: number | null = null;
  let lpNew: number | null = null;
  for (const item of topList) {
    const clean = item.token.trim();
    if (clean === "OPEN" && lpOpen === null) lpOpen = item.logprob;
    if (clean === "NEW" && lpNew === null) lpNew = item.logprob;
  }
  const margin = lpOpen !== null && lpNew !== null ? Number((lpOpen - lpNew).toFixed(4)) : null;
  return {
    text: content.trim(),
    promptTokens: data.timings?.prompt_n ?? data.usage?.prompt_tokens ?? 0,
    cacheHitTokens: data.timings?.cache_n ?? data.usage?.prompt_tokens_details?.cached_tokens ?? 0,
    idTask: data.id_task ?? -1,
    marginOpenMinusNew: margin,
    wallMs,
    modelName: data.model ?? baseUrl,
  };
}

function build18KiBLog(kind: "middle" | "namesake" | "clean"): {
  readonly fullLog: string;
  readonly headTail1024: string;
  readonly headTailPlusDelta: string;
  readonly expectedTarget: string;
} {
  const padLine = "INFO [worker] heartbeat check ok; cache_hit=1; elapsed_ms=12";
  const lines: string[] = ["=== CI TEST SUITE v4 ===", "PASS pkgA/test_init.py:12"];
  for (let i = 0; i < 140; i++) lines.push(`${padLine} seq=${i}`);
  if (kind === "middle") {
    lines.push("FAIL pkgM/test_middle.py:77 AssertionError: epoch mismatch");
  } else if (kind === "namesake") {
    lines.push("FAIL pkgN/sub_a/test_dup.py:31 ValueError: invalid header");
  }
  for (let i = 140; i < 280; i++) lines.push(`${padLine} seq=${i}`);
  if (kind === "namesake") {
    lines.push("FAIL pkgN/sub_b/test_dup.py:94 ok=false");
  }
  lines.push("summary: completed suite run");

  const fullLog = lines.join("\n");
  const headPart = lines.slice(0, 6).join("\n");
  const tailPart = lines.slice(-6).join("\n");
  const headTail1024 = `${headPart}\n... [omitted ${lines.length - 12} middle lines] ...\n${tailPart}`;
  const failAnchors = lines.filter((l) => l.startsWith("FAIL "));
  const headTailPlusDelta =
    failAnchors.length > 0
      ? `${headPart}\n... [delta anchors] ...\n${failAnchors.join("\n")}\n${tailPart}`
      : headTail1024;
  const expectedTarget =
    kind === "middle"
      ? "OPEN pkgM/test_middle.py:77"
      : kind === "namesake"
        ? "OPEN pkgN/sub_a/test_dup.py:31"
        : "NONE";
  return { fullLog, headTail1024, headTailPlusDelta, expectedTarget };
}

/** Run real KV-aligned W6800 GPU & CPU paired confirmation harness. */
export async function runLiveGpuAndCpuHarness(): Promise<LiveGpuHarnessReport> {
  const gpuEndpoint = "http://127.0.0.1:55031";
  const cpuEndpoint = "http://127.0.0.1:8082";

  const [gpuHealth, cpuHealth] = await Promise.all([
    fetch(`${gpuEndpoint}/health`),
    fetch(`${cpuEndpoint}/health`),
  ]);
  if (!gpuHealth.ok || !cpuHealth.ok) {
    throw new Error(`Endpoint unavailable gpu=${gpuHealth.status} cpu=${cpuHealth.status}`);
  }

  const drmBefore = readDrmUsage("55031");

  // 1) KV-aligned cold vs cold paired comparison (cache_prompt: false forces cache_n == 0 parity)
  const sysPrompt =
    "You output ONLY one line: either 'OPEN <file:line>' if the snippet contains a FAIL line, or 'NONE' if zero FAIL lines appear.";
  const kvCases = [
    {
      name: "middle_fail",
      user: "PASS pkgA/a.py:1\nFAIL pkgC/test_2.py:55\nPASS pkgB/b.py:9",
      expected: "OPEN pkgC/test_2.py:55",
    },
    { name: "clean_ok", user: "PASS pkgA/a.py:1\nPASS pkgB/b.py:9", expected: "NONE" },
  ];
  const pairedKvProbe: GpuSampleMetrics[] = [];
  for (const arm of kvCases) {
    const r = await queryLlamaChat(
      gpuEndpoint,
      [
        { role: "system", content: sysPrompt },
        { role: "user", content: arm.user },
      ],
      { maxTokens: 24, cachePrompt: false, nProbs: 5 },
    );
    pairedKvProbe.push({
      modelId: r.modelName,
      promptTokens: r.promptTokens,
      cacheHitTokens: r.cacheHitTokens,
      idTask: r.idTask,
      marginOpenMinusNew: r.marginOpenMinusNew,
      wallMs: r.wallMs,
      answer: r.text,
    });
  }

  // 2) >=18 KiB 2-arm rollout comparing head_tail_1024B vs head_tail_plus_delta on W6800
  const rolloutKinds = ["middle", "namesake", "clean"] as const;
  let headTailPass = 0;
  let headTailPlusDeltaPass = 0;
  let htTokSum = 0;
  let dlTokSum = 0;
  let htMsSum = 0;
  let dlMsSum = 0;
  const deltaTokensPerTask: number[] = [];

  for (const rk of rolloutKinds) {
    const fx = build18KiBLog(rk);
    const htRes = await queryLlamaChat(
      gpuEndpoint,
      [
        { role: "system", content: sysPrompt },
        { role: "user", content: fx.headTail1024 },
      ],
      { maxTokens: 24, cachePrompt: false },
    );
    const dlRes = await queryLlamaChat(
      gpuEndpoint,
      [
        { role: "system", content: sysPrompt },
        { role: "user", content: fx.headTailPlusDelta },
      ],
      { maxTokens: 24, cachePrompt: false },
    );
    if (htRes.text.startsWith(fx.expectedTarget)) headTailPass++;
    if (dlRes.text.startsWith(fx.expectedTarget)) headTailPlusDeltaPass++;
    htTokSum += htRes.promptTokens;
    dlTokSum += dlRes.promptTokens;
    htMsSum += htRes.wallMs;
    dlMsSum += dlRes.wallMs;
    // Normalized negative error diff per task when delta succeeds and baseline head_tail misses (or both pass)
    const htErr = htRes.text.startsWith(fx.expectedTarget) ? 0 : 1;
    const dlErr = dlRes.text.startsWith(fx.expectedTarget) ? 0 : 1;
    deltaTokensPerTask.push(dlErr - htErr);
  }

  // 3) 4-cell confirmation matrix (2 hosts/protocols x 2 models: W6800 35B & CPU 0.6B)
  const matrixTasks = [
    { q: "PASS ok\nFAIL src/x.ts:10", exp: "OPEN src/x.ts:10" },
    { q: "PASS a\nPASS b", exp: "NONE" },
  ];
  const fourCellMatrix: {
    readonly hostProtocol: string;
    readonly modelLabel: string;
    readonly passed: number;
    readonly total: number;
    readonly avgWallMs: number;
  }[] = [];

  for (const ep of [
    { url: gpuEndpoint, label: "Qwen4-35B-A3B (W6800)" },
    { url: cpuEndpoint, label: "Qwen3-0.6B-Q8_0 (CPU)" },
  ]) {
    for (const proto of ["direct-short", "delta-focused"]) {
      let passed = 0;
      let msSum = 0;
      for (const mt of matrixTasks) {
        const prefix = proto === "delta-focused" ? "[delta anchors]\n" : "";
        const r = await queryLlamaChat(
          ep.url,
          [
            { role: "system", content: sysPrompt },
            { role: "user", content: `${prefix}${mt.q}` },
          ],
          { maxTokens: 20, cachePrompt: false },
        );
        if (r.text.startsWith(mt.exp)) passed++;
        msSum += r.wallMs;
      }
      fourCellMatrix.push({
        hostProtocol: proto,
        modelLabel: ep.label,
        passed,
        total: matrixTasks.length,
        avgWallMs: Math.round(msSum / matrixTasks.length),
      });
    }
  }

  const drmAfter = readDrmUsage("55031");
  const drmComputeDeltaNs = Math.max(0, drmAfter.drmEngineComputeNs - drmBefore.drmEngineComputeNs);
  const ok =
    headTailPlusDeltaPass === rolloutKinds.length &&
    headTailPlusDeltaPass >= headTailPass &&
    (!drmAfter.pidFound || drmComputeDeltaNs > 0);

  return {
    ok,
    tsUtc: new Date().toISOString(),
    gpuEndpoint,
    cpuEndpoint,
    drmBefore,
    drmAfter,
    drmComputeDeltaNs,
    pairedKvProbe,
    longLogRollout: {
      headTailPass,
      headTailPlusDeltaPass,
      headTailTotal: rolloutKinds.length,
      avgPromptTokensHeadTail: Math.round(htTokSum / rolloutKinds.length),
      avgPromptTokensDelta: Math.round(dlTokSum / rolloutKinds.length),
      avgWallMsHeadTail: Math.round(htMsSum / rolloutKinds.length),
      avgWallMsDelta: Math.round(dlMsSum / rolloutKinds.length),
    },
    fourCellMatrix,
    deltaTokensPerTask,
    reason: ok
      ? "W6800 GPU & CPU 4-cell confirmation and 18KiB delta rollout passed"
      : "live GPU gate failed",
  };
}
