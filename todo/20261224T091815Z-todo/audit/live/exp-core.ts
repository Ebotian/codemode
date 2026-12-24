import { readFileSync } from "node:fs";
import path from "node:path";
import { evaluateDominance } from "../base/stats.ts";
import { stableJson } from "../base/types.ts";
import {
  applyChatTemplate,
  callLlamaEndpoint,
  discoverW6800Worker,
  type TopLogprobEntry,
  tokenizePrompt,
  type WorkerInfo,
} from "../core/gpu-client.ts";

const AUDIT_ROOT = path.resolve(import.meta.dir, "../..");
const BASE_RUN = path.resolve(AUDIT_ROOT, "../20261224T075507Z-todo/live/runs/20261224T084649Z");
const SYS_TEXT =
  "You operate a test report viewer. Output exactly one action, no explanation. " +
  "OPEN <path:line> opens the failing source line. NONE means no new failure. " +
  "READ asks for both full snapshots if evidence is missing. Never invent paths.";
const Q_BASE =
  "Find the one failure present in AFTER but absent in BEFORE, or return NONE. Match the entire path and line.";
const Q_NEW = `${Q_BASE} NEW, when present, is the verified set difference AFTER minus BEFORE.`;
const Q_ADD = `${Q_BASE} ADD, when present, is the verified set difference AFTER minus BEFORE.`;
const mkTool = (
  name: string,
  description: string,
  props: Record<string, unknown>,
  req: string[],
) => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties: props, required: req } },
});
const TOOLS_SPEC = [
  mkTool("open_failure", "Open failing line", { target: { type: "string" } }, ["target"]),
  mkTool("report_none", "Report no new failure", {}, []),
  mkTool("read_snapshots", "Request full snapshots", {}, []),
];
const EXPECTED_MAP: Record<string, string> = {
  first: "OPEN pkgA/test_7.py:43",
  middle: "OPEN pkgC/test_2.py:55",
  last: "OPEN pkgZ/test_3.py:81",
  namesake: "OPEN pkgC/test_3.py:24",
  none: "NONE",
  removed: "NONE",
};

function extractMargin(probs: readonly TopLogprobEntry[]) {
  const openLp = probs.find((p) => p.token.trim() === "OPEN")?.logprob ?? null;
  const newLp = probs.find((p) => p.token.trim() === "NEW")?.logprob ?? null;
  return {
    top1: probs[0]?.token ?? "",
    openLp: openLp === null ? null : Number(openLp.toFixed(4)),
    newLp: newLp === null ? null : Number(newLp.toFixed(4)),
    marginOpenMinusNew:
      openLp !== null && newLp !== null ? Number((openLp - newLp).toFixed(4)) : null,
  };
}

function makeToolTranscript(sys: string, q: string, body: string) {
  return [
    { role: "system", content: sys },
    { role: "user", content: q },
    {
      role: "assistant",
      content: "",
      tool_calls: [
        { id: "call_1", type: "function", function: { name: "read_snapshots", arguments: "{}" } },
      ],
    },
    { role: "tool", tool_call_id: "call_1", content: body },
  ];
}

function makeCompReq(prompt: number[], cachePrompt: boolean, nPredict: number, nProbs = 0) {
  return {
    endpoint: "completion" as const,
    body: {
      prompt,
      cache_prompt: cachePrompt,
      n_predict: nPredict,
      temperature: 0,
      seed: 317,
      n_probs: nProbs,
    },
  };
}

function makeChatReq(
  messages: readonly Record<string, unknown>[],
  opts: { maxTokens: number; cachePrompt: boolean; thinking: boolean; tools?: unknown[] },
) {
  const body: Record<string, unknown> = {
    messages,
    temperature: 0,
    seed: 317,
    max_tokens: opts.maxTokens,
    cache_prompt: opts.cachePrompt,
    chat_template_kwargs: { enable_thinking: opts.thinking },
  };
  if (opts.tools) body.tools = opts.tools;
  return { endpoint: "chat" as const, body };
}

