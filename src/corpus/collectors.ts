import { Database } from "bun:sqlite";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { CollectorStats, CorpusEntry, CorpusSourceId } from "./types.ts";

const SHELL_TOOL_NAMES = new Set([
  "run_shell_command",
  "run_command",
  "exec_command",
  "bash",
  "Bash",
  "sh",
  "shell",
  "shell_command",
  "execute_command",
  "terminal",
]);

function asRecord(v: unknown): Record<string, unknown> | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  return v as Record<string, unknown>;
}

function asString(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function tryParseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (err) {
    void err;
    return null;
  }
}

function unquoteAgyString(v: unknown): string {
  if (typeof v !== "string") return "";
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    const parsed = tryParseJson(v);
    if (typeof parsed === "string") return parsed;
  }
  return v;
}

function readJsonLines(filePath: string): unknown[] {
  let content = "";
  try {
    content = readFileSync(filePath, "utf8");
  } catch (err) {
    void err;
    return [];
  }
  const rows: unknown[] = [];
  for (const line of content.split("\n")) {
    if (line.trim().length === 0) continue;
    const obj = tryParseJson(line);
    if (obj !== null) rows.push(obj);
  }
  return rows;
}

function scanGlobSorted(root: string, pattern: string): string[] {
  try {
    return [...new Bun.Glob(pattern).scanSync(root)].sort();
  } catch (err) {
    void err;
    return [];
  }
}

function pushShell(
  out: CorpusEntry[],
  source: CorpusSourceId,
  cmd: string,
  toolName: string,
  file: string,
  model?: string,
): number {
  if (cmd.trim().length === 0) return 0;
  out.push({
    source,
    kind: "shell",
    text: cmd,
    toolName,
    file,
    ...(model !== undefined && model.length > 0 ? { model } : {}),
  });
  return 1;
}

function pushCodemode(
  out: CorpusEntry[],
  source: CorpusSourceId,
  code: string,
  toolName: string,
  file: string,
  model?: string,
): number {
  if (code.trim().length === 0) return 0;
  out.push({
    source,
    kind: "codemode",
    text: code,
    toolName,
    file,
    ...(model !== undefined && model.length > 0 ? { model } : {}),
  });
  return 1;
}

function collectAgy(root: string, out: CorpusEntry[]): CollectorStats {
  let dirs: string[] = [];
  try {
    dirs = readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
  } catch (err) {
    void err;
    return { files: 0, shell: 0, cm: 0 };
  }
  let files = 0;
  let shell = 0;
  for (const dir of dirs) {
    const logDir = path.join(root, dir, ".system_generated", "logs");
    const fullPath = path.join(logDir, "transcript_full.jsonl");
    const compactPath = path.join(logDir, "transcript.jsonl");
    const target = existsSync(fullPath) ? fullPath : existsSync(compactPath) ? compactPath : null;
    if (target === null) continue;
    files++;
    for (const rawRow of readJsonLines(target)) {
      const row = asRecord(rawRow);
      if (row === null || row.type !== "PLANNER_RESPONSE") continue;
      const model = asString(row.model);
      const calls = Array.isArray(row.tool_calls) ? row.tool_calls : [];
      for (const rawCall of calls) {
        const call = asRecord(rawCall);
        if (call === null) continue;
        const name = asString(call.name);
        if (!SHELL_TOOL_NAMES.has(name)) continue;
        const args = asRecord(call.args);
        const cmd = unquoteAgyString(args?.CommandLine ?? args?.command);
        shell += pushShell(out, "agy", cmd, name, dir, model);
      }
    }
  }
  return { files, shell, cm: 0 };
}

