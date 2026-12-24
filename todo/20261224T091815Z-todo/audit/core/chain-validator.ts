import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { stableJson } from "../base/types.ts";

const AUDIT_ROOT = path.resolve(import.meta.dir, "../..");
const REPO_ROOT = path.resolve(AUDIT_ROOT, "../..");

export interface CommitEntry {
  readonly id: string;
  readonly deps: readonly string[];
  readonly conventional_title: string;
  readonly stage: string;
  readonly addresses_findings: readonly string[];
  readonly addresses_reqs: readonly string[];
  readonly addresses_algos: readonly string[];
  readonly modules: readonly string[];
  readonly files_rw: readonly string[];
  readonly pre_split_guards: readonly {
    readonly file: string;
    readonly current_lines: number;
    readonly action: string;
  }[];
  readonly fv_gate: string;
  readonly live_gate: string;
  readonly regression_gate: string;
  readonly rollback_trigger: string;
  readonly rollback_action: string;
}

export interface CommitChainSpec {
  readonly schema_version: number;
  readonly baseline_proposal: string;
  readonly commits: readonly CommitEntry[];
}

export interface ChainDagResult {
  readonly acyclic: boolean;
  readonly topoOrder: readonly string[];
  readonly cycleNodes: readonly string[];
  readonly digest: string;
}

export interface ChainValidationResult {
  readonly ok: boolean;
  readonly commitCount: number;
  readonly dag: ChainDagResult;
  readonly roViolations: readonly string[];
  readonly uncoveredReqs: readonly string[];
  readonly uncoveredAlgos: readonly string[];
  readonly uncoveredModules: readonly string[];
  readonly uncoveredFindings: readonly string[];
  readonly missingPreSplits: readonly string[];
  readonly missingGates: readonly string[];
}

/** Verify commit dependency DAG via Kahn topological sort. */
export function checkCommitDag(spec: CommitChainSpec): ChainDagResult {
  const ids = spec.commits.map((c) => c.id);
  const idSet = new Set(ids);
  if (idSet.size !== ids.length) {
    throw new Error("Duplicate commit IDs in commit-chain.json");
  }
  const indeg = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const id of ids) {
    indeg.set(id, 0);
    adj.set(id, []);
  }
  for (const c of spec.commits) {
    for (const dep of c.deps) {
      if (!idSet.has(dep)) {
        throw new Error(`Commit ${c.id} references unknown dep ${dep}`);
      }
      adj.get(dep)?.push(c.id);
      indeg.set(c.id, (indeg.get(c.id) ?? 0) + 1);
    }
  }
  const queue = ids.filter((id) => (indeg.get(id) ?? 0) === 0);
  const topoOrder: string[] = [];
  for (let i = 0; i < queue.length; i++) {
    const u = queue[i] ?? "";
    topoOrder.push(u);
    for (const v of adj.get(u) ?? []) {
      const next = (indeg.get(v) ?? 0) - 1;
      indeg.set(v, next);
      if (next === 0) queue.push(v);
    }
  }
  const cycleNodes = ids.filter((id) => !topoOrder.includes(id));
  return {
    acyclic: cycleNodes.length === 0 && topoOrder.length === ids.length,
    topoOrder,
    cycleNodes,
    digest: stableJson(spec),
  };
}

function matchesRoPattern(filePath: string, roList: readonly string[]): boolean {
  for (const ro of roList) {
    if (filePath === ro) return true;
    if (ro.endsWith("/**") && filePath.startsWith(ro.slice(0, -2))) return true;
    if (
      filePath.startsWith(".tddmc/") ||
      (filePath.startsWith("test/") && filePath.endsWith(".test.ts"))
    ) {
      return true;
    }
  }
  return false;
}

