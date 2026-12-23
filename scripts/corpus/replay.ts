import { evaluateCorpusEntries, renderCorpusReportAscii } from "../../src/corpus/replay.ts";
import {
  ALL_CORPUS_SOURCES,
  type CorpusSourceId,
  collectLocalCorpora,
} from "../../src/corpus/sources.ts";

const HELP_TEXT = [
  "Usage: bun run scripts/corpus/replay.ts [options]",
  "",
  "Options:",
  `  --sources LIST          Comma-separated subset (${ALL_CORPUS_SOURCES.join(",")})`,
  "  --max-e004-rate FLOAT   Fail with exit 2 if total E004 rate exceeds threshold (default: 0.01)",
  "  --json                  Print structured JSON report instead of ASCII table",
  "  -h, --help              Show this help",
].join("\n");

function main(): number {
  const argv = process.argv.slice(2);
  let json = false;
  let maxE004Rate = 0.01;
  let onlySources: CorpusSourceId[] | undefined;

  const validSet = new Set<string>(ALL_CORPUS_SOURCES);

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "-h" || arg === "--help") {
      process.stdout.write(`${HELP_TEXT}\n`);
      return 0;
    }
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--sources") {
      const raw = argv[i + 1] ?? "";
      if (raw.length === 0) {
        process.stderr.write("corpus-replay: error: missing value after '--sources'\n");
        return 3;
      }
      const list: CorpusSourceId[] = [];
      for (const item of raw.split(",")) {
        const trimmed = item.trim();
        if (!validSet.has(trimmed)) {
          process.stderr.write(`corpus-replay: error: unknown source '${trimmed}'\n`);
          return 3;
        }
        list.push(trimmed as CorpusSourceId);
      }
      onlySources = list;
      i++;
      continue;
    }
    if (arg === "--max-e004-rate") {
      const raw = argv[i + 1] ?? "";
      const parsed = Number(raw);
      if (raw.length === 0 || !Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
        process.stderr.write(`corpus-replay: error: invalid threshold '${raw}'\n`);
        return 3;
      }
      maxE004Rate = parsed;
      i++;
      continue;
    }
    process.stderr.write(`corpus-replay: error: unknown option '${arg}'\n`);
    return 3;
  }

  const collected = collectLocalCorpora({
    autoDiscover: true,
    ...(onlySources !== undefined ? { onlySources } : {}),
  });
  const report = evaluateCorpusEntries(collected.entries, collected.sources);

  if (json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`${renderCorpusReportAscii(report)}\n`);
  }

  if (report.totalEntries > 0 && report.totalE004Rate > maxE004Rate) {
    process.stderr.write(
      `corpus-replay: E004 rate ${(report.totalE004Rate * 100).toFixed(3)}% exceeds max ${(maxE004Rate * 100).toFixed(3)}%\n`,
    );
    return 2;
  }
  return 0;
}

process.exit(main());
