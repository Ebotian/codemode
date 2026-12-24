import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

export interface SpecFnDef {
  readonly name: string;
  readonly deps: readonly string[];
}

export interface SpecModuleDef {
  readonly id: string;
  readonly layer: string;
  readonly path: string;
  readonly deps: readonly string[];
  readonly fns: readonly SpecFnDef[];
}

export interface TopologyDriftReport {
  readonly ok: boolean;
  readonly modules: number;
  readonly filesScanned: number;
  readonly maxFileLoc: number;
  readonly maxCe: number;
  readonly minCohesion: number;
  readonly maxScatter: number;
  readonly witnessSrcImports: number;
  readonly crossIpcEdges: number;
  readonly cycles: readonly string[];
  readonly errors: readonly string[];
}

function parseTypstArray(raw: string): string[] {
  const out: string[] = [];
  const re = /"([^"]+)"/g;
  let m = re.exec(raw);
  while (m !== null) {
    if (m[1] !== undefined) out.push(m[1]);
    m = re.exec(raw);
  }
  return out;
}

export function parseSpecModules(topoTypPath: string): SpecModuleDef[] {
  const text = readFileSync(topoTypPath, "utf8");
  const blocks = text.split("#module(").slice(1);
  const out: SpecModuleDef[] = [];
  for (const blk of blocks) {
    const id = /id:\s*"([^"]+)"/.exec(blk)?.[1] ?? "";
    const layer = /layer:\s*"([^"]+)"/.exec(blk)?.[1] ?? "";
    const modPath = /path:\s*"([^"]+)"/.exec(blk)?.[1] ?? "";
    const depsRaw = /deps:\s*\(([^)]*)\)/.exec(blk)?.[1] ?? "";
    const fns: SpecFnDef[] = [];
    const fnRe = /\(\s*name:\s*"([^"]+)"\s*,\s*deps:\s*\(([^)]*)\)\s*\)/g;
    let fm = fnRe.exec(blk);
    while (fm !== null) {
      if (fm[1] !== undefined) {
        fns.push({ name: fm[1], deps: parseTypstArray(fm[2] ?? "") });
      }
      fm = fnRe.exec(blk);
    }
    if (id.length > 0 && modPath.length > 0) {
      out.push({ id, layer, path: modPath, deps: parseTypstArray(depsRaw), fns });
    }
  }
  return out;
}

function collectTsFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (entry === "node_modules" || entry === "dist" || entry === ".git") continue;
      collectTsFiles(full, out);
    } else if (entry.endsWith(".ts") && !entry.endsWith(".d.ts")) {
      out.push(full);
    }
  }
  return out;
}

function parseSpecScatter(reqTypPath: string): number {
  if (!existsSync(reqTypPath)) return 0;
  const text = readFileSync(reqTypPath, "utf8");
  const blocks = text.split("#req(").slice(1);
  let maxScatter = 0;
  for (const blk of blocks) {
    const ownersRaw = /owners:\s*\(([^)]*)\)/.exec(blk)?.[1] ?? "";
    const mods = new Set<string>();
    for (const entry of parseTypstArray(ownersRaw)) {
      const modId = entry.split("::")[0] ?? entry;
      if (modId.length > 0) mods.add(modId);
    }
    if (mods.size > maxScatter) maxScatter = mods.size;
  }
  return maxScatter;
}

