import { describe, expect, test } from "bun:test";
import { evaluatePiHookInput } from "../../src/cli/hooks/pi/evaluate.ts";
import { DEFAULT_CONFIG } from "../../src/core/config.ts";
import { evaluateCodemode } from "../../src/core/engine.ts";

const FULL_TOOLS = new Set([
  "ast-grep",
  "rg",
  "grep",
  "fd",
  "find",
  "sd",
  "sed",
  "jq",
  "yq",
  "duckdb",
  "mlr",
  "xmllint",
  "awk",
  "cut",
]);

function evalCm(code: string) {
  return evaluateCodemode(
    {
      code,
      sourceName: "codemode.js",
      cwd: "/workspace",
      allowDynamicShell: true,
      checkStaticPathWrites: false,
      availableTools: FULL_TOOLS,
    },
    DEFAULT_CONFIG,
  );
}

describe("outer codemode JS/TS cm-allow / cm-next pragmas", () => {
  test("exempts W203/W204 across Promise.allSettled and returns exemptCodes on allow", () => {
    const code = `// cm-allow[W203,W204]: 读脚本和原始 yaml 行，yq 无法做行级文本搜索
const results = await Promise.allSettled([
  tools.read({ path: "/usr/local/bin/clash-update" }),
  tools.bash({ command: "grep -n foo notes.txt" }),
  tools.bash({ command: "rg port app.yaml" }),
]);
return results;`;

    expect(evalCm(code).diagnostics).toEqual([]);

    const hookRes = evaluatePiHookInput(
      JSON.stringify({
        cwd: "/workspace",
        toolName: "codemode",
        input: { code },
        policy: { toolGate: "soft", availableTools: ["yq", "rg"] },
      }),
    );
    expect(hookRes.decision).toBe("allow");
    if (hookRes.decision === "allow") {
      expect(hookRes.exemptCodes).toEqual(["W203", "W204"]);
    }
  });

  test("supports block comments and line-scoped cm-next", () => {
    const blockCode = `/* cm-allow[W204]: schema unknown */\nawait tools.bash({ command: "rg port app.yaml" });`;
    expect(evalCm(blockCode).diagnostics).toEqual([]);

    const nextCode = `// cm-next[W204]: single call\nawait tools.bash({ command: "rg port app.yaml" });\nawait tools.bash({ command: "rg host app.yaml" });`;
    const nextVerdict = evalCm(nextCode);
    expect(nextVerdict.diagnostics.map((d) => `${d.code}@${d.span.startLine}`)).toEqual(["W204@3"]);
  });

  test("ignores spoofed pragmas inside strings and template literals", () => {
    const strSpoof = `const s = "// cm-allow[W204]: fake";\nawait tools.bash({ command: "rg port app.yaml" });`;
    expect(evalCm(strSpoof).diagnostics.map((d) => d.code)).toEqual(["W204"]);

    const tplSpoof =
      'const x = 1;\nconst s = `a ${x} // cm-allow[W204]: fake`;\nawait tools.bash({ command: "rg port app.yaml" });';
    expect(evalCm(tplSpoof).diagnostics.map((d) => d.code)).toEqual(["W204"]);
  });

  test("fails closed on missing reason, non-exemptable codes, malformed syntax, and strict mode", () => {
    expect(
      evalCm(
        `// cm-allow[W204]\nawait tools.bash({ command: "rg port app.yaml" });`,
      ).diagnostics.map((d) => d.code),
    ).toContain("E001");
    expect(
      evalCm(
        `// cm-allow[W204]:   \nawait tools.bash({ command: "rg port app.yaml" });`,
      ).diagnostics.map((d) => d.code),
    ).toContain("E001");
    expect(
      evalCm(`// cm-allow[E101]: wait\nawait tools.bash({ command: "sleep 1" });`).diagnostics.map(
        (d) => d.code,
      ),
    ).toContain("E002");
    expect(
      evalCm(`// cm-allow[E302]: ro\nawait tools.bash({ command: "echo hi" });`).diagnostics.map(
        (d) => d.code,
      ),
    ).toContain("E002");
    expect(
      evalCm(
        `// cm-allow[W203|W204]: pipe\nawait tools.bash({ command: "echo hi" });`,
      ).diagnostics.map((d) => d.code),
    ).toContain("E003");
    expect(
      evalCm(`// cm-allow[]\nawait tools.bash({ command: "echo hi" });`).diagnostics.map(
        (d) => d.code,
      ),
    ).toContain("E003");

    const strictDeny = evaluatePiHookInput(
      JSON.stringify({
        cwd: "/workspace",
        toolName: "codemode",
        input: {
          code: `// cm-allow[W204]: reason\nawait tools.bash({ command: "rg port app.yaml" });`,
        },
        policy: { toolGate: "strict", availableTools: ["yq", "rg"] },
      }),
    );
    expect(strictDeny.decision).toBe("deny");
    if (strictDeny.decision === "deny") {
      expect(strictDeny.reason).toContain("E002");
    }

    const strictPropagated = evaluatePiHookInput(
      JSON.stringify({
        cwd: "/workspace",
        toolName: "bash",
        input: { command: "rg port app.yaml" },
        policy: { toolGate: "strict", availableTools: ["yq", "rg"], exemptCodes: ["W204"] },
      }),
    );
    expect(strictPropagated.decision).toBe("deny");
    if (strictPropagated.decision === "deny") {
      expect(strictPropagated.reason).toContain("W204");
    }
  });

  test("emits JS comment exempt hint for codemode and shell comment exempt hint for bash", () => {
    const cmDeny = evaluatePiHookInput(
      JSON.stringify({
        cwd: "/workspace",
        toolName: "codemode",
        input: { code: `await tools.bash({ command: "rg port app.yaml" });` },
        policy: { toolGate: "soft", availableTools: ["yq", "rg"] },
      }),
    );
    expect(cmDeny.decision).toBe("deny");
    if (cmDeny.decision === "deny") {
      const row = JSON.parse(cmDeny.reason) as Record<string, unknown>;
      expect(row.exempt).toBe("// cm-allow[W204]: <reason>");
    }

    const bashDeny = evaluatePiHookInput(
      JSON.stringify({
        cwd: "/workspace",
        toolName: "bash",
        input: { command: "rg port app.yaml" },
        policy: { toolGate: "soft", availableTools: ["yq", "rg"] },
      }),
    );
    expect(bashDeny.decision).toBe("deny");
    if (bashDeny.decision === "deny") {
      const row = JSON.parse(bashDeny.reason) as Record<string, unknown>;
      expect(row.exempt).toBe("# cm-allow[W204]: <reason>");
    }
  });
});
