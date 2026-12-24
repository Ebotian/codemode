import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

export interface SpecFn {
  readonly name: string;
  readonly deps: readonly string[];
}

export interface SpecMod {
  readonly id: string;
  readonly layer: string;
  readonly path: string;
  readonly deps: readonly string[];
  readonly fns: readonly SpecFn[];
}

export interface DriftCheckReport {
  readonly ok: boolean;
  readonly partial: boolean;
  readonly checkedModules: number;
  readonly declaredModules: number;
  readonly maxLoc: number;
  readonly moduleCycles: readonly string[];
  readonly fnCycles: readonly string[];
  readonly oracleLeakEdges: readonly string[];
  readonly crossHostEdges: readonly string[];
  readonly crossIpcEdges: readonly string[];
  readonly errors: readonly string[];
}

function parseArrayItems(raw: string): string[] {
  const items: string[] = [];
  const re = /"([^"]+)"/g;
  let m = re.exec(raw);
  while (m !== null) {
    if (m[1] !== undefined) items.push(m[1]);
    m = re.exec(raw);
  }
  return items;
}

export function parseInteractionTopology(topoTypPath: string): {
  readonly layers: ReadonlyMap<string, number>;
  readonly modules: readonly SpecMod[];
} {
  const src = readFileSync(topoTypPath, "utf8");
  const layers = new Map<string, number>();
  for (const blk of src.split("#layer(").slice(1)) {
    const id = /id:\s*"([^"]+)"/.exec(blk)?.[1];
    const rankStr = /rank:\s*(\d+)/.exec(blk)?.[1];
    if (id !== undefined && rankStr !== undefined) layers.set(id, Number(rankStr));
  }
  const modules: SpecMod[] = [];
  for (const blk of src.split("#module(").slice(1)) {
    const id = /id:\s*"([^"]+)"/.exec(blk)?.[1] ?? "";
    const layer = /layer:\s*"([^"]+)"/.exec(blk)?.[1] ?? "";
    const modPath = /path:\s*"([^"]+)"/.exec(blk)?.[1] ?? "";
    const depsMatch = /deps:\s*\(([^)]*)\)/.exec(blk);
    const deps = depsMatch !== null ? parseArrayItems(depsMatch[1] ?? "") : [];
    const fnsMatch = /fns:\s*\(([\s\S]*?)\),\s*responsibility:/.exec(blk);
    const fns: SpecFn[] = [];
    if (fnsMatch !== null) {
      const fnRe = /\(\s*name:\s*"([^"]+)"\s*,\s*deps:\s*\(([^)]*)\)\s*\)/g;
      let fm = fnRe.exec(fnsMatch[1] ?? "");
      while (fm !== null) {
        if (fm[1] !== undefined) fns.push({ name: fm[1], deps: parseArrayItems(fm[2] ?? "") });
        fm = fnRe.exec(fnsMatch[1] ?? "");
      }
    }
    if (id.length > 0 && modPath.length > 0) modules.push({ id, layer, path: modPath, deps, fns });
  }
  return { layers, modules };
}

function collectTsRecursive(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === "node_modules" || ent.name === "dist" || ent.name === ".git") continue;
      collectTsRecursive(full, out);
    } else if (ent.name.endsWith(".ts") && !ent.name.endsWith(".d.ts")) {
      out.push(full);
    }
  }
  return out;
}

function resolveImportPath(fromFile: string, spec: string): string {
  const abs = path.resolve(path.dirname(fromFile), spec);
  if (abs.endsWith(".ts")) return abs;
  if (existsSync(`${abs}.ts`)) return `${abs}.ts`;
  return abs;
}

