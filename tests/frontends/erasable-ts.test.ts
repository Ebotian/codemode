import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { resolveQuickJsPaths } from "../../scripts/verify/pi/env.ts";
import { eraseCodemodeTypes, wrapAsyncBody } from "../../src/frontends/ts/erasable.ts";

interface QuickJsVm {
  evalCode: (c: string) => { dispose: () => void };
  resolvePromise: (h: unknown) => Promise<{
    value?: { dispose: () => void };
    error?: { dispose: () => void };
  }>;
  dump: (h: unknown) => unknown;
  dispose: () => void;
}

async function createQuickJsVm(): Promise<QuickJsVm> {
  const qjs = resolveQuickJsPaths();
  const mod = (await import(qjs.entry)) as {
    QuickJS: { create: (opts: { wasm: Uint8Array }) => Promise<QuickJsVm> };
  };
  return mod.QuickJS.create({ wasm: readFileSync(qjs.wasm) });
}

function isT4(cu: number): boolean {
  return cu === 0x0a || cu === 0x0d || cu === 0x2028 || cu === 0x2029;
}

function assertUtf16AndTerminators(raw: string, erased: string): void {
  expect(erased.length).toBe(raw.length);
  for (let i = 0; i < raw.length; i++) {
    expect(isT4(erased.charCodeAt(i))).toBe(isT4(raw.charCodeAt(i)));
  }
}

async function evalInQuickJs(vm: QuickJsVm, code: string): Promise<unknown> {
  const handle = vm.evalCode(`${code}()`);
  const resolved = await vm.resolvePromise(handle);
  handle.dispose();
  if (resolved.error) {
    const err = vm.dump(resolved.error);
    resolved.error.dispose();
    throw new Error(`QuickJS error: ${JSON.stringify(err)}`);
  }
  const value = vm.dump(resolved.value);
  resolved.value?.dispose();
  return value;
}

describe("REQ-TS-001: 4-criterion AST-isomorphic E_blank TS eraser", () => {
  test("matches nested-compilerOptions ts.transpileModule runtime values in real quickjs-wasi@3.6.2", async () => {
    const vm = await createQuickJsVm();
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
        {
          name: "generic trailing comma id<T,>",
          code: "function id<T,>(x: T): T { return x; }\nreturn id<number>(9);",
          expected: 9,
        },
        {
          name: "optional class method foo?()",
          code: "class C { foo?(): number { return 7; } }\nreturn new C().foo();",
          expected: 7,
        },
        {
          name: "class extends Object after TS annotation",
          code: "const a: number = 1;\nclass B extends Object {}\nreturn new B() instanceof Object ? a : 0;",
          expected: 1,
        },
        {
          name: "trailing assertion ASI guard before [2]",
          code: "const x = 1 as number\n[2].map((i) => i + x);\nreturn x;",
          expected: 1,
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

  test("meets 2-tier warm erasure latency budgets (64 decls & 512 decls)", () => {
    const buildDecls = (count: number): string => {
      const lines: string[] = [];
      for (let i = 0; i < count; i++) lines.push(`const v${i}: number = ${i};`);
      lines.push(`return v${count - 1};`);
      return lines.join("\n");
    };
    const small = buildDecls(64);
    const large = buildDecls(512);
    const measure = (src: string, warm: number, iters: number) => {
      for (let i = 0; i < warm; i++) eraseCodemodeTypes(src);
      const times: number[] = [];
      for (let i = 0; i < iters; i++) {
        const t0 = performance.now();
        const r = eraseCodemodeTypes(src);
        times.push(performance.now() - t0);
        expect(r.ok).toBe(true);
      }
      times.sort((a, b) => a - b);
      return {
        p50: times[Math.floor(times.length * 0.5)] ?? 0,
        p99: times[Math.floor(times.length * 0.99)] ?? 0,
      };
    };
    const s = measure(small, 200, 300);
    const l = measure(large, 80, 150);
    expect(s.p50).toBeLessThanOrEqual(0.6);
    expect(s.p99).toBeLessThanOrEqual(2.5);
    expect(l.p50).toBeLessThanOrEqual(3.5);
    expect(l.p99).toBeLessThanOrEqual(10.0);
  });
});
