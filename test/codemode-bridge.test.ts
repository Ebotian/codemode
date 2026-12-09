import { describe, expect, test } from "bun:test";
import type { BoundaryContext } from "../src/core/boundary.ts";
import { type CmConfig, DEFAULT_CONFIG } from "../src/core/config.ts";
import { evaluateCodemode, evaluateCommand } from "../src/core/engine.ts";

const BOUNDARY: BoundaryContext = {
  rootDir: "/workspace",
  configGlobs: ["tests/**"],
  tddMathcheckRoot: null,
  tddMathcheckReadonlyFiles: new Set(),
  tddMathcheckDirPrefixes: [],
  tddMathcheckContractGlobs: [],
};

describe("dual-AST recursive penetration (Shell <-> TypeScript)", () => {
  test("unwraps nested bash -c and timeout sh -c wrappers", () => {
    const c1 = evaluateCommand(
      { command: 'bash -c "sleep 120"', cwd: "/workspace", boundary: BOUNDARY },
      DEFAULT_CONFIG,
    );
    expect(c1.ok).toBe(false);
    expect(c1.diagnostics[0]?.code).toBe("E101");

    const uvCfg: CmConfig = { ...DEFAULT_CONFIG, toolchain: { python: "uv", js: "off" } };
    const c2 = evaluateCommand(
      { command: 'timeout 5 sh -c "pip install foo"', cwd: "/workspace", boundary: BOUNDARY },
      uvCfg,
    );
    expect(c2.ok).toBe(false);
    expect(c2.diagnostics[0]?.code).toBe("E201");
  });

  test("penetrates bun -e and node -e inline JS/TS", () => {
    const c1 = evaluateCommand(
      { command: 'bun -e "await Bun.sleep(1000)"', cwd: "/workspace", boundary: BOUNDARY },
      DEFAULT_CONFIG,
    );
    expect(c1.ok).toBe(false);
    expect(c1.diagnostics[0]?.code).toBe("E101");

    const c2 = evaluateCommand(
      {
        command: 'node -e "await new Promise(r => setTimeout(r, 5000))"',
        cwd: "/workspace",
        boundary: BOUNDARY,
      },
      DEFAULT_CONFIG,
    );
    expect(c2.ok).toBe(false);
    expect(c2.diagnostics[0]?.code).toBe("E101");
  });

  test("penetrates python3 heredoc and -c scripts", () => {
    const c1 = evaluateCommand(
      {
        command: "python3 - <<'EOF'\nimport time\ntime.sleep(5)\nEOF",
        cwd: "/workspace",
        boundary: BOUNDARY,
      },
      DEFAULT_CONFIG,
    );
    expect(c1.ok).toBe(false);
    expect(c1.diagnostics[0]?.code).toBe("E101");

    const c2 = evaluateCommand(
      {
        command: 'python3 -c "import asyncio; asyncio.sleep(2)"',
        cwd: "/workspace",
        boundary: BOUNDARY,
      },
      DEFAULT_CONFIG,
    );
    expect(c2.ok).toBe(false);
    expect(c2.diagnostics[0]?.code).toBe("E101");
  });

  test("penetrates codemode TS scripts calling bash(...) and catches E104/E105", () => {
    const bridged = evaluateCodemode(
      { code: 'await bash("sleep 120");', cwd: "/workspace", boundary: BOUNDARY },
      DEFAULT_CONFIG,
    );
    expect(bridged.ok).toBe(false);
    expect(bridged.diagnostics[0]?.code).toBe("E101");

    const dynamic = evaluateCodemode(
      { code: "const n = 10;\nawait bash(`sleep ${n}`);", cwd: "/workspace", boundary: BOUNDARY },
      DEFAULT_CONFIG,
    );
    expect(dynamic.ok).toBe(false);
    expect(dynamic.diagnostics[0]?.code).toBe("E104");

    const taggedDyn = evaluateCodemode(
      { code: "await Bun.$`echo ${x}`;", cwd: "/workspace", boundary: BOUNDARY },
      DEFAULT_CONFIG,
    );
    expect(taggedDyn.ok).toBe(false);
    expect(taggedDyn.diagnostics[0]?.code).toBe("E104");

    const strict = evaluateCodemode(
      { code: 'await bash("ls -la");', cwd: "/workspace", boundary: BOUNDARY },
      { ...DEFAULT_CONFIG, codemode: { forbidShell: true } },
    );
    expect(strict.ok).toBe(false);
    expect(strict.diagnostics[0]?.code).toBe("E105");
  });

  test("allows clean static codemode calls and typed waits", () => {
    const clean = evaluateCodemode(
      {
        code: 'await bash("rg -n foo src/");\nconst result = await waitForReady();',
        cwd: "/workspace",
        boundary: BOUNDARY,
      },
      DEFAULT_CONFIG,
    );
    expect(clean.ok).toBe(true);
  });
});
