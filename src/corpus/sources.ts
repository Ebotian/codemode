import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { runSourceCollector } from "./collectors.ts";
import {
  ALL_CORPUS_SOURCES,
  type CorpusDiscoveryOptions,
  type CorpusEntry,
  type CorpusSourceId,
  type CorpusSourceStatus,
} from "./types.ts";

export {
  ALL_CORPUS_SOURCES,
  type CorpusDiscoveryOptions,
  type CorpusEntry,
  type CorpusSourceId,
  type CorpusSourceStatus,
};

interface SourceSpec {
  readonly id: CorpusSourceId;
  readonly envVar: string;
  readonly defaultRelPath: string;
}

const SOURCE_SPECS: readonly SourceSpec[] = [
  { id: "agy", envVar: "CM_CORPUS_AGY_DIR", defaultRelPath: ".gemini/antigravity-cli/brain" },
  { id: "pi", envVar: "CM_CORPUS_PI_DIR", defaultRelPath: ".pi/agent/sessions" },
  { id: "qwen", envVar: "CM_CORPUS_QWEN_DIR", defaultRelPath: ".qwen/projects" },
  { id: "codex", envVar: "CM_CORPUS_CODEX_DIR", defaultRelPath: ".codex/sessions" },
  { id: "claude", envVar: "CM_CORPUS_CLAUDE_DIR", defaultRelPath: ".claude/projects" },
  {
    id: "opencode",
    envVar: "CM_CORPUS_OPENCODE_DB",
    defaultRelPath: ".local/share/opencode/opencode.db",
  },
  { id: "rsi-replay", envVar: "CM_CORPUS_REPLAY_DIR", defaultRelPath: "rsi-dev/viz/public/replay" },
  { id: "harbor", envVar: "CM_CORPUS_HARBOR_DIR", defaultRelPath: "harbor-runs/jobs/agent" },
];

export function collectLocalCorpora(opts: CorpusDiscoveryOptions = {}): {
  readonly entries: readonly CorpusEntry[];
  readonly sources: readonly CorpusSourceStatus[];
} {
  const env = opts.env ?? process.env;
  const homeDir = opts.homeDir ?? os.homedir();
  const autoDiscover = opts.autoDiscover === true || env.CM_CORPUS_AUTO === "1";
  const onlySet = opts.onlySources !== undefined ? new Set(opts.onlySources) : null;

  const entries: CorpusEntry[] = [];
  const sources: CorpusSourceStatus[] = [];

  for (const spec of SOURCE_SPECS) {
    if (onlySet !== null && !onlySet.has(spec.id)) continue;
    const envVal = env[spec.envVar];
    const hasEnv = typeof envVal === "string" && envVal.length > 0;
    const candidatePath = hasEnv ? envVal : path.join(homeDir, spec.defaultRelPath);
    const active = hasEnv || autoDiscover;
    const exists = existsSync(candidatePath);

    if (!active || !exists) {
      sources.push({
        id: spec.id,
        envVar: spec.envVar,
        path: candidatePath,
        active,
        exists,
        filesScanned: 0,
        shellCount: 0,
        codemodeCount: 0,
      });
      continue;
    }

    const stats = runSourceCollector(spec.id, candidatePath, entries);
    sources.push({
      id: spec.id,
      envVar: spec.envVar,
      path: candidatePath,
      active: true,
      exists: true,
      filesScanned: stats.files,
      shellCount: stats.shell,
      codemodeCount: stats.cm,
    });
  }

  return { entries, sources };
}
