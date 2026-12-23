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

  test("live ./dist/cm hook pi (single-shot & --serve) handles pure TS, pure JS, enum E403 coords, and autofix:off", () => {
    const reqs = [
      {
        id: 1,
        cwd: process.cwd(),
        toolName: "codemode",
        input: { code: "const x: number = 1;\nreturn x;" },
        policy: { autofix: "on" },
      },
      {
        id: 2,
        cwd: process.cwd(),
        toolName: "codemode",
        input: { code: "const x = 1;\nreturn x;" },
        policy: { autofix: "on" },
      },
      {
        id: 3,
        cwd: process.cwd(),
        toolName: "codemode",
        input: { code: "enum C { A }\nreturn C.A;" },
        policy: { autofix: "on" },
      },
      {
        id: 4,
        cwd: process.cwd(),
        toolName: "codemode",
        input: {
          code: 'enum C { A }\nawait tools.bash({ command: "g++ a.cpp | head -5" });\nreturn C.A;',
        },
        policy: { autofix: "on" },
      },
      {
        id: 5,
        cwd: process.cwd(),
        toolName: "codemode",
        input: { code: "const x: number = 1;\nreturn x;" },
        policy: { autofix: "off" },
      },
    ];
    const serve = Bun.spawnSync([DIST_CM, "hook", "pi", "--serve"], {
      stdin: new TextEncoder().encode(`${reqs.map((r) => JSON.stringify(r)).join("\n")}\n`),
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(serve.exitCode).toBe(0);
    expect(serve.stderr.toString("utf8")).not.toContain("ExperimentalWarning");
    const lines = serve.stdout
      .toString("utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines.length).toBe(reqs.length);
    for (let i = 0; i < reqs.length; i++) {
      const singleProc = Bun.spawnSync([DIST_CM, "hook", "pi"], {
        stdin: new TextEncoder().encode(JSON.stringify(reqs[i])),
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(singleProc.exitCode).toBe(0);
      expect(singleProc.stderr.toString("utf8")).not.toContain("ExperimentalWarning");
      const single = JSON.parse(singleProc.stdout.toString("utf8").trim()) as Record<
        string,
        unknown
      >;
      expect(lines[i]).toEqual(single);
    }
    // 1: pure TS rewritten
    expect(lines[0]?.decision).toBe("allow");
    expect((lines[0]?.rewrite as { value?: string } | undefined)?.value).not.toContain(": number");
    // 2: pure JS unchanged (no rewrite)
    expect(lines[1]?.decision).toBe("allow");
    expect(lines[1]?.rewrite).toBeUndefined();
    // 3 & 4: enum rejected with E403 + line + col (even alongside g++ | head -5)
    for (const idx of [2, 3] as const) {
      expect(lines[idx]?.decision).toBe("deny");
      const diag = JSON.parse(String(lines[idx]?.reason).split("\n")[0] ?? "{}") as Record<
        string,
        unknown
      >;
      expect(diag.code).toBe("E403");
      expect(typeof diag.line).toBe("number");
      expect(typeof diag.col).toBe("number");
    }
    // 5: autofix off leaves pure TS unchanged
    expect(lines[4]?.decision).toBe("allow");
    expect(lines[4]?.rewrite).toBeUndefined();
  });
});