function measureAstModuleCohesion(
  m: SpecModuleDef,
  rootDir: string,
  pathToMod: Map<string, SpecModuleDef>,
  adj: Map<string, string[]>,
): number | null {
  const startAbs = path.resolve(rootDir, m.path);
  if (!existsSync(startAbs)) return null;
  // Collect cluster: entry file plus non-V_spec local helper files reachable from it
  const cluster = new Set<string>([startAbs]);
  const stack = [...(adj.get(startAbs) ?? [])];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (cur === undefined || cluster.has(cur) || !existsSync(cur)) continue;
    const hit = pathToMod.get(cur);
    if (hit !== undefined && hit.id !== m.id) continue;
    cluster.add(cur);
    for (const nxt of adj.get(cur) ?? []) {
      if (!cluster.has(nxt)) stack.push(nxt);
    }
  }
  const localFns = new Set<string>();
  const importedExtFns = new Set<string>();
  const parsedFiles: ts.SourceFile[] = [];
  for (const f of cluster) {
    const src = readFileSync(f, "utf8");
    const sf = ts.createSourceFile(f, src, ts.ScriptTarget.ESNext, false, ts.ScriptKind.TS);
    parsedFiles.push(sf);
    const collectDecl = (n: ts.Node): void => {
      if (ts.isFunctionDeclaration(n) && n.name !== undefined) localFns.add(n.name.text);
      else if (
        ts.isVariableDeclaration(n) &&
        ts.isIdentifier(n.name) &&
        n.initializer !== undefined &&
        (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))
      ) {
        localFns.add(n.name.text);
      } else if (ts.isMethodDeclaration(n) && ts.isIdentifier(n.name)) {
        localFns.add(n.name.text);
      }
      if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
        const spec = n.moduleSpecifier.text;
        if (spec.startsWith(".")) {
          let abs = path.resolve(path.dirname(f), spec);
          if (!abs.endsWith(".ts")) {
            if (existsSync(`${abs}.ts`)) abs = `${abs}.ts`;
            else if (existsSync(path.join(abs, "index.ts"))) abs = path.join(abs, "index.ts");
          }
          const hit = pathToMod.get(abs);
          if (hit !== undefined && hit.id !== m.id && n.importClause?.namedBindings !== undefined) {
            if (ts.isNamedImports(n.importClause.namedBindings)) {
              for (const el of n.importClause.namedBindings.elements) {
                importedExtFns.add(el.name.text);
              }
            }
          }
        }
      }
      ts.forEachChild(n, collectDecl);
    };
    collectDecl(sf);
  }
  const intraEdges = new Set<string>();
  const interEdges = new Set<string>();
  for (const sf of parsedFiles) {
    let curFn = "<module>";
    const countCalls = (n: ts.Node): void => {
      const prevFn = curFn;
      if (ts.isFunctionDeclaration(n) && n.name !== undefined) curFn = n.name.text;
      else if (
        ts.isVariableDeclaration(n) &&
        ts.isIdentifier(n.name) &&
        n.initializer !== undefined &&
        (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))
      ) {
        curFn = n.name.text;
      } else if (ts.isMethodDeclaration(n) && ts.isIdentifier(n.name)) {
        curFn = n.name.text;
      }
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
        const name = n.expression.text;
        const edge = `${curFn}->${name}`;
        if (importedExtFns.has(name)) interEdges.add(edge);
        else if (localFns.has(name)) intraEdges.add(edge);
      }
      ts.forEachChild(n, countCalls);
      curFn = prevFn;
    };
    countCalls(sf);
  }
  const intra = intraEdges.size;
  const inter = interEdges.size;
  return intra + inter > 0 ? intra / (intra + inter) : null;
}

