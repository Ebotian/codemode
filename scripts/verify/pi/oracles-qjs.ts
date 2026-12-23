import { readFileSync } from "node:fs";
import ts from "typescript";
import { eraseCodemodeTypes } from "../../../src/frontends/ts/erasable.ts";
import { resolveQuickJsPaths } from "./env.ts";
import { QUICKJS_PARITY_FIXTURES } from "./oracles-fixtures.ts";

interface QjsVm {
  evalCode: (c: string) => { dispose: () => void };
  resolvePromise: (h: unknown) => Promise<{
    value?: { dispose: () => void };
    error?: { dispose: () => void };
  }>;
  dump: (h: unknown) => unknown;
  dispose: () => void;
}

async function openQuickJsVm(): Promise<QjsVm> {
  const qjs = resolveQuickJsPaths();
  const mod = (await import(qjs.entry)) as {
    QuickJS: { create: (opts: { wasm: Uint8Array }) => Promise<QjsVm> };
  };
  return mod.QuickJS.create({ wasm: readFileSync(qjs.wasm) });
}

export async function verifyQuickJsCompileOnlyImpl(scripts: readonly string[]): Promise<{
  readonly ok: boolean;
  readonly results: readonly boolean[];
  readonly errors: readonly string[];
}> {
  if (scripts.length === 0) return { ok: true, results: [], errors: [] };
  const errors: string[] = [];
  const results: boolean[] = [];
  let vm: QjsVm;
  try {
    vm = await openQuickJsVm();
  } catch (err) {
    return {
      ok: false,
      results: scripts.map(() => false),
      errors: [err instanceof Error ? err.message : String(err)],
    };
  }
  try {
    for (let i = 0; i < scripts.length; i++) {
      const code = scripts[i] ?? "";
      // Wrap inside uninvoked async fn expression so QuickJS parses/compiles without side effects.
      const h = vm.evalCode(`void (async () => {${code}\n})`);
      const r = await vm.resolvePromise(h);
      h.dispose();
      if (r.error !== undefined) {
        const msg = String(vm.dump(r.error));
        r.error.dispose();
        results.push(false);
        errors.push(`quickjs compile fail [${i}]: ${msg}`);
      } else {
        r.value?.dispose();
        results.push(true);
      }
    }
  } finally {
    vm.dispose();
  }
  return { ok: errors.length === 0, results, errors };
}

export async function verifyQuickJsErasableOracleImpl(): Promise<{
  readonly ok: boolean;
  readonly fixtures: number;
  readonly p50Ms: number;
  readonly p99Ms: number;
  readonly errors: readonly string[];
}> {
  const errors: string[] = [];
  let vm: QjsVm;
  try {
    vm = await openQuickJsVm();
  } catch (err) {
    return {
      ok: false,
      fixtures: 0,
      p50Ms: 0,
      p99Ms: 0,
      errors: [err instanceof Error ? err.message : String(err)],
    };
  }
  const fixtures = QUICKJS_PARITY_FIXTURES;
  try {
    for (const fx of fixtures) {
      const erased = eraseCodemodeTypes(fx.code);
      if (!erased.ok) {
        errors.push(`erase failed: ${fx.code} (${erased.diagnostics[0]?.message ?? ""})`);
        continue;
      }
      const evalProg = async (prog: string): Promise<unknown> => {
        const h = vm.evalCode(`${prog}()`);
        const r = await vm.resolvePromise(h);
        h.dispose();
        if (r.error !== undefined) {
          const e = vm.dump(r.error);
          r.error.dispose();
          throw new Error(String(e));
        }
        const v = vm.dump(r.value);
        r.value?.dispose();
        return v;
      };
      const gotE = await evalProg(`(async () => {${erased.code}\n})`);
      const refJs = ts
        .transpileModule(`(async () => {${fx.code}\n})`, {
          compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
        })
        .outputText.replace(/;\s*$/, "");
      const gotR = await evalProg(refJs);
      if (gotE !== fx.expected || gotR !== fx.expected) {
        errors.push(`value mismatch: erased=${String(gotE)} ref=${String(gotR)}`);
      }
    }
    const sample = "interface R { a: number }\nconst r: R = { a: 1 };\nreturn r.a;";
    for (let i = 0; i < 100; i++) eraseCodemodeTypes(sample);
    const tsList: number[] = [];
    for (let i = 0; i < 300; i++) {
      const t0 = performance.now();
      eraseCodemodeTypes(sample);
      tsList.push(performance.now() - t0);
    }
    tsList.sort((a, b) => a - b);
    return {
      ok: errors.length === 0,
      fixtures: fixtures.length,
      p50Ms: tsList[Math.floor(tsList.length * 0.5)] ?? 0,
      p99Ms: tsList[Math.floor(tsList.length * 0.99)] ?? 0,
      errors,
    };
  } finally {
    vm.dispose();
  }
}
