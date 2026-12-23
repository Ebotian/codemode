import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { QuickJS } from "/home/ebt/.pi/agent/npm/node_modules/quickjs-wasi/dist/index.js";
import { eraseCodemodeTypes, wrapAsyncBody } from "../../src/frontends/ts/erasable.ts";

const QJS_WASM_PATH = "/home/ebt/.pi/agent/npm/node_modules/quickjs-wasi/quickjs.wasm";

function isT4(cu: number): boolean {
  return cu === 0x0a || cu === 0x0d || cu === 0x2028 || cu === 0x2029;
}

function assertUtf16AndTerminators(raw: string, erased: string): void {
  expect(erased.length).toBe(raw.length);
  for (let i = 0; i < raw.length; i++) {
    expect(isT4(erased.charCodeAt(i))).toBe(isT4(raw.charCodeAt(i)));
  }
}

async function evalInQuickJs(vm: QuickJS, code: string): Promise<unknown> {
  const handle = vm.evalCode(`${code}()`);
  const resolved = await vm.resolvePromise(handle);
  handle.dispose();
  if (resolved.error) {
    const err = vm.dump(resolved.error);
    resolved.error.dispose();
    throw new Error(`QuickJS error: ${JSON.stringify(err)}`);
  }
  const value = vm.dump(resolved.value);
  resolved.value.dispose();
  return value;
}

describe("REQ-TS-001: 4-criterion AST-isomorphic E_blank TS eraser", () => {
  test("matches nested-compilerOptions ts.transpileModule runtime values in real quickjs-wasi@3.6.2", async () => {
    const vm = await QuickJS.create({ wasm: readFileSync(QJS_WASM_PATH) });
    try {
      const fixtures: readonly { name: string; code: string; expected: unknown }[] = [
        {
          name: "class field Object.hasOwn parity (nested ESNext)",
          code: 'class C { x: number; }\nreturn Object.hasOwn(new C(), "x");',
          expected: true,
        },
        {
          name: "Reference Record method call (obj.get as Fn)()",
          code: "type Fn = () => number;\nconst obj = { v: 42, get() { return this.v; } };\nreturn (obj.get as Fn)();",
          expected: 42,
        },
        {
          name: "delete (obj.x as unknown)",
          code: "const obj: { x?: number } = { x: 1 };\nreturn delete (obj.x as unknown) && !('x' in obj);",
          expected: true,
        },
        {
          name: "typeof (undeclared as unknown)",
          code: "return typeof (undeclaredVarXYZ as unknown);",
          expected: "undefined",
        },
        {
          name: "declare enum, declare namespace, uninstantiated namespace",
          code: [
            "declare enum AmbientE { A = 1 }",
            "declare namespace AmbientNS { const v: number; }",
            "namespace PureTypes { export interface Foo { n: number; } export type Bar = string; }",
            "const v: PureTypes.Foo = { n: 7 };",
            "return v.n;",
          ].join("\n"),
          expected: 7,
        },
        {
          name: "directive prologue 'use strict' preserved",
          code: "'use strict';\ninterface I { a: number }\nconst x: I = { a: 9 };\nreturn x.a;",
          expected: 9,
        },
        {
          name: "ASI guard on consecutive statements and object literal",
          code: "const a: number = 1\nconst b = { ok: true } as { ok: boolean }\nconst arr: number[] = [b.ok ? a : 0]\nreturn arr[0];",
          expected: 1,
        },
        {
          name: "parenthesized assertion preserves precedence",
          code: "return (1 + 2) as number * 3;",
          expected: 9,
        },
        {
          name: "function this param, generics, satisfies, non-null",
          code: "function id<T>(this: unknown, x: T): T { return x; }\nconst n = id<number>(10) satisfies number;\nreturn n! + 5;",
          expected: 15,
        },
        {
          name: "Stage-3 using explicit resource management",
          code: "let disposed = false;\n{ using r: Disposable = { [Symbol.dispose]() { disposed = true; } }; void r; }\nreturn disposed;",
          expected: true,
        },
      ];

      for (const fx of fixtures) {
        const res = eraseCodemodeTypes(fx.code);
        expect(res.ok, `${fx.name}: ${JSON.stringify(res.diagnostics)}`).toBe(true);
        assertUtf16AndTerminators(fx.code, res.code);
        // 1-step idempotence
        const again = eraseCodemodeTypes(res.code);
        expect(again.ok).toBe(true);
        expect(again.code).toBe(res.code);
        expect(again.changed).toBe(false);

        const wrappedErased = wrapAsyncBody(res.code).wrapped;
        const erasedVal = await evalInQuickJs(vm, wrappedErased);

        const wrappedOrig = wrapAsyncBody(fx.code).wrapped;
        const transpiled = ts.transpileModule(wrappedOrig, {
          compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
        }).outputText;
        const transpileProgram = transpiled.replace(/;\s*$/, "");
        const refVal = await evalInQuickJs(vm, transpileProgram);

        expect(erasedVal).toEqual(fx.expected);
        expect(refVal).toEqual(fx.expected);
      }
    } finally {
      vm.dispose();
    }
  });

  test("preserves line-1 // @options: header and CR/LF/U+2028/U+2029 terminators with 0 intra-stmt ';'", () => {
    const raw =
      '// @options: {"timeout":5000}\r\nconst n: number = 1;\u2028const s: string = "a";\u2029return n + s.length;';
    const res = eraseCodemodeTypes(raw);
    expect(res.ok).toBe(true);
    expect(res.code.startsWith('// @options: {"timeout":5000}\r\n')).toBe(true);
    assertUtf16AndTerminators(raw, res.code);
    expect(res.guardOffsets.length).toBe(0);
  });

  test("meets warm erasure latency target (p50 <= 0.05 ms, p99 <= 1.50 ms on N <= 16 KiB)", () => {
    const sample =
      "interface Row { id: number; name: string }\nconst rows: Row[] = [{ id: 1, name: 'a' }];\nreturn rows[0]!.id;";
    // Warm up JIT and TypeScript scanner caches
    for (let i = 0; i < 400; i++) {
      eraseCodemodeTypes(sample);
    }
    const times: number[] = [];
    for (let i = 0; i < 500; i++) {
      const t0 = performance.now();
      const r = eraseCodemodeTypes(sample);
      times.push(performance.now() - t0);
      expect(r.ok).toBe(true);
    }
    times.sort((a, b) => a - b);
    const p50 = times[Math.floor(times.length * 0.5)] ?? 0;
    const p99 = times[Math.floor(times.length * 0.99)] ?? 0;
    expect(p50).toBeLessThanOrEqual(0.05);
    expect(p99).toBeLessThanOrEqual(1.5);
  });
});
