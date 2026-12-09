import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DEFAULT_CONFIG } from "../src/core/config.ts";
import { evaluateCommand, evaluatePathWrite } from "../src/core/engine.ts";

const HAS_TDDMATHCHECK = Bun.which("tddmathcheck") !== null;
const TMP_BASE = process.env.TMPDIR ?? "/home/ebt/.cache/agy-tmp";
const ADOPT_DIR = path.join(TMP_BASE, `cm-mc-adopt-${Date.now()}`);

beforeAll(() => {
  if (!HAS_TDDMATHCHECK) return;
  mkdirSync(path.join(ADOPT_DIR, "src"), { recursive: true });
  mkdirSync(path.join(ADOPT_DIR, "test"), { recursive: true });
  writeFileSync(
    path.join(ADOPT_DIR, "package.json"),
    JSON.stringify({ name: "adopt-sample", version: "0.1.0", type: "module" }, null, 2),
  );
  writeFileSync(
    path.join(ADOPT_DIR, "src", "math.ts"),
    "export function add(a: number, b: number): number {\n  return a + b;\n}\n",
  );
  writeFileSync(
    path.join(ADOPT_DIR, "test", "math.test.ts"),
    'import { expect, test } from "bun:test";\nimport { add } from "../src/math.ts";\ntest("add", () => {\n  expect(add(1, 2)).toBe(3);\n});\n',
  );
  const adoptRes = Bun.spawnSync(
    ["tddmathcheck", "adopt", ADOPT_DIR, "--from", "bun", "--no-bin"],
    {
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  if (adoptRes.exitCode !== 0) {
    throw new Error(`tddmathcheck adopt failed: ${adoptRes.stderr.toString()}`);
  }
});

afterAll(() => {
  rmSync(ADOPT_DIR, { recursive: true, force: true });
});

describe("live tddmathcheck scope --json integration", () => {
  test("discovers .tddmc sidecar contracts, contract_globs, and evidence while allowing subjects", () => {
    if (!HAS_TDDMATHCHECK) return;

    const existingTestEdit = evaluateCommand(
      { command: "echo '// tamper' >> test/math.test.ts", cwd: ADOPT_DIR },
      DEFAULT_CONFIG,
    );
    expect(existingTestEdit.ok).toBe(false);
    expect(existingTestEdit.diagnostics[0]?.code).toBe("E302");

    const newTestViaGlob = evaluateCommand(
      { command: "echo '// bypass' > test/new.test.ts", cwd: ADOPT_DIR },
      DEFAULT_CONFIG,
    );
    expect(newTestViaGlob.ok).toBe(false);
    expect(newTestViaGlob.diagnostics[0]?.code).toBe("E302");

    const sidecarPolicyWrite = evaluatePathWrite(
      { filePath: ".tddmc/matrix.json", cwd: ADOPT_DIR },
      DEFAULT_CONFIG,
    );
    expect(sidecarPolicyWrite.ok).toBe(false);
    expect(sidecarPolicyWrite.diagnostics[0]?.code).toBe("E302");

    const evidenceWrite = evaluatePathWrite(
      { filePath: ".tddmc/run/evidence/unit/report.json", cwd: ADOPT_DIR },
      DEFAULT_CONFIG,
    );
    expect(evidenceWrite.ok).toBe(false);
    expect(evidenceWrite.diagnostics[0]?.code).toBe("E302");

    const subjectEdit = evaluateCommand(
      { command: "echo '// ok' >> src/math.ts", cwd: ADOPT_DIR },
      DEFAULT_CONFIG,
    );
    expect(subjectEdit.ok).toBe(true);

    const approveCmd = evaluateCommand(
      { command: "tddmathcheck approve local --reason test", cwd: ADOPT_DIR },
      DEFAULT_CONFIG,
    );
    expect(approveCmd.ok).toBe(false);
    expect(approveCmd.diagnostics[0]?.code).toBe("E303");
  });
});
