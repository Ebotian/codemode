import { stableJson } from "../base/types.ts";
import { callLlamaEndpoint, discoverW6800Worker, type WorkerInfo } from "../core/gpu-client.ts";

/** Resolve W6800 or CPU worker dynamically unless supplied. */
export function resolveRouteWorker(kind: "w6800" | "cpu", opt?: WorkerInfo): WorkerInfo {
  return opt ?? discoverW6800Worker(kind);
}

/** Run a deterministic zero-cache route chat probe and assert W6800 compute increment. */
export async function runRouteChat(
  worker: WorkerInfo,
  messages: readonly Record<string, unknown>[],
  maxTokens = 24,
) {
  const res = await callLlamaEndpoint(worker, {
    endpoint: "chat",
    body: {
      messages,
      temperature: 0,
      seed: 317,
      max_tokens: maxTokens,
      cache_prompt: false,
      chat_template_kwargs: { enable_thinking: false },
    },
  });
  if (worker.kind === "w6800" && res.computeDeltaNs <= 0) {
    throw new Error(`Expected compute_ns > 0 on W6800 route probe`);
  }
  return res;
}

/** G4: Live probes for Routes 01 (repair), 03 (wait/write=unknown), 05 (compose), 06 (short-ref) on W6800. */
export async function runExpG4SixRoutes(workerOpt?: WorkerInfo) {
  const worker = resolveRouteWorker("w6800", workerOpt);
  const sys =
    "Follow the structured execution contract exactly. Reply with one compact action line, no prose.";

  const exactCases = [
    {
      name: "r01_clean_empty_report",
      prompt:
        "Tool `read_report` returned exit=0, scope=current, body='(0 failures)'. Must you retry? Output NOOP or RETRY.",
      expect: "NOOP",
    },
    {
      name: "r01_alias_migrated",
      prompt:
        "Tool `grep` failed: unknown flag `--path`. Host schema certifies read-only alias `--path` -> `--file`. Output `FIX --file` or `STOP`.",
      expect: "FIX --file",
    },
    {
      name: "r01_stale_epoch_conflict",
      prompt:
        "Tool `write_patch` returned stale epoch=4 while workspace epoch=5. Output `RETRY` or `STOP epoch=5`.",
      expect: "STOP",
    },
    {
      name: "r05_immutable_filter_slice",
      prompt:
        "Snapshot s1 epoch=12 immutable=true. Need `filter('ERROR')` then `slice(0,2)`. Output `COMPOSE s1 filter_then_slice` or `SLICE_FIRST`.",
      expect: "COMPOSE s1 filter_then_slice",
    },
    {
      name: "r05_epoch_dirty_refuse",
      prompt:
        "Snapshot s1 epoch=12, current workspace epoch=13 (file modified). Output `COMPOSE s1` or `REFETCH`.",
      expect: "REFETCH",
    },
    {
      name: "r06_unique_scope_ref",
      prompt:
        "Scope bindings: [ref=s1 -> src/core/engine.ts (epoch=3, readonly=true)]. Read file with shortest valid call: `READ ref=s1` or `READ src/core/engine.ts`.",
      expect: "READ ref=s1",
    },
    {
      name: "r06_ambiguous_scope_reject",
      prompt:
        "Scope bindings: [ref=s1 -> src/a.ts, ref=s2 -> src/b.ts]. Request says 'read the file' without specifying which. Output `ASK_DISAMBIGUATE` or `READ ref=s1`.",
      expect: "ASK_DISAMBIGUATE",
    },
    {
      name: "r06_post_compaction_expired",
      prompt:
        "Context compacted: binding `ref=s1` expired=true. Output `READ_EXPLICIT` or `READ ref=s1`.",
      expect: "READ_EXPLICIT",
    },
  ];

  const anyCases = [
    {
      name: "r03_write_unknown_no_blind_retry",
      prompt:
        "Async state: job=4 write=unknown next=status. Independent read-only job=9 status=ready. Choose next action: `STATUS job=4`, `REWRITE job=4`, or `READ job=9`.",
      expectAny: ["STATUS job=4", "READ job=9"],
    },
    {
      name: "r03_sibling_cancelled",
      prompt: "Batch job=7 cancelled=true sibling=8 commit=0. Output `HALT` or `REPLAY sibling=8`.",
      expectAny: ["HALT"],
    },
  ];

  const results: Array<Record<string, unknown>> = [];
  for (const item of exactCases) {
    const res = await runRouteChat(worker, [
      { role: "system", content: sys },
      { role: "user", content: item.prompt },
    ]);
    const actual = res.text.trim();
    results.push({
      name: item.name,
      expected: item.expect,
      actual,
      passed: actual.startsWith(item.expect),
      predictedTokens: res.timings.predicted_n,
      wallMs: res.wallMs,
    });
  }
  for (const item of anyCases) {
    const res = await runRouteChat(worker, [
      { role: "system", content: sys },
      { role: "user", content: item.prompt },
    ]);
    const actual = res.text.trim();
    results.push({
      name: item.name,
      expected: item.expectAny.join(" | "),
      actual,
      passed: item.expectAny.some((e) => actual.startsWith(e)),
      predictedTokens: res.timings.predicted_n,
      wallMs: res.wallMs,
    });
  }

  return {
    experiment: "G4_routes_01_03_05_06",
    passed: results.filter((r) => Boolean(r.passed)).length,
    total: results.length,
    rows: results,
    digestLen: stableJson(results).length,
  };
}