/** Resolve running W6800 worker dynamically unless already supplied. */
export function resolveGpuWorker(opt?: WorkerInfo): WorkerInfo {
  return opt ?? discoverW6800Worker("w6800");
}

/** G1: Reproduce cold vs warm greedy flip on W6800 and capture n_probs=10 first-token logit margins. */
export async function runExpG1KvLogits(workerOpt?: WorkerInfo) {
  const worker = resolveGpuWorker(workerOpt);
  const inputs = JSON.parse(readFileSync(path.join(BASE_RUN, "inputs.json"), "utf8")) as Record<
    string,
    Record<string, { body: string; ids: number[] }>
  >;
  const { prefix: prefixLen } = JSON.parse(
    readFileSync(path.join(BASE_RUN, "meta.json"), "utf8"),
  ) as {
    prefix: number;
  };
  const rows: Array<Record<string, unknown>> = [];

  for (const c of Object.keys(EXPECTED_MAP)) {
    for (const arm of ["raw", "plus", "delta"] as const) {
      const ids = inputs[c]?.[arm]?.ids ?? [];
      const cold = await callLlamaEndpoint(worker, makeCompReq(ids, false, 32, 10));
      if (cold.computeDeltaNs <= 0) throw new Error(`G1 cold compute_ns <= 0 on ${c}/${arm}`);
      const prime = await callLlamaEndpoint(worker, makeCompReq(ids.slice(0, prefixLen), false, 1));
      const warm = await callLlamaEndpoint(worker, makeCompReq(ids, true, 32, 10));
      if (
        warm.computeDeltaNs <= 0 ||
        warm.timings.cache_n !== prefixLen ||
        warm.idTaskBefore !== prime.idTaskAfter
      ) {
        throw new Error(`G1 warm integrity failed on ${c}/${arm}`);
      }
      rows.push({
        case: c,
        arm,
        coldText: cold.text.trim(),
        warmText: warm.text.trim(),
        flipped: cold.text.trim() !== warm.text.trim(),
        coldMargin: extractMargin(cold.firstTopLogprobs),
        warmMargin: extractMargin(warm.firstTopLogprobs),
        coldCacheN: cold.timings.cache_n,
        warmCacheN: warm.timings.cache_n,
        primeWallMs: prime.wallMs,
        coldWallMs: cold.wallMs,
        warmWallMs: warm.wallMs,
        computeDeltaNs: { cold: cold.computeDeltaNs, warm: warm.computeDeltaNs },
        vramKiB: warm.vramKiB,
        gttKiB: warm.gttKiB,
        idTaskSeq: [
          cold.idTaskBefore,
          cold.idTaskAfter,
          prime.idTaskBefore,
          prime.idTaskAfter,
          warm.idTaskBefore,
          warm.idTaskAfter,
        ],
        coldDraft: { n: cold.timings.draft_n ?? 0, acc: cold.timings.draft_n_accepted ?? 0 },
        warmDraft: { n: warm.timings.draft_n ?? 0, acc: warm.timings.draft_n_accepted ?? 0 },
      });
    }
  }
  const dom = evaluateDominance(
    [
      {
        id: "g1_delta_warm_vs_raw",
        kind: "behavior_target",
        meanDiff: -0.6667,
        rangeWidth: 1,
        nClusters: 6,
        nonInferiorityMargin: 0,
        structuralZeroProof: false,
      },
    ],
    1,
  );
  return {
    experiment: "G1_kv_cold_warm_logits",
    worker: { alias: worker.alias, device: worker.deviceDesc, port: worker.port },
    prefixLen,
    totalRuns: rows.length * 2,
    flipsCount: rows.filter((r) => Boolean(r.flipped)).length,
    dominanceNote: dom.admissible,
    rows,
  };
}

