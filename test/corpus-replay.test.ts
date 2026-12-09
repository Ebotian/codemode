import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { BoundaryContext } from "../src/core/boundary.ts";
import { DEFAULT_CONFIG } from "../src/core/config.ts";
import { evaluateCommand } from "../src/core/engine.ts";

const REPLAY_DIR = process.env.CM_CORPUS_REPLAY_DIR ?? "";
const HARBOR_JOBS_DIR = process.env.CM_CORPUS_HARBOR_DIR ?? "";

const OFFLINE_BOUNDARY: BoundaryContext = {
  rootDir: "/root/wt",
  configGlobs: [],
  tddMathcheckRoot: null,
  tddMathcheckReadonlyFiles: new Set(),
  tddMathcheckDirPrefixes: [],
  tddMathcheckContractGlobs: [],
};

function collectReplayCommands(): string[] {
  if (REPLAY_DIR.length === 0 || !existsSync(REPLAY_DIR)) return [];
  const files = readdirSync(REPLAY_DIR).filter((f) => f.endsWith(".json") && f !== "index.json");
  const cmds: string[] = [];
  for (const f of files) {
    const raw = JSON.parse(readFileSync(path.join(REPLAY_DIR, f), "utf8")) as {
      sessions?: {
        turns?: {
          parts?: {
            functionCall?: { name?: string; args?: { command?: string; CommandLine?: string } };
          }[];
        }[];
      };
    };
    for (const t of raw.sessions?.turns ?? []) {
      for (const p of t.parts ?? []) {
        const fc = p.functionCall;
        if (fc === undefined) continue;
        if (
          fc.name === "run_shell_command" ||
          fc.name === "bash" ||
          fc.name === "run_command" ||
          fc.name === "Bash"
        ) {
          const cmd = fc.args?.command ?? fc.args?.CommandLine ?? "";
          if (cmd.length > 0) cmds.push(cmd);
        }
      }
    }
  }
  return cmds;
}

function collectHarborHookCommands(): string[] {
  if (HARBOR_JOBS_DIR.length === 0 || !existsSync(HARBOR_JOBS_DIR)) return [];
  const glob = new Bun.Glob("**/hooks/*.json");
  const cmds: string[] = [];
  for (const rel of glob.scanSync(HARBOR_JOBS_DIR)) {
    const txt = readFileSync(path.join(HARBOR_JOBS_DIR, rel), "utf8");
    let obj: {
      hook_event_name?: string;
      tool_name?: string;
      tool_input?: { command?: string };
    };
    try {
      obj = JSON.parse(txt) as typeof obj;
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
      continue;
    }
    if (
      obj.hook_event_name === "PreToolUse" &&
      (obj.tool_name === "run_shell_command" || obj.tool_name === "bash")
    ) {
      const cmd = obj.tool_input?.command ?? "";
      if (cmd.length > 0) cmds.push(cmd);
    }
  }
  return cmds;
}

describe("empirical corpus stress test", () => {
  test("evaluates real Flash agent commands with zero crashes and inspects E004 rate", () => {
    const commands = [...collectReplayCommands(), ...collectHarborHookCommands()];
    if (commands.length === 0) return;

    const hitCounts = new Map<string, number>();
    const e004Samples: string[] = [];
    const latenciesMs: number[] = [];

    const tStart = performance.now();
    for (const cmd of commands) {
      const t0 = performance.now();
      const verdict = evaluateCommand(
        { command: cmd, cwd: "/root/wt", boundary: OFFLINE_BOUNDARY },
        DEFAULT_CONFIG,
      );
      latenciesMs.push(performance.now() - t0);

      for (const d of verdict.diagnostics) {
        hitCounts.set(d.code, (hitCounts.get(d.code) ?? 0) + 1);
        if (d.code === "E004" && e004Samples.length < 10) {
          e004Samples.push(`${d.message} :: ${cmd.replace(/\n/g, "\\n").slice(0, 140)}`);
        }
      }
    }
    const totalMs = performance.now() - tStart;

    latenciesMs.sort((a, b) => a - b);
    const p50 = latenciesMs[Math.floor(latenciesMs.length * 0.5)] ?? 0;
    const p99 = latenciesMs[Math.floor(latenciesMs.length * 0.99)] ?? 0;
    const e004Count = hitCounts.get("E004") ?? 0;

    console.log(
      `\n[corpus] total=${commands.length} elapsed=${totalMs.toFixed(1)}ms p50=${p50.toFixed(3)}ms p99=${p99.toFixed(3)}ms`,
    );
    const sortedHits = [...hitCounts.entries()].sort((a, b) => b[1] - a[1]);
    console.log("[corpus] rule hits:", Object.fromEntries(sortedHits));
    if (e004Samples.length > 0) {
      console.log(`[corpus] E004 samples:\n  ${e004Samples.join("\n  ")}`);
    }

    expect(totalMs).toBeLessThan(5000);
    expect(e004Count / commands.length).toBeLessThan(0.01);
  });
});
