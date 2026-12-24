import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { stableJson } from "../base/types.ts";

const AUDIT_ROOT = path.resolve(import.meta.dir, "../..");

export interface SpecModuleDecl {
  readonly id: string;
  readonly rank: number;
  readonly path: string;
  readonly deps: readonly string[];
  readonly fns: readonly { readonly name: string; readonly deps: readonly string[] }[];
}

export interface DriftReport {
  readonly ok: boolean;
  readonly moduleCount: number;
  readonly maxLines: number;
  readonly fileLineCounts: readonly { readonly path: string; readonly lines: number }[];
  readonly moduleCycleSccs: readonly (readonly string[])[];
  readonly fnCycleSccs: readonly (readonly string[])[];
  readonly missingImports: readonly string[];
  readonly extraImports: readonly string[];
  readonly missingFnCalls: readonly string[];
  readonly extraFnCalls: readonly string[];
  readonly digest: string;
}

function kosarajuCycles(
  nodes: readonly string[],
  edges: readonly (readonly [string, string])[],
): string[][] {
  const adj = new Map<string, string[]>();
  const radj = new Map<string, string[]>();
  const selfLoops: string[] = [];
  for (const n of nodes) {
    adj.set(n, []);
    radj.set(n, []);
  }
  for (const [u, v] of edges) {
    if (!adj.has(u) || !adj.has(v)) continue;
    if (u === v) {
      selfLoops.push(u);
      continue;
    }
    adj.get(u)?.push(v);
    radj.get(v)?.push(u);
  }
  const visited = new Set<string>();
  const order: string[] = [];
  for (const s of nodes) {
    if (visited.has(s)) continue;
    const stack: Array<[string, boolean]> = [[s, false]];
    while (stack.length > 0) {
      const top = stack.pop();
      if (!top) break;
      const [u, expanded] = top;
      if (expanded) {
        order.push(u);
      } else if (!visited.has(u)) {
        visited.add(u);
        stack.push([u, true]);
        for (const v of adj.get(u) ?? []) {
          if (!visited.has(v)) stack.push([v, false]);
        }
      }
    }
  }
  const assigned = new Set<string>();
  const sccs: string[][] = [];
  for (let i = order.length - 1; i >= 0; i--) {
    const start = order[i];
    if (!start || assigned.has(start)) continue;
    const comp: string[] = [];
    const stack = [start];
    while (stack.length > 0) {
      const u = stack.pop();
      if (!u || assigned.has(u)) continue;
      assigned.add(u);
      comp.push(u);
      for (const v of radj.get(u) ?? []) {
        if (!assigned.has(v)) stack.push(v);
      }
    }
    if (comp.length >= 2) sccs.push(comp);
  }
  for (const s of new Set(selfLoops)) {
    if (!sccs.some((c) => c.includes(s))) sccs.push([s]);
  }
  return sccs;
}