function extractRelativeImports(filePath: string, source: string): string[] {
  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.ESNext, false, ts.ScriptKind.TS);
  const specs: string[] = [];
  const resolveSpec = (spec: string): void => {
    if (!spec.startsWith(".")) return;
    let abs = path.resolve(path.dirname(filePath), spec);
    if (!abs.endsWith(".ts")) {
      if (existsSync(`${abs}.ts`)) abs = `${abs}.ts`;
      else if (existsSync(path.join(abs, "index.ts"))) abs = path.join(abs, "index.ts");
    }
    specs.push(abs);
  };
  const visit = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      resolveSpec(n.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(n) &&
      n.moduleSpecifier !== undefined &&
      ts.isStringLiteral(n.moduleSpecifier)
    ) {
      resolveSpec(n.moduleSpecifier.text);
    } else if (
      ts.isImportEqualsDeclaration(n) &&
      ts.isExternalModuleReference(n.moduleReference) &&
      ts.isStringLiteral(n.moduleReference.expression)
    ) {
      resolveSpec(n.moduleReference.expression.text);
    } else if (
      ts.isImportTypeNode(n) &&
      ts.isLiteralTypeNode(n.argument) &&
      ts.isStringLiteral(n.argument.literal)
    ) {
      resolveSpec(n.argument.literal.text);
    } else if (ts.isCallExpression(n) && n.arguments.length >= 1) {
      const arg0 = n.arguments[0];
      if (
        arg0 !== undefined &&
        ts.isStringLiteral(arg0) &&
        (n.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(n.expression) && n.expression.text === "require"))
      ) {
        resolveSpec(arg0.text);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return specs;
}

function findSccCycles(nodes: readonly string[], adj: Map<string, readonly string[]>): string[] {
  const visited = new Set<string>();
  const order: string[] = [];
  const rev = new Map<string, string[]>();
  for (const n of nodes) rev.set(n, []);
  for (const [u, vs] of adj) {
    for (const v of vs) {
      const list = rev.get(v);
      if (list !== undefined) list.push(u);
    }
  }
  const dfs1 = (u: string): void => {
    if (visited.has(u)) return;
    visited.add(u);
    for (const v of adj.get(u) ?? []) dfs1(v);
    order.push(u);
  };
  for (const n of nodes) dfs1(n);
  visited.clear();
  const cycleNodes: string[] = [];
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
    if (comp.length > 1 || (adj.get(n)?.includes(n) ?? false)) {
      cycleNodes.push(...comp);
    }
  }
  return cycleNodes;
}