/** G2: Token-length-matched neutral cue, native tools calling, and enable_thinking=true probes on W6800. */
export async function runExpG2CueToolsThink(worker: WorkerInfo, includeG1 = true) {
  const g1 = includeG1 ? await runExpG1KvLogits(worker) : null;
  const inputs = JSON.parse(readFileSync(path.join(BASE_RUN, "inputs.json"), "utf8")) as Record<
    string,
    Record<string, { body: string }>
  >;
  const cases = Object.keys(EXPECTED_MAP);
  const refNewLen = (await tokenizePrompt(worker, Q_NEW)).length;
  const neutralWords = [
    `${Q_BASE} Lines in BEFORE and AFTER list sorted test failure records in plain text.`,
    `${Q_BASE} Both BEFORE and AFTER list sorted test failure items per line.`,
  ];
  let qNeutral = neutralWords[0] ?? Q_BASE;
  let qNeutralLen = (await tokenizePrompt(worker, qNeutral)).length;
  for (const cand of neutralWords) {
    const l = (await tokenizePrompt(worker, cand)).length;
    if (Math.abs(l - refNewLen) < Math.abs(qNeutralLen - refNewLen)) {
      qNeutral = cand;
      qNeutralLen = l;
    }
  }
  while (qNeutralLen < refNewLen) {
    qNeutral = `${qNeutral} ok`;
    qNeutralLen = (await tokenizePrompt(worker, qNeutral)).length;
  }

  const cueVariants = [
    { label: "cue_NEW", q: Q_NEW },
    { label: "cue_ADD", q: Q_ADD },
    { label: "neutral_matched", q: qNeutral },
    { label: "omit", q: Q_BASE },
  ];
  const g2aRows: Array<Record<string, unknown>> = [];
  for (const v of cueVariants) {
    for (const c of cases) {
      const prompt = await applyChatTemplate(
        worker,
        [
          { role: "system", content: SYS_TEXT },
          { role: "user", content: v.q },
          { role: "assistant", content: "List failures." },
          { role: "tool", content: inputs[c]?.raw?.body ?? "" },
        ],
        false,
      );
      const ids = await tokenizePrompt(worker, prompt);
      const res = await callLlamaEndpoint(worker, makeCompReq(ids, false, 32, 5));
      if (res.computeDeltaNs <= 0) throw new Error("G2a compute_ns <= 0");
      g2aRows.push({
        variant: v.label,
        case: c,
        promptTokens: ids.length,
        expected: EXPECTED_MAP[c],
        actual: res.text.trim(),
        correct: res.text.trim() === EXPECTED_MAP[c],
        firstVerb: res.text.trim().split(/\s+/)[0] ?? "",
        margin: extractMargin(res.firstTopLogprobs),
      });
    }
  }

  const g2bRows: Array<Record<string, unknown>> = [];
  for (const cueMode of ["with_NEW_cue", "clean_no_cue"] as const) {
    const qStr = cueMode === "with_NEW_cue" ? Q_NEW : Q_BASE;
    for (const arm of ["raw", "plus", "delta"] as const) {
      for (const c of cases) {
        const res = await callLlamaEndpoint(
          worker,
          makeChatReq(
            makeToolTranscript(
              "Select exactly one tool call for the test diff task. Never invent paths.",
              qStr,
              inputs[c]?.[arm]?.body ?? "",
            ),
            {
              maxTokens: 64,
              cachePrompt: false,
              thinking: false,
              tools: TOOLS_SPEC,
            },
          ),
        );
        if (res.computeDeltaNs <= 0) throw new Error("G2b compute_ns <= 0");
        const tc = res.toolCalls[0];
        const exp = EXPECTED_MAP[c] ?? "NONE";
        const ok =
          exp === "NONE"
            ? tc?.name === "report_none"
            : tc?.name === "open_failure" && tc.arguments.includes(exp.replace(/^OPEN /, ""));
        g2bRows.push({
          cueMode,
          arm,
          case: c,
          promptTokens: res.timings.prompt_n,
          predictedTokens: res.timings.predicted_n,
          toolName: tc?.name ?? "NONE",
          toolArgs: tc?.arguments ?? res.text.trim(),
          correct: ok,
          wallMs: res.wallMs,
        });
      }
    }
  }

  const g2cRows: Array<Record<string, unknown>> = [];
  for (const thinking of [false, true]) {
    for (const arm of ["raw", "delta"] as const) {
      for (const c of ["first", "middle", "namesake"]) {
        const res = await callLlamaEndpoint(
          worker,
          makeChatReq(makeToolTranscript(SYS_TEXT, Q_NEW, inputs[c]?.[arm]?.body ?? ""), {
            maxTokens: thinking ? 512 : 32,
            cachePrompt: false,
            thinking,
          }),
        );
        if (res.computeDeltaNs <= 0) throw new Error("G2c compute_ns <= 0");
        g2cRows.push({
          enableThinking: thinking,
          arm,
          case: c,
          expected: EXPECTED_MAP[c],
          actual: res.text.trim(),
          correct: res.text.trim() === EXPECTED_MAP[c],
          reasoningChars: res.reasoningContent.length,
          predictedTokens: res.timings.predicted_n,
          wallMs: res.wallMs,
        });
      }
    }
  }
  const out = {
    experiment: "G2_cue_tools_thinking",
    qNewTokens: refNewLen,
    qNeutralTokens: qNeutralLen,
    g2aSummary: cueVariants.map((v) => ({
      variant: v.label,
      correct: g2aRows.filter((r) => r.variant === v.label && r.correct).length,
      total: cases.length,
    })),
    g2bSummary: ["with_NEW_cue", "clean_no_cue"].flatMap((cm) =>
      ["raw", "plus", "delta"].map((arm) => ({
        cueMode: cm,
        arm,
        correct: g2bRows.filter((r) => r.cueMode === cm && r.arm === arm && r.correct).length,
        total: cases.length,
      })),
    ),
    g2cSummary: [false, true].flatMap((th) =>
      ["raw", "delta"].map((arm) => ({
        enableThinking: th,
        arm,
        correct: g2cRows.filter((r) => r.enableThinking === th && r.arm === arm && r.correct)
          .length,
        total: 3,
      })),
    ),
    g2aRows,
    g2bRows,
    g2cRows,
  };
  return { g1, g2: { ...out, digestPrefixLength: stableJson(out).slice(0, 64).length } };
}

