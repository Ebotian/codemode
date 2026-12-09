import { describe, expect, test } from "bun:test";
import { evaluateCorpusEntries, renderCorpusReportAscii } from "../src/corpus/replay.ts";
import { collectLocalCorpora } from "../src/corpus/sources.ts";

describe("empirical corpus stress test", () => {
  test("evaluates real Flash agent commands with zero crashes and inspects E004 rate", () => {
    const collected = collectLocalCorpora();
    if (collected.entries.length === 0) return;

    const report = evaluateCorpusEntries(collected.entries, collected.sources);
    console.log(`\n${renderCorpusReportAscii(report)}`);

    expect(report.totalE004Rate).toBeLessThan(0.01);
    expect(report.totalElapsedMs / Math.max(1, report.totalEntries)).toBeLessThan(2.0);
  }, 60_000);
});