function extractTsImports(filePath: string, source: string): string[] {
  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.ESNext, false, ts.ScriptKind.TS);
  const out: string[] = [];
  const add = (s: string): void => {
    if (s.startsWith(".")) out.push(resolveImportPath(filePath, s));
  };
  const visit = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier))
      add(n.moduleSpecifier.text);
    else if (
      ts.isExportDeclaration(n) &&
      n.moduleSpecifier &&
      ts.isStringLiteral(n.moduleSpecifier)
    )
      add(n.moduleSpecifier.text);
    else if (
      ts.isImportTypeNode(n) &&
      ts.isLiteralTypeNode(n.argument) &&
      ts.isStringLiteral(n.argument.literal)
    ) {
      add(n.argument.literal.text);
    } else if (ts.isCallExpression(n) && n.arguments.length >= 1) {
      const a0 = n.arguments[0];
      if (
        a0 !== undefined &&
        ts.isStringLiteral(a0) &&
        (n.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(n.expression) && n.expression.text === "require"))
      ) {
        add(a0.text);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

function extractFnEdges(
  filePath: string,
  source: string,
  pathToMod: ReadonlyMap<string, SpecMod>,
): Map<string, Set<string>> {
  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.ESNext, false, ts.ScriptKind.TS);
  const mod = pathToMod.get(filePath);
  const edges = new Map<string, Set<string>>();
  if (mod === undefined) return edges;
  const localNames = new Set(mod.fns.map((f) => f.name));
  const importedNames = new Map<string, string>();
  const collectDecls = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const targetMod = pathToMod.get(resolveImportPath(filePath, n.moduleSpecifier.text));
      if (
        targetMod !== undefined &&
        n.importClause?.namedBindings &&
        ts.isNamedImports(n.importClause.namedBindings)
      ) {
        for (const el of n.importClause.namedBindings.elements) {
          importedNames.set(
            el.name.text,
            `${targetMod.id}::${el.propertyName?.text ?? el.name.text}`,
          );
        }
      }
    }
    ts.forEachChild(n, collectDecls);
  };
  collectDecls(sf);

  let curFn = "<module>";
  const visitCalls = (n: ts.Node): void => {
    const prevFn = curFn;
    if (ts.isFunctionDeclaration(n) && n.name !== undefined && localNames.has(n.name.text))
      curFn = n.name.text;
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && curFn !== "<module>") {
      const target =
        importedNames.get(n.expression.text) ??
        (localNames.has(n.expression.text) ? n.expression.text : undefined);
      if (target !== undefined) {
        let s = edges.get(curFn);
        if (s === undefined) {
          s = new Set<string>();
          edges.set(curFn, s);
        }
        s.add(target);
      }
    }
    ts.forEachChild(n, visitCalls);
    curFn = prevFn;
  };
  visitCalls(sf);
  return edges;
}

function findSccs(nodes: readonly string[], adj: ReadonlyMap<string, readonly string[]>): string[] {
  const visited = new Set<string>();
  const order: string[] = [];
  const rev = new Map<string, string[]>();
  for (const n of nodes) rev.set(n, []);
  for (const [u, vs] of adj) {
    for (const v of vs) rev.get(v)?.push(u);
  }
  const dfs1 = (u: string): void => {
    if (visited.has(u)) return;
    visited.add(u);
    for (const v of adj.get(u) ?? []) dfs1(v);
    order.push(u);
  };
  for (const n of nodes) dfs1(n);
  visited.clear();
  const cycles: string[] = [];
  const dfs2 = (u: string, comp: string[]): void => {
    if (visited.has(u)) return;
    visited.add(u);
    comp.push(u);
    for (const v of rev.get(u) ?? []) dfs2(v, comp);
  };
  for (let i = order.length - 1; i >= 0; i--) {
    const n = order[i];
    if (n === undefined || visited.has(n)) continue;
    const comp: string[] = [];
    dfs2(n, comp);
    if (comp.length > 1 || (adj.get(n)?.includes(n) ?? false)) cycles.push(...comp);
  }
  return cycles;
}