function collectPi(root: string, out: CorpusEntry[]): CollectorStats {
  const rels = scanGlobSorted(root, "**/*.jsonl");
  let shell = 0;
  let cm = 0;
  for (const rel of rels) {
    for (const rawRow of readJsonLines(path.join(root, rel))) {
      const row = asRecord(rawRow);
      const msg = asRecord(row?.message);
      if (msg === null || msg.role !== "assistant") continue;
      const model = asString(msg.model);
      const content = Array.isArray(msg.content) ? msg.content : [];
      for (const rawPart of content) {
        const part = asRecord(rawPart);
        if (part === null || part.type !== "toolCall") continue;
        const name = asString(part.name);
        const args = asRecord(part.arguments);
        if (SHELL_TOOL_NAMES.has(name)) {
          const cmd = asString(args?.command ?? args?.cmd);
          shell += pushShell(out, "pi", cmd, name, rel, model);
        } else if (name === "codemode") {
          const code = asString(args?.code ?? args?.script);
          cm += pushCodemode(out, "pi", code, name, rel, model);
        }
      }
    }
  }
  return { files: rels.length, shell, cm };
}

function collectQwen(root: string, out: CorpusEntry[]): CollectorStats {
  const rels = scanGlobSorted(root, "**/chats/*.jsonl");
  let shell = 0;
  for (const rel of rels) {
    for (const rawRow of readJsonLines(path.join(root, rel))) {
      const row = asRecord(rawRow);
      if (row === null) continue;
      const model = asString(row.model);
      const msg = asRecord(row.message);
      const parts = Array.isArray(msg?.parts) ? msg.parts : [];
      for (const rawPart of parts) {
        const part = asRecord(rawPart);
        const fc = asRecord(part?.functionCall);
        if (fc === null) continue;
        const name = asString(fc.name);
        if (!SHELL_TOOL_NAMES.has(name)) continue;
        const args = asRecord(fc.args);
        const cmd = asString(args?.command ?? args?.cmd);
        shell += pushShell(out, "qwen", cmd, name, rel, model);
      }
    }
  }
  return { files: rels.length, shell, cm: 0 };
}

function collectCodex(root: string, out: CorpusEntry[]): CollectorStats {
  const rels = scanGlobSorted(root, "**/*.jsonl");
  let shell = 0;
  for (const rel of rels) {
    for (const rawRow of readJsonLines(path.join(root, rel))) {
      const row = asRecord(rawRow);
      if (row === null || row.type !== "response_item") continue;
      const payload = asRecord(row.payload);
      if (payload === null || payload.type !== "function_call") continue;
      const name = asString(payload.name);
      if (!SHELL_TOOL_NAMES.has(name)) continue;
      const parsedArgs =
        typeof payload.arguments === "string"
          ? asRecord(tryParseJson(payload.arguments))
          : asRecord(payload.arguments);
      if (parsedArgs === null) continue;
      const rawCmd = parsedArgs.cmd ?? parsedArgs.command;
      const cmd = Array.isArray(rawCmd)
        ? rawCmd.filter((x): x is string => typeof x === "string").join(" ")
        : asString(rawCmd);
      shell += pushShell(out, "codex", cmd, name, rel);
    }
  }
  return { files: rels.length, shell, cm: 0 };
}

function collectClaude(root: string, out: CorpusEntry[]): CollectorStats {
  const rels = scanGlobSorted(root, "**/*.jsonl");
  let shell = 0;
  for (const rel of rels) {
    for (const rawRow of readJsonLines(path.join(root, rel))) {
      const row = asRecord(rawRow);
      if (row === null || row.type !== "assistant") continue;
      const msg = asRecord(row.message);
      if (msg === null) continue;
      const model = asString(msg.model);
      const content = Array.isArray(msg.content) ? msg.content : [];
      for (const rawPart of content) {
        const part = asRecord(rawPart);
        if (part === null || part.type !== "tool_use") continue;
        const name = asString(part.name);
        if (!SHELL_TOOL_NAMES.has(name)) continue;
        const input = asRecord(part.input);
        const cmd = asString(input?.command ?? input?.cmd);
        shell += pushShell(out, "claude", cmd, name, rel, model);
      }
    }
  }
  return { files: rels.length, shell, cm: 0 };
}

