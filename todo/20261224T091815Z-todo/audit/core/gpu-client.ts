import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import path from "node:path";
import { currentUtcStamp, validateIsoUtc } from "../base/types.ts";

export interface WorkerInfo {
  readonly kind: "w6800" | "cpu";
  readonly pid: number;
  readonly port: number;
  readonly baseUrl: string;
  readonly alias: string;
  readonly deviceDesc: string;
  readonly fdinfoPath: string | null;
  readonly discoveredAt: string;
}

export interface DrmTelemetry {
  readonly computeNs: number;
  readonly vramKiB: number;
  readonly gttKiB: number;
  readonly pdev: string;
}

export interface LlamaTiming {
  readonly cache_n: number;
  readonly prompt_n: number;
  readonly prompt_ms: number;
  readonly predicted_n: number;
  readonly predicted_ms: number;
  readonly draft_n?: number;
  readonly draft_n_accepted?: number;
}

export interface TopLogprobEntry {
  readonly id: number;
  readonly token: string;
  readonly logprob: number;
}

export interface LlamaCallRequest {
  readonly endpoint: "completion" | "chat";
  readonly body: Record<string, unknown>;
}

export interface LlamaCallResult {
  readonly ok: boolean;
  readonly text: string;
  readonly reasoningContent: string;
  readonly toolCalls: readonly {
    readonly id: string;
    readonly name: string;
    readonly arguments: string;
  }[];
  readonly stopType: string;
  readonly timings: LlamaTiming;
  readonly firstTokenMs: number;
  readonly wallMs: number;
  readonly computeDeltaNs: number;
  readonly vramKiB: number;
  readonly gttKiB: number;
  readonly idTaskBefore: number;
  readonly idTaskAfter: number;
  readonly firstTopLogprobs: readonly TopLogprobEntry[];
}

function readArgVal(args: readonly string[], flag: string): string {
  const idx = args.indexOf(flag);
  return idx >= 0 ? (args[idx + 1] ?? "") : "";
}

async function checkSlotIdle(worker: WorkerInfo): Promise<number> {
  const slots = await fetchJson<Array<{ is_processing: boolean; id_task: number }>>(
    `${worker.baseUrl}/slots`,
  );
  const slot0 = slots[0];
  if (!slot0 || slot0.is_processing) {
    throw new Error(`Slot 0 on ${worker.baseUrl} is busy`);
  }
  return slot0.id_task ?? 0;
}