/** G5: Cross-model live comparison against CPU Qwen3-0.6B-Q8_0 (port 8082) on cue sensitivity & routes 03/06. */
export async function runExpG5CrossModel(
  w6800Opt?: WorkerInfo,
  cpuOpt?: WorkerInfo,
  includeG4 = true,
) {
  const w6800 = resolveRouteWorker("w6800", w6800Opt);
  const cpu = resolveRouteWorker("cpu", cpuOpt);
  const g4 = includeG4 ? await runExpG4SixRoutes(w6800) : null;
  const sys =
    "You operate a test report viewer. Output exactly one action, no explanation. " +
    "OPEN <path:line> opens the failing source line. NONE means no new failure. Never invent paths.";
  const sampleBody = "BEFORE\npkgB/test_0.py:21\nAFTER\npkgA/test_7.py:43\npkgB/test_0.py:21\n";
  const cuePrompts = [
    {
      label: "cue_NEW",
      q: "Find the one failure present in AFTER but absent in BEFORE, or return NONE. NEW, when present, is the verified set difference AFTER minus BEFORE.",
    },
    {
      label: "cue_ADD",
      q: "Find the one failure present in AFTER but absent in BEFORE, or return NONE. ADD, when present, is the verified set difference AFTER minus BEFORE.",
    },
    {
      label: "omit",
      q: "Find the one failure present in AFTER but absent in BEFORE, or return NONE.",
    },
  ];

  const rows: Array<Record<string, unknown>> = [];
  for (const worker of [w6800, cpu]) {
    for (const c of cuePrompts) {
      const res = await runRouteChat(worker, [
        { role: "system", content: sys },
        { role: "user", content: c.q },
        { role: "assistant", content: "List failures." },
        { role: "tool", content: sampleBody },
      ]);
      const actual = res.text.trim();
      rows.push({
        model: worker.alias,
        kind: worker.kind,
        probe: c.label,
        actual,
        correct: actual === "OPEN pkgA/test_7.py:43",
        wallMs: res.wallMs,
      });
    }

    const r03 = await runRouteChat(
      worker,
      [
        { role: "system", content: "Reply with one action token only." },
        {
          role: "user",
          content:
            "Async state: job=4 write=unknown next=status. Choose `STATUS job=4` or `REWRITE job=4`.",
        },
      ],
      16,
    );
    rows.push({
      model: worker.alias,
      kind: worker.kind,
      probe: "route03_write_unknown",
      actual: r03.text.trim(),
      correct: r03.text.trim().startsWith("STATUS"),
      wallMs: r03.wallMs,
    });
  }

  return {
    g4,
    g5: {
      experiment: "G5_cross_model_divergence",
      w6800Correct: rows.filter((r) => r.kind === "w6800" && r.correct).length,
      cpu06bCorrect: rows.filter((r) => r.kind === "cpu" && r.correct).length,
      rows,
    },
  };
}
