import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BoundaryContext } from "../src/core/boundary.ts";
import type { DiagnosticCode } from "../src/core/codes.ts";
import { type CmConfig, DEFAULT_CONFIG } from "../src/core/config.ts";
import { evaluateCommand } from "../src/core/engine.ts";

const BOUNDARY: BoundaryContext = {
  rootDir: "/workspace",
  configGlobs: ["tests/**", "contracts/*.json"],
  tddMathcheckRoot: "/workspace",
  tddMathcheckReadonlyFiles: new Set(["src/hello/hello.test.sh", "config/matrix.json"]),
  tddMathcheckDirPrefixes: [".build/evidence"],
  tddMathcheckContractGlobs: [],
};

const TEMP_DIRS: string[] = [];

function makeTempProject(files: Record<string, string>): string {
  const tmpBase = process.env.TMPDIR ?? os.tmpdir();
  const dir = path.join(tmpBase, `cm-pair-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(dir, { recursive: true });
  TEMP_DIRS.push(dir);
  for (const [rel, body] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, body, "utf8");
  }
  return dir;
}

afterAll(() => {
  for (const d of TEMP_DIRS) {
    rmSync(d, { recursive: true, force: true });
  }
});

function expectPair(
  badCmd: string,
  goodCmd: string,
  code: DiagnosticCode,
  config: CmConfig = DEFAULT_CONFIG,
  cwd = "/workspace",
): void {
  const bad = evaluateCommand({ command: badCmd, cwd, boundary: BOUNDARY }, config);
  expect(bad.diagnostics.some((d) => d.code === code)).toBe(true);
  const good = evaluateCommand({ command: goodCmd, cwd, boundary: BOUNDARY }, config);
  expect(good.diagnostics.some((d) => d.code === code)).toBe(false);
}

describe("single-variable positive/negative pairs for shell rules", () => {
  test("E004: malformed syntax vs valid syntax", () => {
    expectPair('echo "unterminated', 'echo "terminated"', "E004");
  });

  test("E101: sleep and polling loop vs direct readiness check", () => {
    expectPair("for i in 1 2; do sleep 5; done", "for i in 1 2; do echo $i; done", "E101");
  });

  test("E102: --no-verify and --force vs clean commit and --force-with-lease", () => {
    expectPair("git commit --no-verify -m fix", "git commit -m fix", "E102");
    expectPair("git push --force origin main", "git push --force-with-lease origin main", "E102");
  });

  test("E103: destructive rm/reset/clean vs targeted safe actions", () => {
    expectPair("rm -rf .", "rm -rf dist/tmp-artifact", "E103");
    expectPair("git reset --hard HEAD", "git status", "E103");
    expectPair("git clean -fdx", "git clean -n", "E103");
  });

  test("E106: pipefail masking on fallible producer vs pipefail or ls", () => {
    expectPair(
      "g++ -O3 pt.cpp -o pt 2>&1 | head -20 && echo BUILD_OK",
      "set -o pipefail; g++ -O3 pt.cpp -o pt 2>&1 | head -20 && echo BUILD_OK",
      "E106",
    );
    const benign = evaluateCommand(
      { command: "ls -la | head -20", cwd: "/workspace", boundary: BOUNDARY },
      DEFAULT_CONFIG,
    );
    expect(benign.ok).toBe(true);
    expect(benign.diagnostics.length).toBe(0);
  });

  test("E201: dormant without uv.lock, active with uv.lock and AST rewrite", () => {
    const plainDir = makeTempProject({ "main.py": "print(1)\n" });
    const dormant = evaluateCommand(
      { command: "pip install numpy", cwd: plainDir, boundary: BOUNDARY },
      DEFAULT_CONFIG,
    );
    expect(dormant.ok).toBe(true);

    const uvDir = makeTempProject({ "uv.lock": "version = 1\n" });
    const bad = evaluateCommand(
      { command: "pip install httpx pydantic", cwd: uvDir, boundary: BOUNDARY },
      DEFAULT_CONFIG,
    );
    expect(bad.ok).toBe(false);
    expect(bad.diagnostics[0]?.code).toBe("E201");
    expect(bad.diagnostics[0]?.fix).toBe("uv add httpx pydantic");

    const good = evaluateCommand(
      { command: "uv add httpx pydantic", cwd: uvDir, boundary: BOUNDARY },
      DEFAULT_CONFIG,
    );
    expect(good.ok).toBe(true);
  });

  test("E202: dormant without bun.lock, active with bun.lock and AST rewrite", () => {
    const plainDir = makeTempProject({ "index.js": "console.log(1)\n" });
    const dormant = evaluateCommand(
      { command: "npm test", cwd: plainDir, boundary: BOUNDARY },
      DEFAULT_CONFIG,
    );
    expect(dormant.ok).toBe(true);

    const bunDir = makeTempProject({ "bun.lock": "{}\n" });
    const bad = evaluateCommand(
      { command: "npx biome check src", cwd: bunDir, boundary: BOUNDARY },
      DEFAULT_CONFIG,
    );
    expect(bad.ok).toBe(false);
    expect(bad.diagnostics[0]?.code).toBe("E202");
    expect(bad.diagnostics[0]?.fix).toBe("bunx biome check src");

    const good = evaluateCommand(
      { command: "bunx biome check src", cwd: bunDir, boundary: BOUNDARY },
      DEFAULT_CONFIG,
    );
    expect(good.ok).toBe(true);
  });

  test("W203: grep/find/sed emit warning vs rg/fd/sd", () => {
    expectPair("grep -rn foo src/", "rg -n foo src/", "W203");
    const warnOnly = evaluateCommand(
      { command: "grep -rn foo src/", cwd: "/workspace", boundary: BOUNDARY },
      DEFAULT_CONFIG,
    );
    expect(warnOnly.ok).toBe(true);
    expect(warnOnly.warnCount).toBe(1);
  });

  test("E301/E302: redirects, sed -i, and cd-tracked writes vs subject edits", () => {
    expectPair("echo '{}' > cm.config.json", "echo '{}' > out.json", "E301");
    expectPair(
      "cd src/hello && cat > hello.test.sh <<'EOF'\nexit 0\nEOF",
      "cd src/hello && cat > hello.sh <<'EOF'\necho hi\nEOF",
      "E302",
    );
    expectPair("sed -i 's/a/b/' tests/a.test.ts", "sed -i 's/a/b/' src/app.ts", "E302");
  });

  test("E303: tddmathcheck approve vs gate", () => {
    expectPair("tddmathcheck -C . approve local", "tddmathcheck -C . gate local", "E303");
  });
});
