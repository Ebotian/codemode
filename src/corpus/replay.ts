import type { BoundaryContext } from "../core/boundary.ts";
import { type CmConfig, DEFAULT_CONFIG } from "../core/config.ts";
import { sanitizeSingleLine } from "../core/diagnostics/diagnostic.ts";
import { evaluateCodemode, evaluateCommand } from "../core/engine.ts";
import type { CorpusEntry, CorpusSourceId, CorpusSourceStatus } from "./sources.ts";

export interface SourceReplayStats {
  readonly id: CorpusSourceId;
  readonly active: boolean;
  readonly exists: boolean;
  readonly filesScanned: number;
  readonly shellCount: number;
  readonly codemodeCount: number;
  readonly totalCount: number;
  readonly blockedCount: number;
  readonly elapsedMs: number;
  readonly p50Ms: number;
  readonly p99Ms: number;
  readonly hitCounts: Record<string, number>;
  readonly e004Count: number;
  readonly e004Rate: number;
  readonly e004Samples: readonly string[];
}

export interface CorpusReplayReport {
  readonly sources: readonly SourceReplayStats[];
  readonly totalEntries: number;
  readonly totalShell: number;
  readonly totalCodemode: number;
  readonly totalBlocked: number;
  readonly totalE004: number;
  readonly totalE004Rate: number;
  readonly totalElapsedMs: number;
  readonly hitCounts: Record<string, number>;
}

const OFFLINE_BOUNDARY: BoundaryContext = {
  rootDir: "/root/wt",
  configGlobs: [],
  tddMathcheckRoot: null,
  tddMathcheckReadonlyFiles: new Set(),
  tddMathcheckDirPrefixes: [],
  tddMathcheckContractGlobs: [],
};

function roundMs(ms: number): number {
  return Math.round(ms * 1000) / 1000;
}

function sortedHitsRecord(counts: Map<string, number>): Record<string, number> {
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return Object.fromEntries(sorted);
}

export function evaluateCorpusEntries(
  entries: readonly CorpusEntry[],
  statuses: readonly CorpusSourceStatus[],
  config: CmConfig = DEFAULT_CONFIG,
): CorpusReplayReport {
  const bySource = new Map<CorpusSourceId, CorpusEntry[]>();
  for (const st of statuses) {
    bySource.set(st.id, []);
  }
  for (const entry of entries) {
    const arr = bySource.get(entry.source);
    if (arr !== undefined) {
      arr.push(entry);
    } else {
      bySource.set(entry.source, [entry]);
    }
  }

  const totalHits = new Map<string, number>();
  const sourceStats: SourceReplayStats[] = [];
  let totalEntries = 0;
  let totalShell = 0;
  let totalCodemode = 0;
  let totalBlocked = 0;
  let totalE004 = 0;
  let totalElapsed = 0;

  for (const st of statuses) {
    const list = bySource.get(st.id) ?? [];
    const latencies: number[] = [];
    const hits = new Map<string, number>();
    const e004Samples: string[] = [];
    let blocked = 0;
    let e004Count = 0;
    let shellCount = 0;
    let codemodeCount = 0;

    const tStart = performance.now();
    for (const item of list) {
      if (item.kind === "shell") shellCount++;
      else codemodeCount++;

      const t0 = performance.now();
      const verdict =
        item.kind === "shell"
          ? evaluateCommand(
              { command: item.text, cwd: "/root/wt", boundary: OFFLINE_BOUNDARY },
              config,
            )
          : evaluateCodemode(
              { code: item.text, cwd: "/root/wt", boundary: OFFLINE_BOUNDARY },
              config,
            );
      latencies.push(performance.now() - t0);

      if (!verdict.ok) blocked++;
      const seenCodes = new Set<string>();
      for (const d of verdict.diagnostics) {
        if (!seenCodes.has(d.code)) {
          seenCodes.add(d.code);
          hits.set(d.code, (hits.get(d.code) ?? 0) + 1);
          totalHits.set(d.code, (totalHits.get(d.code) ?? 0) + 1);
        }
        if (d.code === "E004" && e004Samples.length < 5) {
          e004Samples.push(
            `${sanitizeSingleLine(d.message, 80)} :: ${sanitizeSingleLine(item.text, 120)}`,
          );
        }
      }
      if (seenCodes.has("E004")) e004Count++;
    }
    const elapsed = performance.now() - tStart;
    latencies.sort((a, b) => a - b);
    const p50 = latencies[Math.floor(latencies.length * 0.5)] ?? 0;
    const p99 = latencies[Math.floor(latencies.length * 0.99)] ?? 0;
    const total = list.length;

    totalEntries += total;
    totalShell += shellCount;
    totalCodemode += codemodeCount;
    totalBlocked += blocked;
    totalE004 += e004Count;
    totalElapsed += elapsed;

    sourceStats.push({
      id: st.id,
      active: st.active,
      exists: st.exists,
      filesScanned: st.filesScanned,
      shellCount,
      codemodeCount,
      totalCount: total,
      blockedCount: blocked,
      elapsedMs: roundMs(elapsed),
      p50Ms: roundMs(p50),
      p99Ms: roundMs(p99),
      hitCounts: sortedHitsRecord(hits),
      e004Count,
      e004Rate: total > 0 ? e004Count / total : 0,
      e004Samples,
    });
  }

  return {
    sources: sourceStats,
    totalEntries,
    totalShell,
    totalCodemode,
    totalBlocked,
    totalE004,
    totalE004Rate: totalEntries > 0 ? totalE004 / totalEntries : 0,
    totalElapsedMs: roundMs(totalElapsed),
    hitCounts: sortedHitsRecord(totalHits),
  };
}

export function renderCorpusReportAscii(report: CorpusReplayReport): string {
  const lines: string[] = [];
  const totalRatePct = (report.totalE004Rate * 100).toFixed(3);
  lines.push(
    `@CORPUS entries=${report.totalEntries} shell=${report.totalShell} codemode=${report.totalCodemode} blocked=${report.totalBlocked} e004=${report.totalE004} (${totalRatePct}%) elapsed=${report.totalElapsedMs.toFixed(1)}ms`,
  );
  lines.push(
    "source       state   files   shell  codemode  blocked  e004(rate%)   p50ms   p99ms  hits",
  );
  lines.push(
    "-----------  ------  -----  ------  --------  -------  -----------  ------  ------  ----",
  );

  for (const s of report.sources) {
    const state = !s.active ? "off" : !s.exists ? "miss" : "ok";
    const rate = `${s.e004Count}(${(s.e004Rate * 100).toFixed(2)}%)`;
    const hitsStr = Object.entries(s.hitCounts)
      .map(([k, v]) => `${k}=${v}`)
      .join(",");
    lines.push(
      `${s.id.padEnd(11)}  ${state.padEnd(6)}  ${String(s.filesScanned).padStart(5)}  ${String(s.shellCount).padStart(6)}  ${String(s.codemodeCount).padStart(8)}  ${String(s.blockedCount).padStart(7)}  ${rate.padStart(11)}  ${s.p50Ms.toFixed(2).padStart(6)}  ${s.p99Ms.toFixed(2).padStart(6)}  ${hitsStr || "-"}`,
    );
  }

  for (const s of report.sources) {
    for (const sample of s.e004Samples) {
      lines.push(`  sample[E004:${s.id}]: ${sample}`);
    }
  }
  return lines.join("\n");
}