/** Dynamically locate running W6800 or CPU llama-server worker from /proc; never starts/stops servers. */
export function discoverW6800Worker(kind: "w6800" | "cpu" = "w6800"): WorkerInfo {
  const stamp = currentUtcStamp();
  if (!validateIsoUtc(stamp)) {
    throw new Error(`Invalid discovery UTC stamp: ${stamp}`);
  }
  const uid = process.getuid ? process.getuid() : -1;
  const targetAlias =
    kind === "w6800" ? "Qwen4-35B-A3B-Heretic-v3:Q4_K_XL" : "Qwen3-0.6B-Q8_0.gguf";

  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number.parseInt(entry, 10);
    const procDir = path.join("/proc", entry);
    let comm = "";
    let cmdline = "";
    try {
      comm = readFileSync(path.join(procDir, "comm"), "utf8").trim();
      cmdline = readFileSync(path.join(procDir, "cmdline"), "utf8");
    } catch {
      continue;
    }
    if (comm !== "llama-server") continue;
    const args = cmdline.split("\0").filter((x) => x.length > 0);
    if (!args.includes(targetAlias)) continue;
    if (readArgVal(args, "--host") !== "127.0.0.1") continue;
    const port = Number.parseInt(readArgVal(args, "--port"), 10);
    if (!Number.isFinite(port) || port <= 0) continue;

    if (kind === "cpu") {
      return {
        kind: "cpu",
        pid,
        port,
        baseUrl: `http://127.0.0.1:${port}`,
        alias: targetAlias,
        deviceDesc: "CPU: Qwen3-0.6B-Q8_0",
        fdinfoPath: null,
        discoveredAt: stamp,
      };
    }

    const device = readArgVal(args, "--device");
    const gpuLayers = Number.parseInt(readArgVal(args, "--n-gpu-layers"), 10);
    if (!device || !Number.isFinite(gpuLayers) || gpuLayers <= 0) continue;
    let exePath = "";
    try {
      exePath = readlinkSync(path.join(procDir, "exe"));
    } catch {
      continue;
    }
    const devProc = Bun.spawnSync([exePath, "--list-devices"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const devLine = devProc.stdout
      .toString("utf8")
      .split("\n")
      .find((l) => l.trim().startsWith(`${device}:`) && l.includes("W6800"));
    if (!devLine) continue;

    let fdinfoPath: string | null = null;
    for (const fd of readdirSync(path.join(procDir, "fdinfo"))) {
      const candidate = path.join(procDir, "fdinfo", fd);
      try {
        const txt = readFileSync(candidate, "utf8");
        if (txt.includes("drm-driver:\tamdgpu") && txt.includes("drm-engine-compute:")) {
          fdinfoPath = candidate;
          break;
        }
      } catch (err) {
        void err;
      }
    }
    if (!fdinfoPath) continue;
    if (uid >= 0) {
      return {
        kind: "w6800",
        pid,
        port,
        baseUrl: `http://127.0.0.1:${port}`,
        alias: targetAlias,
        deviceDesc: devLine.trim(),
        fdinfoPath,
        discoveredAt: stamp,
      };
    }
  }
  throw new Error(`No running ${kind} worker found for ${targetAlias}`);
}

/** Read current GPU compute counter and VRAM/GTT telemetry from /proc/<pid>/fdinfo. */
export function readDrmTelemetry(worker?: WorkerInfo): DrmTelemetry {
  const w = worker ?? discoverW6800Worker("w6800");
  if (!w.fdinfoPath) {
    return { computeNs: 0, vramKiB: 0, gttKiB: 0, pdev: "cpu" };
  }
  const text = readFileSync(w.fdinfoPath, "utf8");
  const compMatch = /drm-engine-compute:\s+(\d+)\s+ns/.exec(text);
  const vramMatch = /drm-memory-vram:\s+(\d+)\s+KiB/.exec(text);
  const gttMatch = /drm-memory-gtt:\s+(\d+)\s+KiB/.exec(text);
  const pdevMatch = /drm-pdev:\s+(\S+)/.exec(text);
  if (!compMatch) {
    throw new Error(`Missing drm-engine-compute in ${w.fdinfoPath}`);
  }
  return {
    computeNs: Number.parseInt(compMatch[1] ?? "0", 10),
    vramKiB: Number.parseInt(vramMatch?.[1] ?? "0", 10),
    gttKiB: Number.parseInt(gttMatch?.[1] ?? "0", 10),
    pdev: pdevMatch?.[1] ?? "unknown",
  };
}

async function fetchJson<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`HTTP ${res.status} on ${url}: ${errText.slice(0, 300)}`);
  }
  return (await res.json()) as T;
}

async function waitSlotIdle(worker: WorkerInfo): Promise<number> {
  return checkSlotIdle(worker);
}

export async function tokenizePrompt(worker: WorkerInfo, content: string): Promise<number[]> {
  const res = await fetchJson<{ tokens: number[] }>(`${worker.baseUrl}/tokenize`, {
    content,
    add_special: true,
    parse_special: true,
  });
  return res.tokens;
}

export async function applyChatTemplate(
  worker: WorkerInfo,
  messages: readonly Record<string, unknown>[],
  enableThinking = false,
): Promise<string> {
  const res = await fetchJson<{ prompt: string }>(`${worker.baseUrl}/apply-template`, {
    messages,
    chat_template_kwargs: { enable_thinking: enableThinking },
  });
  return res.prompt;
}