export function runTopologyDriftCheck(rootDir: string): TopologyDriftReport {
  const errors: string[] = [];
  const topoPath = path.join(rootDir, "todo/20261223T053456Z-todo/spec/30-topology.typ");
  const specMods = parseSpecModules(topoPath);
  const pathToMod = new Map<string, SpecModuleDef>();
  for (const m of specMods) {
    pathToMod.set(path.resolve(rootDir, m.path), m);
  }

  const allFiles: string[] = [];
  for (const rel of ["src", "integrations/pi/codemode", "scripts"]) {
    collectTsFiles(path.join(rootDir, rel), allFiles);
  }
  const adj = new Map<string, string[]>();
  let maxFileLoc = 0;
  let crossIpcEdges = 0;

  for (const f of allFiles) {
    const src = readFileSync(f, "utf8");
    const loc = src.length === 0 ? 0 : src.split(/\r?\n/).length;
    if (loc > maxFileLoc) maxFileLoc = loc;
    if (loc > 500) {
      errors.push(`W405 LOC limit exceeded (${loc} > 500): ${path.relative(rootDir, f)}`);
    }
    const deps = extractRelativeImports(f, src);
    adj.set(f, deps);
    const relFrom = path.relative(rootDir, f);
    for (const d of deps) {
      const relTo = path.relative(rootDir, d);
      if (relFrom.startsWith("integrations/pi/") && relTo.startsWith("src/")) {
        crossIpcEdges++;
        errors.push(`cross-IPC import: ${relFrom} -> ${relTo}`);
      }
      if (relFrom.startsWith("src/") && relTo.startsWith("integrations/pi/")) {
        crossIpcEdges++;
        errors.push(`cross-IPC import: ${relFrom} -> ${relTo}`);
      }
    }
  }

  // Collapsed V_spec dependencies (resolving helper-mediated transitive paths)
  const collapsed = new Map<string, Set<string>>();
  for (const m of specMods) {
    const startAbs = path.resolve(rootDir, m.path);
    if (!existsSync(startAbs)) {
      errors.push(`missing declared module file: ${m.path}`);
      collapsed.set(m.id, new Set());
      continue;
    }
    const reached = new Set<string>();
    const seen = new Set<string>([startAbs]);
    const stack = [...(adj.get(startAbs) ?? [])];
    while (stack.length > 0) {
      const cur = stack.pop();
      if (cur === undefined || seen.has(cur)) continue;
      seen.add(cur);
      const hit = pathToMod.get(cur);
      if (hit !== undefined && hit.id !== m.id) {
        reached.add(hit.id);
        continue;
      }
      for (const nxt of adj.get(cur) ?? []) {
        if (!seen.has(nxt)) stack.push(nxt);
      }
    }
    collapsed.set(m.id, reached);
    const expected = new Set(m.deps);
    for (const r of reached) {
      if (!expected.has(r)) errors.push(`undeclared collapsed edge: ${m.id} -> ${r}`);
    }
    for (const e of expected) {
      if (!reached.has(e)) errors.push(`missing declared collapsed edge: ${m.id} -> ${e}`);
    }
    if (reached.size > 3) {
      errors.push(`Ce limit exceeded (${reached.size} > 3) on ${m.id}`);
    }
  }

  // Pure L0 leaf witness check: ZERO direct or transitive imports from src/** or integrations/**
  const witnessMod = specMods.find((m) => m.id === "mod.verify_witness");
  let witnessSrcImports = 0;
  if (witnessMod !== undefined) {
    const startAbs = path.resolve(rootDir, witnessMod.path);
    const seen = new Set<string>([startAbs]);
    const stack = [...(adj.get(startAbs) ?? [])];
    while (stack.length > 0) {
      const cur = stack.pop();
      if (cur === undefined || seen.has(cur)) continue;
      seen.add(cur);
      const rel = path.relative(rootDir, cur);
      if (rel.startsWith("src/") || rel.startsWith("integrations/")) {
        witnessSrcImports++;
        errors.push(`forbidden mod.verify_witness transitive import: ${rel}`);
      }
      for (const nxt of adj.get(cur) ?? []) {
        if (!seen.has(nxt)) stack.push(nxt);
      }
    }
  }

  const cycles = findSccCycles(allFiles, adj);
  if (cycles.length > 0) {
    errors.push(
      `import cycle detected: ${cycles.map((c) => path.relative(rootDir, c)).join(", ")}`,
    );
  }

  const reqPath = path.join(rootDir, "todo/20261223T053456Z-todo/spec/40-requirements.typ");
  const maxScatter = parseSpecScatter(reqPath);
  if (maxScatter > 2) {
    errors.push(`scatter limit violated (${maxScatter} > 2)`);
  }

  let minCohesion = 1;
  for (const m of specMods) {
    let intra = 0;
    let inter = 0;
    for (const fn of m.fns) {
      for (const d of fn.deps) {
        if (d.includes("::")) inter++;
        else intra++;
      }
    }
    if (intra + inter > 0) {
      const cohesion = intra / (intra + inter);
      if (cohesion < minCohesion) minCohesion = cohesion;
      if (cohesion < 0.6) {
        errors.push(`cohesion limit violated (${cohesion.toFixed(2)} < 0.60) on ${m.id}`);
      }
    }
    const astCoh = measureAstModuleCohesion(m, rootDir, pathToMod, adj);
    if (astCoh !== null) {
      if (astCoh < minCohesion) minCohesion = astCoh;
      if (astCoh < 0.6) {
        errors.push(`AST cohesion limit violated (${astCoh.toFixed(2)} < 0.60) on ${m.id}`);
      }
    }
  }

  const maxCe = Math.max(0, ...[...collapsed.values()].map((s) => s.size));
  return {
    ok: errors.length === 0,
    modules: specMods.length,
    filesScanned: allFiles.length,
    maxFileLoc,
    maxCe,
    minCohesion: Number(minCohesion.toFixed(4)),
    maxScatter,
    witnessSrcImports,
    crossIpcEdges,
    cycles,
    errors,
  };
}
