export type CorpusSourceId =
  | "agy"
  | "pi"
  | "qwen"
  | "codex"
  | "claude"
  | "opencode"
  | "rsi-replay"
  | "harbor";

export const ALL_CORPUS_SOURCES: readonly CorpusSourceId[] = [
  "agy",
  "pi",
  "qwen",
  "codex",
  "claude",
  "opencode",
  "rsi-replay",
  "harbor",
];

export interface CorpusEntry {
  readonly source: CorpusSourceId;
  readonly kind: "shell" | "codemode";
  readonly text: string;
  readonly toolName: string;
  readonly model?: string;
  readonly file?: string;
}

export interface CorpusSourceStatus {
  readonly id: CorpusSourceId;
  readonly envVar: string;
  readonly path: string;
  readonly active: boolean;
  readonly exists: boolean;
  readonly filesScanned: number;
  readonly shellCount: number;
  readonly codemodeCount: number;
}

export interface CorpusDiscoveryOptions {
  readonly autoDiscover?: boolean;
  readonly homeDir?: string;
  readonly env?: Record<string, string | undefined>;
  readonly onlySources?: readonly CorpusSourceId[];
}

export interface CollectorStats {
  readonly files: number;
  readonly shell: number;
  readonly cm: number;
}