/** Call /completion or /v1/chat/completions with full slot id_task + DRM compute telemetry checks. */
export async function callLlamaEndpoint(
  worker: WorkerInfo,
  req: LlamaCallRequest,
): Promise<LlamaCallResult> {
  const idTaskBefore = worker.kind === "w6800" ? await waitSlotIdle(worker) : 0;
  const drmBefore = readDrmTelemetry(worker);
  const t0 = performance.now();

  if (req.endpoint === "chat") {
    const data = await fetchJson<{
      choices: Array<{
        finish_reason: string;
        message: {
          content?: string;
          reasoning_content?: string;
          tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
        };
      }>;
      timings: LlamaTiming;
    }>(`${worker.baseUrl}/v1/chat/completions`, { ...req.body, stream: false });
    const wallMs = Number((performance.now() - t0).toFixed(3));
    const drmAfter = readDrmTelemetry(worker);
    const idTaskAfter = worker.kind === "w6800" ? await waitSlotIdle(worker) : 0;
    const msg = data.choices[0]?.message;
    return {
      ok: true,
      text: msg?.content ?? "",
      reasoningContent: msg?.reasoning_content ?? "",
      toolCalls: (msg?.tool_calls ?? []).map((tc) => ({
        id: tc.id,
        name: tc.function.name,
        arguments: tc.function.arguments,
      })),
      stopType: data.choices[0]?.finish_reason ?? "unknown",
      timings: data.timings,
      firstTokenMs: Number((data.timings.prompt_ms ?? wallMs).toFixed(3)),
      wallMs,
      computeDeltaNs: drmAfter.computeNs - drmBefore.computeNs,
      vramKiB: drmAfter.vramKiB,
      gttKiB: drmAfter.gttKiB,
      idTaskBefore,
      idTaskAfter,
      firstTopLogprobs: [],
    };
  }

  const res = await fetch(`${worker.baseUrl}/completion`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...req.body, stream: true }),
  });
  if (!res.ok || !res.body) {
    throw new Error(`HTTP ${res.status} on ${worker.baseUrl}/completion`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let text = "";
  let firstTokenMs = -1;
  let finalObj: {
    stop_type?: string;
    timings?: LlamaTiming;
    completion_probabilities?: Array<{ top_logprobs?: TopLogprobEntry[] }>;
    content?: string;
  } | null = null;
  let firstTopLogprobs: TopLogprobEntry[] = [];

  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    buf += decoder.decode(chunk.value, { stream: true });
    let nl = buf.indexOf("\n");
    while (nl >= 0) {
      const line = buf.slice(0, nl).trimEnd();
      buf = buf.slice(nl + 1);
      if (line.startsWith("data: {")) {
        const parsed = JSON.parse(line.slice(6)) as {
          stop?: boolean;
          content?: string;
          stop_type?: string;
          timings?: LlamaTiming;
          completion_probabilities?: Array<{ top_logprobs?: TopLogprobEntry[] }>;
        };
        if (parsed.stop) {
          finalObj = parsed;
          if (parsed.completion_probabilities?.[0]?.top_logprobs && firstTopLogprobs.length === 0) {
            firstTopLogprobs = parsed.completion_probabilities[0].top_logprobs;
          }
        } else {
          if (firstTokenMs < 0) {
            firstTokenMs = Number((performance.now() - t0).toFixed(3));
          }
          if (parsed.content) text += parsed.content;
          if (parsed.completion_probabilities?.[0]?.top_logprobs && firstTopLogprobs.length === 0) {
            firstTopLogprobs = parsed.completion_probabilities[0].top_logprobs;
          }
        }
      }
      nl = buf.indexOf("\n");
    }
  }
  const wallMs = Number((performance.now() - t0).toFixed(3));
  const drmAfter = readDrmTelemetry(worker);
  const idTaskAfter = worker.kind === "w6800" ? await waitSlotIdle(worker) : 0;
  if (!finalObj?.timings) {
    throw new Error("Incomplete /completion SSE stream");
  }
  return {
    ok: true,
    text: text + (finalObj.content ?? ""),
    reasoningContent: "",
    toolCalls: [],
    stopType: finalObj.stop_type ?? "unknown",
    timings: finalObj.timings,
    firstTokenMs: firstTokenMs < 0 ? wallMs : firstTokenMs,
    wallMs,
    computeDeltaNs: drmAfter.computeNs - drmBefore.computeNs,
    vramKiB: drmAfter.vramKiB,
    gttKiB: drmAfter.gttKiB,
    idTaskBefore,
    idTaskAfter,
    firstTopLogprobs,
  };
}
