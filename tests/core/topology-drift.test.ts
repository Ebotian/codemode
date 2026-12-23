import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { verifyTopologyAndCohesionDrift } from "../../scripts/verify/pi/autofix-oracles.ts";

const SCRATCH = "/home/ebt/.cache/agy-tmp";

function withSyntheticRepo(fn: (dir: string) => void): void {
  const dir = mkdtempSync(path.join(SCRATCH, "topo-neg-"));
  try {
    mkdirSync(path.join(dir, "20261223T053456Z-todo/spec"), { recursive: true });
    mkdirSync(path.join(dir, "src"), { recursive: true });
    mkdirSync(path.join(dir, "scripts"), { recursive: true });
    mkdirSync(path.join(dir, "integrations/pi/codemode/src"), { recursive: true });
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("REQ-TOP-001: 11-module AST drift, Ce<=3, cohesion>=0.60, acyclicity & pure L0 witness", () => {
  test("real repository satisfies exact E_collapsed(V_spec) == E_spec with 0 cycles & 0 witness->src imports", () => {
    const report = verifyTopologyAndCohesionDrift();
    expect(report.errors).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.modules).toBe(11);
    expect(report.maxCe).toBeLessThanOrEqual(3);
    expect(report.minCohesion).toBeGreaterThanOrEqual(0.6);
    expect(report.maxFileLoc).toBeLessThanOrEqual(500);
    expect(report.witnessSrcImports).toBe(0);
    expect(report.crossIpcEdges).toBe(0);
    expect(report.cycles).toEqual([]);
  });

  test("rejects forbidden mod.verify_witness -> src/** import type leak", () => {
    withSyntheticRepo((dir) => {
      writeFileSync(
        path.join(dir, "20261223T053456Z-todo/spec/30-topology.typ"),
        '#module(id: "mod.verify_witness", layer: "L0", path: "scripts/w.ts", deps: (), fns: ((name: "f", deps: ()),))\n',
      );
      writeFileSync(path.join(dir, "src/leak.ts"), "export const x = 1;\n");
      writeFileSync(
        path.join(dir, "scripts/w.ts"),
        'import type { x } from "../src/leak.ts";\nexport type T = typeof x;\n',
      );
      const report = verifyTopologyAndCohesionDrift(dir);
      expect(report.ok).toBe(false);
      expect(report.witnessSrcImports).toBeGreaterThan(0);
    });
  });

  test("rejects Ce = 4, low cohesion < 0.60, undeclared import, and cross-IPC edge", () => {
    withSyntheticRepo((dir) => {
      writeFileSync(
        path.join(dir, "20261223T053456Z-todo/spec/30-topology.typ"),
        [
          '#module(id: "mod.a", layer: "L0", path: "src/a.ts", deps: (), fns: ((name: "fa", deps: ()),))',
          '#module(id: "mod.b", layer: "L0", path: "src/b.ts", deps: (), fns: ((name: "fb", deps: ()),))',
          '#module(id: "mod.c", layer: "L0", path: "src/c.ts", deps: (), fns: ((name: "fc", deps: ()),))',
          '#module(id: "mod.d", layer: "L0", path: "src/d.ts", deps: (), fns: ((name: "fd", deps: ()),))',
          '#module(id: "mod.hub", layer: "L1", path: "src/hub.ts", deps: ("mod.a", "mod.b", "mod.c", "mod.d"), fns: ((name: "h", deps: ("mod.a::fa", "mod.b::fb")),))',
          '#module(id: "mod.ext", layer: "L1", path: "integrations/pi/codemode/src/ext.ts", deps: (), fns: ((name: "e", deps: ()),))',
        ].join("\n"),
      );
      for (const n of ["a", "b", "c", "d"]) {
        writeFileSync(path.join(dir, `src/${n}.ts`), `export const ${n} = 1;\n`);
      }
      writeFileSync(
        path.join(dir, "src/hub.ts"),
        'import { a } from "./a.ts";\nimport { b } from "./b.ts";\nimport { c } from "./c.ts";\nimport { d } from "./d.ts";\nexport const h = a + b + c + d;\n',
      );
      // Cross-IPC edge + undeclared import edge
      writeFileSync(
        path.join(dir, "integrations/pi/codemode/src/ext.ts"),
        'import { a } from "../../../../src/a.ts";\nexport const e = a;\n',
      );
      const report = verifyTopologyAndCohesionDrift(dir);
      expect(report.ok).toBe(false);
      expect(report.maxCe).toBe(4);
      expect(report.minCohesion).toBe(0);
      expect(report.crossIpcEdges).toBe(1);
      expect(report.errors.some((e) => e.includes("Ce limit exceeded"))).toBe(true);
      expect(report.errors.some((e) => e.includes("cohesion limit violated"))).toBe(true);
      expect(report.errors.some((e) => e.includes("undeclared collapsed edge"))).toBe(true);
    });
  });
});