export function runInteractionDriftCheck(
  rootDir: string,
  options: { readonly partial?: boolean; readonly topoRelPath?: string } = {},
): DriftCheckReport {
  const partial = options.partial === true;
  const topoPath = path.join(
    rootDir,
    options.topoRelPath ?? "todo/20261224T101505Z-todo/spec/30-topology.typ",
  );
  const errors: string[] = [];
  const oracleLeakEdges: string[] = [];
  const crossHostEdges: string[] = [];
  const crossIpcEdges: string[] = [];
  const { layers, modules } = parseInteractionTopology(topoPath);
  const pathToMod = new Map<string, SpecMod>();
  for (const m of modules) pathToMod.set(path.resolve(rootDir, m.path), m);

  const scanFiles = [
    ...collectTsRecursive(path.join(rootDir, "src")),
    ...collectTsRecursive(path.join(rootDir, "integrations/pi/codemode")),
    ...collectTsRecursive(path.join(rootDir, "scripts/verify/interaction")),
  ];
  const fileAdj = new Map<string, string[]>();
  const fileSources = new Map<string, string>();
  let maxLoc = 0;

  for (const f of scanFiles) {
    const src = readFileSync(f, "utf8");
    fileSources.set(f, src);
    const loc = src.length === 0 ? 0 : src.split(/\r?\n/).length;
    if (loc > maxLoc) maxLoc = loc;
    if (loc > 500) errors.push(`W405 exceeded (${loc} > 500): ${path.relative(rootDir, f)}`);
    const imps = extractTsImports(f, src);
    fileAdj.set(f, imps);
    const relFrom = path.relative(rootDir, f);
    for (const imp of imps) {
      const relTo = path.relative(rootDir, imp);
      if (
        relFrom === "scripts/verify/interaction/oracle.ts" &&
        relTo.startsWith("src/interaction/")
      ) {
        oracleLeakEdges.push(`${relFrom} -> ${relTo}`);
        errors.push(`oracle leak: ${relFrom} -> ${relTo}`);
      }
      if (
        relFrom.startsWith("src/interaction/host/") &&
        relTo.startsWith("src/interaction/host/") &&
        relFrom !== relTo
      ) {
        crossHostEdges.push(`${relFrom} -> ${relTo}`);
        errors.push(`inter-adapter leak: ${relFrom} -> ${relTo}`);
      }
      if (
        (relFrom.startsWith("integrations/pi/") && relTo.startsWith("src/")) ||
        (relFrom.startsWith("src/") && relTo.startsWith("integrations/pi/"))
      ) {
        crossIpcEdges.push(`${relFrom} -> ${relTo}`);
        errors.push(`cross-IPC import: ${relFrom} -> ${relTo}`);
      }
    }
  }

  let checkedModules = 0;
  const modAdj = new Map<string, string[]>();
  const fnNodes: string[] = [];
  const fnAdj = new Map<string, string[]>();

  for (const m of modules) {
    const abs = path.resolve(rootDir, m.path);
    const src = fileSources.get(abs);
    if (src === undefined) {
      if (!partial) errors.push(`missing module file: ${m.path}`);
      continue;
    }
    checkedModules++;
    const reached = new Set<string>();
    for (const depAbs of fileAdj.get(abs) ?? []) {
      const hit = pathToMod.get(depAbs);
      if (hit !== undefined && hit.id !== m.id) reached.add(hit.id);
    }
    modAdj.set(m.id, [...reached]);
    for (const r of reached) {
      if (!m.deps.includes(r)) errors.push(`undeclared import edge: ${m.id} -> ${r}`);
      const rRank = layers.get(m.layer) ?? -1;
      const dMod = modules.find((x) => x.id === r);
      const dRank = dMod !== undefined ? (layers.get(dMod.layer) ?? -1) : -1;
      if (rRank >= 0 && dRank > rRank) errors.push(`upward layer edge: ${m.id} -> ${r}`);
    }
    for (const d of m.deps) {
      if (!reached.has(d)) errors.push(`missing declared import edge: ${m.id} -> ${d}`);
    }

    const actualFnEdges = extractFnEdges(abs, src, pathToMod);
    for (const fn of m.fns) {
      const qualified = `${m.id}::${fn.name}`;
      fnNodes.push(qualified);
      const actSet = actualFnEdges.get(fn.name) ?? new Set<string>();
      const expQualified: string[] = [];
      for (const d of fn.deps) {
        const dq = d.includes("::") ? d : `${m.id}::${d}`;
        expQualified.push(dq);
        if (!actSet.has(d)) errors.push(`missing declared fn call ${qualified} -> ${d}`);
      }
      for (const a of actSet) {
        if (!fn.deps.includes(a)) errors.push(`undeclared fn call ${qualified} -> ${a}`);
      }
      fnAdj.set(qualified, expQualified);
    }
  }

  const moduleCycles = findSccs(scanFiles, fileAdj);
  if (moduleCycles.length > 0)
    errors.push(
      `import SCC cycle: ${moduleCycles.map((x) => path.relative(rootDir, x)).join(", ")}`,
    );
  const fnCycles = findSccs(fnNodes, fnAdj);
  if (fnCycles.length > 0) errors.push(`fn SCC cycle: ${fnCycles.join(", ")}`);

  return {
    ok: errors.length === 0,
    partial,
    checkedModules,
    declaredModules: modules.length,
    maxLoc,
    moduleCycles: moduleCycles.map((x) => path.relative(rootDir, x)),
    fnCycles,
    oracleLeakEdges,
    crossHostEdges,
    crossIpcEdges,
    errors,
  };
}

if (import.meta.main) {
  const partial = process.argv.includes("--partial");
  const report = runInteractionDriftCheck(path.resolve(import.meta.dir, "../../.."), { partial });
  process.stdout.write(`${JSON.stringify(report)}\n`);
  process.exit(report.ok ? 0 : 1);
}
