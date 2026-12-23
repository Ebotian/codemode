import { describe, expect, test } from "bun:test";
import path from "node:path";
import { eraseCodemodeTypes } from "../../src/frontends/ts/erasable.ts";

const DIST_CM = path.resolve(import.meta.dir, "../../dist/cm");

describe("REQ-TS-002: TS1294, QuickJS 3.6.2, NLTH, precedence & stderr warning rejection", () => {
  const rejectCases: readonly { name: string; code: string; line?: number }[] = [
    { name: "runtime enum", code: "enum Color { Red, Green }\nreturn Color.Red;", line: 1 },
    { name: "runtime const enum", code: "const enum Flag { A = 1 }\nreturn Flag.A;", line: 1 },
    {
      name: "runtime-instantiated namespace",
      code: "namespace N { export const x = 1; }\nreturn N.x;",
      line: 1,
    },
    {
      name: "prefix angle-bracket assertion <T>x",
      code: "const x = <number>1;\nreturn x;",
      line: 1,
    },
    {
      name: "constructor parameter property",
      code: "class A { constructor(public x: number) {} }",
      line: 1,
    },
    { name: "import = syntax", code: 'import foo = require("bar");', line: 1 },
    { name: "export = syntax", code: "export = 123;", line: 1 },
    { name: "legacy/Stage-3 @decorator", code: "@dec\nclass D {}\nreturn D;", line: 1 },
    { name: "class auto-accessor", code: "class E { accessor x = 1; }", line: 1 },
    {
      name: "arrow return-type NLTH",
      code: "const f = (x: number):\n number => x + 1;",
      line: 1,
    },
    {
      name: "async arrow generic NLTH",
      code: "const g = async <T>\n(x: T) => x;",
      line: 1,
    },
    {
      name: "postfix assertion NLTH before ++",
      code: "let x = 1;\nx as number\n++;",
    },
    {
      name: "unparenthesized precedence flip (as)",
      code: "return 1 + 2 as number * 3;",
      line: 1,
    },
    {
      name: "unparenthesized precedence flip (satisfies)",
      code: "return 1 + 2 satisfies number * 3;",
      line: 1,
    },
    {
      name: "syntax parse error fails closed",
      code: "const x: number = ;",
      line: 1,
    },
  ];

  for (const tc of rejectCases) {
    test(`rejects ${tc.name} with deterministic 1-based (line, col) and 0 mutation`, () => {
      const res = eraseCodemodeTypes(tc.code);
      expect(res.ok).toBe(false);
      expect(res.changed).toBe(false);
      expect(res.code).toBe(tc.code);
      expect(res.diagnostics.length).toBeGreaterThanOrEqual(1);
      const d = res.diagnostics[0];
      expect(d?.span.startLine).toBeGreaterThanOrEqual(1);
      expect(d?.span.startCol).toBeGreaterThanOrEqual(1);
      if (tc.line !== undefined) {
        expect(d?.span.startLine).toBe(tc.line);
      }
    });
  }

  test("live ./dist/cm emits 0 ExperimentalWarning bytes to stderr", () => {
    const proc = Bun.spawnSync([DIST_CM, "hook", "pi"], {
      stdin: new TextEncoder().encode(
        JSON.stringify({ cwd: process.cwd(), toolName: "bash", input: { command: "ls -la" } }),
      ),
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(proc.exitCode).toBe(0);
    expect(proc.stderr.toString("utf8")).not.toContain("ExperimentalWarning");
  });
});