/** Check tddmathcheck @RO isolation, 100% R01-R17/A0-A7/17-module/AUD-01..10 coverage, and W405 pre-splits. */
export function checkBoundaryAndCoverage(
  spec: CommitChainSpec,
  dag: ChainDagResult,
): ChainValidationResult {
  const scopeProc = Bun.spawnSync(["tddmathcheck", "scope", "--json"], {
    cwd: REPO_ROOT,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  if (scopeProc.exitCode !== 0) {
    throw new Error(`tddmathcheck scope --json failed: ${scopeProc.stderr.toString("utf8")}`);
  }
  const scopeJson = JSON.parse(scopeProc.stdout.toString("utf8")) as {
    readonly readonly_paths: string[];
  };
  const roList = [...scopeJson.readonly_paths, ".tddmc/**"];

  const roViolations: string[] = [];
  const missingPreSplits: string[] = [];
  const missingGates: string[] = [];
  const seenReqs = new Set<string>();
  const seenAlgos = new Set<string>();
  const seenMods = new Set<string>();
  const seenFindings = new Set<string>();

  for (const c of spec.commits) {
    for (const r of c.addresses_reqs) seenReqs.add(r);
    for (const a of c.addresses_algos) seenAlgos.add(a);
    for (const m of c.modules) seenMods.add(m);
    for (const f of c.addresses_findings) seenFindings.add(f);

    if (
      !c.fv_gate.trim() ||
      !c.live_gate.trim() ||
      !c.regression_gate.trim() ||
      !c.rollback_trigger.trim() ||
      !c.rollback_action.trim()
    ) {
      missingGates.push(c.id);
    }

    for (const f of c.files_rw) {
      if (matchesRoPattern(f, roList)) {
        roViolations.push(`${c.id}:${f}`);
      }
      const abs = path.join(REPO_ROOT, f);
      if (existsSync(abs) && f.endsWith(".ts")) {
        const lines = readFileSync(abs, "utf8").split("\n").length - 1;
        if (lines >= 480) {
          const guarded = c.pre_split_guards.some((g) => g.file === f);
          if (!guarded) missingPreSplits.push(`${c.id}:${f}(${lines}L)`);
        }
      }
    }
  }

  const reqs17 = Array.from({ length: 17 }, (_, i) => `R${String(i + 1).padStart(2, "0")}`);
  const algos8 = Array.from({ length: 8 }, (_, i) => `A${i}`);
  const mods17 = [
    "scope",
    "ledger",
    "metric",
    "repair",
    "focus",
    "watch",
    "codec",
    "compose",
    "args",
    "intent",
    "observe",
    "switch",
    "direct",
    "async",
    "script",
    "oracle",
    "verify",
  ];
  const aud10 = Array.from({ length: 10 }, (_, i) => `AUD-${String(i + 1).padStart(2, "0")}`);

  const uncoveredReqs = reqs17.filter((x) => !seenReqs.has(x));
  const uncoveredAlgos = algos8.filter((x) => !seenAlgos.has(x));
  const uncoveredModules = mods17.filter((x) => !seenMods.has(x));
  const uncoveredFindings = aud10.filter((x) => !seenFindings.has(x));

  const ok =
    dag.acyclic &&
    roViolations.length === 0 &&
    uncoveredReqs.length === 0 &&
    uncoveredAlgos.length === 0 &&
    uncoveredModules.length === 0 &&
    uncoveredFindings.length === 0 &&
    missingPreSplits.length === 0 &&
    missingGates.length === 0;

  return {
    ok,
    commitCount: spec.commits.length,
    dag,
    roViolations,
    uncoveredReqs,
    uncoveredAlgos,
    uncoveredModules,
    uncoveredFindings,
    missingPreSplits,
    missingGates,
  };
}

/** Load and validate chain/commit-chain.json fail-closed. */
export function validateCommitChain(): ChainValidationResult {
  const chainPath = path.join(AUDIT_ROOT, "chain", "commit-chain.json");
  const spec = JSON.parse(readFileSync(chainPath, "utf8")) as CommitChainSpec;
  const dag = checkCommitDag(spec);
  const res = checkBoundaryAndCoverage(spec, dag);
  if (!res.ok) {
    throw new Error(`Commit chain validation failed: ${JSON.stringify(res)}`);
  }
  return res;
}
