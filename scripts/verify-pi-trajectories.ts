import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import * as readline from "node:readline";
import { validateControlJsonl, verifyLivePiExtension } from "./verify-pi-live.ts";

interface ExtractedCall {
  readonly id: number;
  readonly toolName: "bash" | "codemode" | "write" | "edit";
  readonly input: Record<string, unknown>;
  readonly file: string;
}

interface ServeResponse {
  readonly id: number;
  readonly decision: "allow" | "deny";
  readonly reason?: string;
}

function collectPiToolCalls(sessionsDir: string): {
  readonly files: number;
  readonly calls: ExtractedCall[];
} {
  const rels = [...new Bun.Glob("**/*.jsonl").scanSync(sessionsDir)].sort();
  const calls: ExtractedCall[] = [];
  let nextId = 1;
  for (const rel of rels) {
    const content = readFileSync(path.join(sessionsDir, rel), "utf8");
    for (const line of content.split("\n")) {
      if (line.trim().length === 0) continue;
      let row: unknown;
      try {
        row = JSON.parse(line);
      } catch (err) {
        void err;
        continue;
      }
      if (typeof row !== "object" || row === null) continue;
      const msg = (row as Record<string, unknown>).message;
      if (typeof msg !== "object" || msg === null) continue;
      const msgObj = msg as Record<string, unknown>;
      if (msgObj.role !== "assistant" || !Array.isArray(msgObj.content)) continue;
      for (const part of msgObj.content) {
        if (typeof part !== "object" || part === null) continue;
        const p = part as Record<string, unknown>;
        if (p.type !== "toolCall" || typeof p.name !== "string") continue;
        const args =
          typeof p.arguments === "object" && p.arguments !== null && !Array.isArray(p.arguments)
            ? (p.arguments as Record<string, unknown>)
            : null;
        if (args === null) continue;
        if (p.name === "bash" || p.name === "codemode" || p.name === "write" || p.name === "edit") {
          calls.push({ id: nextId++, toolName: p.name, input: args, file: rel });
        }
      }
    }
  }
  return { files: rels.length, calls };
}