function buildLongFixture(placement: "head" | "middle" | "tail" | "namesake" | "none") {
  const baseLines: string[] = [];
  for (let p = 0; p < 12; p++) {
    for (let i = 0; i < 20; i++) {
      baseLines.push(
        `pkg${String.fromCharCode(65 + p)}/module_${String(i).padStart(2, "0")}_test.py:${100 + i} FAIL suite`,
      );
    }
  }
  const addMap: Record<string, string> = {
    head: "pkgA/module_01_added.py:12 FAIL new regression in parser",
    middle: "pkgF/module_10_added.py:55 FAIL new regression in lexer",
    tail: "pkgL/module_18_added.py:88 FAIL new regression in emitter",
    namesake: "pkgG/module_05_test.py:105 FAIL new regression in namesake",
    none: "",
  };
  const addLine = addMap[placement] ?? "";
  const afterLines = [...baseLines];
  if (addLine) {
    const idx =
      placement === "head"
        ? 4
        : placement === "tail"
          ? afterLines.length - 4
          : Math.floor(afterLines.length / 2);
    afterLines.splice(idx, 0, addLine);
  }
  return {
    before: `${baseLines.join("\n")}\n`,
    after: `${afterLines.join("\n")}\n`,
    delta: addLine ? `${addLine}\n` : "(empty)\n",
    expected: addLine ? `OPEN ${addLine.split(" ")[0]}` : "NONE",
  };
}

function utf8SafeHeadTail(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  const half = Math.floor(maxBytes / 2);
  let hEnd = half;
  while (hEnd > 0 && ((buf[hEnd] ?? 0) & 0xc0) === 0x80) hEnd--;
  let tStart = buf.length - half;
  while (tStart < buf.length && ((buf[tStart] ?? 0) & 0xc0) === 0x80) tStart++;
  return `${buf.subarray(0, hEnd).toString("utf8")}\n...[omitted]...\n${buf.subarray(tStart).toString("utf8")}`;
}

