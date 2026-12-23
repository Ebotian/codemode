import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { resolveTmpBase } from "../../../scripts/verify/pi/env.ts";
import { evaluatePiHookInputAsync } from "../../../src/cli/hooks/pi/evaluate.ts";

const DIST_CM = path.resolve(import.meta.dir, "../../../dist/cm");
const SCRATCH = resolveTmpBase();

function runSingleShot(raw: string): Record<string, unknown> {
  const proc = Bun.spawnSync([DIST_CM, "hook", "pi"], {
    stdin: new TextEncoder().encode(raw),
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(proc.exitCode).toBe(0);
  return JSON.parse(proc.stdout.toString("utf8").trim()) as Record<string, unknown>;
}

function runServeBatch(lines: readonly string[]): Record<string, unknown>[] {
  const proc = Bun.spawnSync([DIST_CM, "hook", "pi", "--serve"], {
    stdin: new TextEncoder().encode(`${lines.join("\n")}\n`),
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(proc.exitCode).toBe(0);
  const out = proc.stdout.toString("utf8").trim().split("\n");
  expect(out.length).toBe(lines.length);
  return out.map((l) => JSON.parse(l) as Record<string, unknown>);
}

describe("REQ-HOOK-002: single-shot & --serve fail-closed HOOK_INTERNAL parity", () => {
  const badPayloads: readonly { name: string; raw: string }[] = [
    { name: "malformed JSON", raw: "{" },
    { name: "JSON array", raw: "[]" },
    { name: "JSON primitive", raw: "123" },
    { name: "empty object", raw: "{}" },
    {
      name: "invalid id type",
      raw: JSON.stringify({ id: true, toolName: "bash", input: { command: "ls" } }),
    },
    { name: "missing toolName", raw: JSON.stringify({ id: 1, input: { command: "ls" } }) },
    { name: "non-string toolName", raw: JSON.stringify({ id: 2, toolName: 42, input: {} }) },
    {
      name: "invalid policy schema",
      raw: JSON.stringify({
        id: 3,
        toolName: "bash",
        input: { command: "ls" },
        policy: { autofix: "maybe" },
      }),
    },
    { name: "missing input on bash", raw: JSON.stringify({ id: 4, toolName: "bash" }) },
    {
      name: "empty command on bash",
      raw: JSON.stringify({ id: 5, toolName: "bash", input: { command: "   " } }),
    },
    {
      name: "non-string code on codemode",
      raw: JSON.stringify({ id: 6, toolName: "codemode", input: { code: 123 } }),
    },
    { name: "missing path on write", raw: JSON.stringify({ id: 7, toolName: "write", input: {} }) },
    {
      name: "conflicting dual bash keys",
      raw: JSON.stringify({ id: 8, toolName: "bash", input: { command: "ls", cmd: "pwd" } }),
    },
    {
      name: "conflicting dual codemode keys",
      raw: JSON.stringify({
        id: 9,
        toolName: "codemode",
        input: { code: "return 1", script: "return 2" },
      }),
    },
  ];

  test("single-shot and --serve identically deny all malformed/invalid payloads with HOOK_INTERNAL", () => {
    const emptySingle = runSingleShot("");
    expect(emptySingle.decision).toBe("deny");
    expect(String(emptySingle.reason)).toContain("HOOK_INTERNAL");

    const serveRes = runServeBatch(badPayloads.map((b) => b.raw));
    for (let i = 0; i < badPayloads.length; i++) {
      const tc = badPayloads[i];
      const single = runSingleShot(tc?.raw ?? "");
      const serve = serveRes[i];
      expect(single.decision, `single ${tc?.name}`).toBe("deny");
      expect(serve?.decision, `serve ${tc?.name}`).toBe("deny");
      expect(String(single.reason), `single code ${tc?.name}`).toContain("HOOK_INTERNAL");
      expect(String(serve?.reason), `serve code ${tc?.name}`).toContain("HOOK_INTERNAL");
      expect(serve?.decision).toBe(single.decision);
    }
  });

  test("valid non-gated tool request ('read') continues to return allow", () => {
    const raw = JSON.stringify({
      id: 99,
      cwd: process.cwd(),
      toolName: "read",
      input: { path: "README.md" },
    });
    const single = runSingleShot(raw);
    const [serve] = runServeBatch([raw]);
    expect(single.decision).toBe("allow");
    expect(serve?.decision).toBe("allow");
  });

  test("evaluatePiHookInputAsync fails closed when readonlyExec returns non-zero", async () => {
    const dir = mkdtempSync(path.join(SCRATCH, "hook-ro-async-"));
    try {
      const f = path.join(dir, "locked.txt");
      writeFileSync(f, "foo\n", "utf8");
      const res = await evaluatePiHookInputAsync(
        JSON.stringify({
          cwd: dir,
          toolName: "bash",
          input: { command: "sed -i s/foo/bar/g locked.txt" },
          policy: { autofix: "on", readonlyExec: "sh -c 'exit 1'" },
        }),
      );
      expect(res.decision).toBe("deny");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("blank line on --serve returns fail-closed HOOK_INTERNAL line", () => {
    const [blankRes] = runServeBatch([""]);
    expect(blankRes?.decision).toBe("deny");
    expect(String(blankRes?.reason)).toContain("HOOK_INTERNAL");
  });
});