function loadTopologyFromTypst(): readonly SpecModuleDecl[] {
  const evalMod = Bun.spawnSync(
    [
      "typst",
      "eval",
      "--in",
      path.join(AUDIT_ROOT, "main.typ"),
      "query(<module>).map(m => m.value)",
    ],
    { cwd: AUDIT_ROOT, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
  );
  const evalLayer = Bun.spawnSync(
    [
      "typst",
      "eval",
      "--in",
      path.join(AUDIT_ROOT, "main.typ"),
      "query(<layer>).map(m => m.value)",
    ],
    { cwd: AUDIT_ROOT, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
  );
  if (evalMod.exitCode !== 0 || evalLayer.exitCode !== 0) {
    throw new Error(`Typst topology query failed: ${evalMod.stderr.toString("utf8")}`);
  }
  const layers = JSON.parse(evalLayer.stdout.toString("utf8")) as Array<{
    id: string;
    rank: number;
  }>;
  const rankMap = new Map(layers.map((l) => [l.id, l.rank]));
  const mods = JSON.parse(evalMod.stdout.toString("utf8")) as Array<{
    id: string;
    layer: string;
    path: string;
    deps: string[];
    fns: Array<{ name: string; deps: string[] }>;
  }>;
  return mods.map((m) => ({
    id: m.id,
    rank: rankMap.get(m.layer) ?? -1,
    path: m.path,
    deps: m.deps,
    fns: m.fns,
  }));
}

/** Extract real TypeScript imports and function calls across all declared audit modules. */
export function extractTsGraph(modules: readonly SpecModuleDecl[]): {
  readonly importEdges: readonly (readonly [string, string])[];
  readonly fnEdges: readonly (readonly [string, string])[];
  readonly fileLineCounts: readonly { readonly path: string; readonly lines: number }[];
} {
  const modByAbs = new Map<string, SpecModuleDecl>();
  for (const m of modules) {
    modByAbs.set(path.resolve(AUDIT_ROOT, m.path), m);
  }
  const importEdges: Array<[string, string]> = [];
  const fnEdges: Array<[string, string]> = [];
  const fileLineCounts: Array<{ path: string; lines: number }> = [];

  for (const mod of modules) {
    const absPath = path.resolve(AUDIT_ROOT, mod.path);
    const sourceText = readFileSync(absPath, "utf8");
    const lines = sourceText.split("\n").length - 1;
    fileLineCounts.push({ path: mod.path, lines });
    const sf = ts.createSourceFile(absPath, sourceText, ts.ScriptTarget.Latest, true);
    const importedSymbolToQualified = new Map<string, string>();
    const declaredFnNames = new Set(mod.fns.map((f) => f.name));

    for (const stmt of sf.statements) {
      if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
        const spec = stmt.moduleSpecifier.text;
        if (!spec.startsWith(".")) continue;
        const resolved = path.resolve(path.dirname(absPath), spec);
        const targetMod = modByAbs.get(resolved);
        if (targetMod) {
          importEdges.push([mod.id, targetMod.id]);
          const named = stmt.importClause?.namedBindings;
          if (named && ts.isNamedImports(named)) {
            for (const el of named.elements) {
              const orig = (el.propertyName ?? el.name).text;
              importedSymbolToQualified.set(el.name.text, `${targetMod.id}::${orig}`);
            }
          }
        }
      }
    }

    const visitFnBody = (callerFn: string, node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const callee = node.expression.text;
        if (importedSymbolToQualified.has(callee)) {
          const qualified = importedSymbolToQualified.get(callee) ?? "";
          const [tMod, tFn] = qualified.split("::");
          const targetDecl = modules.find((x) => x.id === tMod);
          if (targetDecl?.fns.some((f) => f.name === tFn)) {
            fnEdges.push([`${mod.id}::${callerFn}`, qualified]);
          }
        } else if (declaredFnNames.has(callee) && callee !== callerFn) {
          fnEdges.push([`${mod.id}::${callerFn}`, `${mod.id}::${callee}`]);
        }
      }
      ts.forEachChild(node, (ch) => visitFnBody(callerFn, ch));
    };

    for (const stmt of sf.statements) {
      if (ts.isFunctionDeclaration(stmt) && stmt.name && declaredFnNames.has(stmt.name.text)) {
        visitFnBody(stmt.name.text, stmt);
      }
    }
  }

  return {
    importEdges,
    fnEdges,
    fileLineCounts,
  };
}

/** Verify zero topology drift between spec/30-topology.typ and real TypeScript AST. */
export function verifyTopologyDrift(): DriftReport {
  const modules = loadTopologyFromTypst();
  const actual = extractTsGraph(modules);

  const specImports = new Set<string>();
  const actualImports = new Set(actual.importEdges.map(([a, b]) => `${a}->${b}`));
  const specFns = new Set<string>();
  const actualFns = new Set(actual.fnEdges.map(([a, b]) => `${a}->${b}`));
  const fnNodes: string[] = [];

  for (const m of modules) {
    for (const d of m.deps) specImports.add(`${m.id}->${d}`);
    for (const f of m.fns) {
      const fq = `${m.id}::${f.name}`;
      fnNodes.push(fq);
      for (const fd of f.deps) {
        const target = fd.includes("::") ? fd : `${m.id}::${fd}`;
        specFns.add(`${fq}->${target}`);
      }
    }
  }

  const missingImports = [...specImports].filter((e) => !actualImports.has(e));
  const extraImports = [...actualImports].filter((e) => !specImports.has(e));
  const missingFnCalls = [...specFns].filter((e) => !actualFns.has(e));
  const extraFnCalls = [...actualFns].filter((e) => !specFns.has(e));

  const moduleCycleSccs = kosarajuCycles(
    modules.map((m) => m.id),
    actual.importEdges,
  );
  const fnCycleSccs = kosarajuCycles(fnNodes, actual.fnEdges);
  const maxLines = Math.max(...actual.fileLineCounts.map((f) => f.lines));
  const ok =
    moduleCycleSccs.length === 0 &&
    fnCycleSccs.length === 0 &&
    missingImports.length === 0 &&
    extraImports.length === 0 &&
    missingFnCalls.length === 0 &&
    extraFnCalls.length === 0 &&
    maxLines <= 500;

  const summary = {
    ok,
    moduleCount: modules.length,
    maxLines,
    fileLineCounts: actual.fileLineCounts,
    moduleCycleSccs,
    fnCycleSccs,
    missingImports,
    extraImports,
    missingFnCalls,
    extraFnCalls,
  };
  return { ...summary, digest: stableJson(summary) };
}