async function runServeBatch(
  cmBin: string,
  requests: readonly Record<string, unknown>[],
): Promise<{ readonly responses: Map<number, ServeResponse>; readonly latenciesMs: number[] }> {
  const proc = spawn(cmBin, ["hook", "pi", "--serve"], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  proc.stderr.resume();
  const responses = new Map<number, ServeResponse>();
  const latenciesMs: number[] = [];
  const rl = readline.createInterface({
    input: proc.stdout,
    crlfDelay: Infinity,
  });

  const pending = new Map<number, { readonly t0: number; readonly resolve: () => void }>();
  const readerDone = (async () => {
    for await (const line of rl) {
      if (line.trim().length === 0) continue;
      const parsed = JSON.parse(line) as ServeResponse;
      const waiter = pending.get(parsed.id);
      if (waiter !== undefined) {
        latenciesMs.push(performance.now() - waiter.t0);
        pending.delete(parsed.id);
        responses.set(parsed.id, parsed);
        waiter.resolve();
      }
    }
  })();

  const exitPromise = new Promise<number>((resolve, reject) => {
    proc.on("error", reject);
    proc.on("close", (code) => resolve(code ?? 1));
  });

  const BATCH_SIZE = 64;
  for (let i = 0; i < requests.length; i += BATCH_SIZE) {
    const slice = requests.slice(i, i + BATCH_SIZE);
    const waiters: Promise<void>[] = [];
    const lines: string[] = [];
    const t0 = performance.now();
    for (const req of slice) {
      const id = req.id as number;
      waiters.push(
        new Promise<void>((resolve) => {
          pending.set(id, { t0, resolve });
        }),
      );
      lines.push(JSON.stringify(req));
    }
    proc.stdin.write(`${lines.join("\n")}\n`);
    await Promise.all(waiters);
  }
  proc.stdin.end();
  await readerDone;
  const exitCode = await exitPromise;
  if (exitCode !== 0) {
    throw new Error(`cm hook pi --serve exited with ${exitCode}`);
  }
  return { responses, latenciesMs };
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return sorted[idx] ?? 0;
}

async function main(): Promise<number> {
  const rootDir = path.resolve(import.meta.dir, "..");
  const cmBin = path.join(rootDir, "dist/cm");
  const ptyBin = path.join(rootDir, "dist/cm-pty");
  const sessionsDir = process.env.CM_CORPUS_PI_DIR ?? path.join(os.homedir(), ".pi/agent/sessions");

  if (!existsSync(cmBin) || !existsSync(ptyBin)) {
    process.stderr.write("verify-pi: dist/cm or dist/cm-pty missing; run bun run build first\n");
    return 1;
  }
  if (!existsSync(sessionsDir)) {
    process.stderr.write(`verify-pi: sessions directory not found: ${sessionsDir}\n`);
    return 1;
  }

  const collected = collectPiToolCalls(sessionsDir);
  const requests = collected.calls.map((c) => ({
    id: c.id,
    cwd: rootDir,
    toolName: c.toolName,
    input: c.input,
  }));

  const tStart = performance.now();
  const { responses, latenciesMs } = await runServeBatch(cmBin, requests);
  const elapsedMs = performance.now() - tStart;

  const byTool: Record<string, { total: number; blocked: number }> = {
    bash: { total: 0, blocked: 0 },
    codemode: { total: 0, blocked: 0 },
    write: { total: 0, blocked: 0 },
    edit: { total: 0, blocked: 0 },
  };
  const codeCounts = new Map<string, number>();
  let jsonlInvalid = 0;

  for (const call of collected.calls) {
    const stat = byTool[call.toolName];
    if (stat !== undefined) stat.total++;
    const resp = responses.get(call.id);
    if (resp === undefined) {
      throw new Error(`missing response for id ${call.id}`);
    }
    if (resp.decision === "deny") {
      if (stat !== undefined) stat.blocked++;
      const check = validateControlJsonl(resp.reason ?? "", "blocked");
      if (!check.ok) {
        jsonlInvalid++;
        process.stderr.write(`invalid JSONL reason for id ${call.id}: ${check.error}\n`);
      }
      for (const code of check.codes) {
        codeCounts.set(code, (codeCounts.get(code) ?? 0) + 1);
      }
    }
  }

  const sortedLat = [...latenciesMs].sort((a, b) => a - b);
  const e104Count = codeCounts.get("E104") ?? 0;
  const e301Count = codeCounts.get("E301") ?? 0;
  const e302Count = codeCounts.get("E302") ?? 0;

  const writeEdits = collected.calls
    .filter(
      (c) => (c.toolName === "write" || c.toolName === "edit") && typeof c.input.path === "string",
    )
    .slice(0, 200);
  const tmpDir = path.join(os.tmpdir(), `cm-verify-pi-${process.pid}`);
  mkdirSync(tmpDir, { recursive: true });
  let roGlobDenied = 0;
  let roExecDenied = 0;
  try {
    const roScript = path.join(tmpDir, "ro-py.sh");
    writeFileSync(
      roScript,
      '#!/bin/sh\ncase "$1" in *.py) echo "py locked"; exit 1;; *) exit 0;; esac\n',
    );
    chmodSync(roScript, 0o755);

    const roReqs = [
      ...writeEdits.map((c, idx) => ({
        id: 100_000 + idx,
        cwd: rootDir,
        toolName: c.toolName,
        input: c.input,
        policy: { readonlyGlobs: ["**/*.ts", "**/*.py", "**/*.md"] },
      })),
      ...writeEdits.map((c, idx) => ({
        id: 200_000 + idx,
        cwd: rootDir,
        toolName: c.toolName,
        input: c.input,
        policy: { readonlyExec: roScript },
      })),
    ];
    const pass2 = await runServeBatch(cmBin, roReqs);
    for (let idx = 0; idx < writeEdits.length; idx++) {
      const r1 = pass2.responses.get(100_000 + idx);
      if (r1?.decision === "deny") {
        roGlobDenied++;
        if (!validateControlJsonl(r1.reason ?? "", "blocked").ok) jsonlInvalid++;
      }
      const r2 = pass2.responses.get(200_000 + idx);
      if (r2?.decision === "deny") {
        roExecDenied++;
        if (!validateControlJsonl(r2.reason ?? "", "blocked").ok) jsonlInvalid++;
      }
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  await verifyLivePiExtension(rootDir, cmBin, ptyBin);

  const hitsSummary = [...codeCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${k}=${v}`)
    .join(",");

  process.stdout.write(
    `${[
      `@PI_TRAJECTORIES files=${collected.files} calls=${collected.calls.length} elapsed_ms=${elapsedMs.toFixed(1)}`,
      `  p50_ms=${percentile(sortedLat, 0.5).toFixed(2)} p95_ms=${percentile(sortedLat, 0.95).toFixed(2)} p99_ms=${percentile(sortedLat, 0.99).toFixed(2)}`,
      `  bash=${byTool.bash?.blocked}/${byTool.bash?.total} codemode=${byTool.codemode?.blocked}/${byTool.codemode?.total} write=${byTool.write?.blocked}/${byTool.write?.total} edit=${byTool.edit?.blocked}/${byTool.edit?.total}`,
      `  hits=${hitsSummary || "-"}`,
      `  invariants: E104=${e104Count} default_rw_E301=${e301Count} default_rw_E302=${e302Count} jsonl_invalid=${jsonlInvalid}`,
      `  ro_pass2_sample=${writeEdits.length} ro_glob_denied=${roGlobDenied} ro_exec_denied=${roExecDenied}`,
    ].join("\n")}\n`,
  );

  if (e104Count !== 0 || e301Count !== 0 || e302Count !== 0 || jsonlInvalid !== 0) {
    return 2;
  }
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`verify-pi: error: ${msg}\n`);
    process.exit(1);
  });