function collectOpencode(dbPath: string, out: CorpusEntry[]): CollectorStats {
  let db: Database | null = null;
  let shell = 0;
  let cm = 0;
  try {
    db = new Database(dbPath, { readonly: true });
    const hasTable = db
      .query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'session_part' LIMIT 1")
      .get();
    if (hasTable === null) {
      return { files: 1, shell: 0, cm: 0 };
    }
    const rows = db.query("SELECT data FROM session_part WHERE type = 'tool'").all();
    for (const rawRow of rows) {
      const rec = asRecord(rawRow);
      const dataStr = asString(rec?.data);
      if (dataStr.length === 0) continue;
      const data = asRecord(tryParseJson(dataStr));
      if (data === null) continue;
      const name = asString(data.name ?? data.tool);
      const state = asRecord(data.state);
      const input = asRecord(state?.input);
      if (SHELL_TOOL_NAMES.has(name)) {
        const cmd = asString(input?.command ?? input?.cmd);
        shell += pushShell(out, "opencode", cmd, name, "opencode.db");
      } else if (name === "execute") {
        const code = asString(input?.code ?? input?.script);
        cm += pushCodemode(out, "opencode", code, name, "opencode.db");
      }
    }
  } catch (err) {
    void err;
    return { files: 0, shell: 0, cm: 0 };
  } finally {
    db?.close();
  }
  return { files: 1, shell, cm };
}

function collectRsiReplay(root: string, out: CorpusEntry[]): CollectorStats {
  let files: string[] = [];
  try {
    files = readdirSync(root)
      .filter((f) => f.endsWith(".json") && f !== "index.json")
      .sort();
  } catch (err) {
    void err;
    return { files: 0, shell: 0, cm: 0 };
  }
  let shell = 0;
  for (const f of files) {
    let txt = "";
    try {
      txt = readFileSync(path.join(root, f), "utf8");
    } catch (err) {
      void err;
      continue;
    }
    const parsed = asRecord(tryParseJson(txt));
    const sessions = asRecord(parsed?.sessions);
    const turns = Array.isArray(sessions?.turns) ? sessions.turns : [];
    for (const rawTurn of turns) {
      const turn = asRecord(rawTurn);
      const parts = Array.isArray(turn?.parts) ? turn.parts : [];
      for (const rawPart of parts) {
        const part = asRecord(rawPart);
        const fc = asRecord(part?.functionCall);
        if (fc === null) continue;
        const name = asString(fc.name);
        if (!SHELL_TOOL_NAMES.has(name)) continue;
        const args = asRecord(fc.args);
        const cmd = asString(args?.command ?? args?.CommandLine);
        shell += pushShell(out, "rsi-replay", cmd, name, f);
      }
    }
  }
  return { files: files.length, shell, cm: 0 };
}

function collectHarbor(root: string, out: CorpusEntry[]): CollectorStats {
  const rels = scanGlobSorted(root, "**/hooks/*.json");
  let shell = 0;
  for (const rel of rels) {
    let txt = "";
    try {
      txt = readFileSync(path.join(root, rel), "utf8");
    } catch (err) {
      void err;
      continue;
    }
    const obj = asRecord(tryParseJson(txt));
    if (obj === null || obj.hook_event_name !== "PreToolUse") continue;
    const name = asString(obj.tool_name);
    if (!SHELL_TOOL_NAMES.has(name)) continue;
    const input = asRecord(obj.tool_input);
    const cmd = asString(input?.command);
    shell += pushShell(out, "harbor", cmd, name, rel);
  }
  return { files: rels.length, shell, cm: 0 };
}

export function runSourceCollector(
  id: CorpusSourceId,
  targetPath: string,
  out: CorpusEntry[],
): CollectorStats {
  if (id === "agy") return collectAgy(targetPath, out);
  if (id === "pi") return collectPi(targetPath, out);
  if (id === "qwen") return collectQwen(targetPath, out);
  if (id === "codex") return collectCodex(targetPath, out);
  if (id === "claude") return collectClaude(targetPath, out);
  if (id === "opencode") return collectOpencode(targetPath, out);
  if (id === "rsi-replay") return collectRsiReplay(targetPath, out);
  return collectHarbor(targetPath, out);
}