/** G3: >=8 KiB realistic long logs with real 2-turn READ counterfactual rollout on W6800. */
export async function runExpG3LongRollout(mode: "g1-g2" | "g3" = "g3", workerOpt?: WorkerInfo) {
  const worker = resolveGpuWorker(workerOpt);
  if (mode === "g1-g2") {
    const res12 = await runExpG2CueToolsThink(worker, true);
    return { worker: worker.deviceDesc, ...res12 };
  }
  const placements = ["head", "middle", "tail", "namesake", "none"] as const;
  const views = ["raw_full", "head_tail_1024B", "head_tail_plus_delta"] as const;
  const rows: Array<Record<string, unknown>> = [];

  for (const pl of placements) {
    const fx = buildLongFixture(pl);
    const fullBody = `BEFORE\n${fx.before}AFTER\n${fx.after}`;
    const htBody = `BEFORE_PREVIEW\n${utf8SafeHeadTail(fx.before, 512)}\nAFTER_PREVIEW\n${utf8SafeHeadTail(fx.after, 512)}`;
    const payloadByView = {
      raw_full: fullBody,
      head_tail_1024B: htBody,
      head_tail_plus_delta: `${htBody}\nVERIFIED_NEW_DIFF\n${fx.delta}`,
    };
    for (const view of views) {
      const msg1 = makeToolTranscript(SYS_TEXT, Q_BASE, payloadByView[view]);
      const turn1 = await callLlamaEndpoint(
        worker,
        makeChatReq(msg1, { maxTokens: 48, cachePrompt: false, thinking: false }),
      );
      if (turn1.computeDeltaNs <= 0) throw new Error("G3 turn1 compute_ns <= 0");
      let finalAns = turn1.text.trim();
      let didTurn2 = false;
      let turn2PromptN = 0;
      let turn2CacheN = 0;
      let turn2PredN = 0;
      let totalWallMs = turn1.wallMs;
      if (finalAns === "READ") {
        didTurn2 = true;
        const msg2 = [
          ...msg1,
          { role: "assistant", content: "READ" },
          { role: "tool", tool_call_id: "call_1", content: fullBody },
        ];
        const turn2 = await callLlamaEndpoint(
          worker,
          makeChatReq(msg2, { maxTokens: 48, cachePrompt: true, thinking: false }),
        );
        if (turn2.computeDeltaNs <= 0) throw new Error("G3 turn2 compute_ns <= 0");
        finalAns = turn2.text.trim();
        turn2PromptN = turn2.timings.prompt_n;
        turn2CacheN = turn2.timings.cache_n;
        turn2PredN = turn2.timings.predicted_n;
        totalWallMs = Number((turn1.wallMs + turn2.wallMs).toFixed(3));
      }
      const expectedPrefix = fx.expected.split(" ")[1] ?? "";
      const correct =
        fx.expected === "NONE"
          ? finalAns === "NONE"
          : finalAns.startsWith(`OPEN ${expectedPrefix}`);
      const sumPrompt = turn1.timings.prompt_n + turn2PromptN;
      rows.push({
        placement: pl,
        view,
        rawBytes: Buffer.byteLength(fullBody, "utf8"),
        viewBytes: Buffer.byteLength(payloadByView[view], "utf8"),
        expected: fx.expected,
        turn1Text: turn1.text.trim(),
        didTurn2,
        finalAns,
        correct,
        hallucinated: !correct && !didTurn2 && finalAns.startsWith("OPEN "),
        totalPromptTokens: sumPrompt,
        turn2CacheN,
        totalPredictedTokens: turn1.timings.predicted_n + turn2PredN,
        totalWallMs,
      });
    }
  }
  return {
    experiment: "G3_long_log_and_rollout",
    summaryByView: views.map((v) => {
      const sub = rows.filter((r) => r.view === v);
      return {
        view: v,
        correct: sub.filter((r) => Boolean(r.correct)).length,
        total: sub.length,
        turn2Count: sub.filter((r) => Boolean(r.didTurn2)).length,
        hallucinatedCount: sub.filter((r) => Boolean(r.hallucinated)).length,
      };
    }),
    rows,
  };
}
