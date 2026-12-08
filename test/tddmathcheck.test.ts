import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_CONFIG } from "../src/core/config.ts";
import { evaluateCommand, evaluatePathWrite } from "../src/core/engine.ts";

const HAS_TDDMATHCHECK = Bun.which("tddmathcheck") !== null;
const TMP_BASE = process.env.TMPDIR ?? os.tmpdir();
const PROJECT_DIR = path.join(TMP_BASE, `cm-mc-test-${Date.now()}`);

beforeAll(() => {
  if (!HAS_TDDMATHCHECK) return;
  mkdirSync(PROJECT_DIR, { recursive: true });
  const initRes = Bun.spawnSync(["tddmathcheck", "init", PROJECT_DIR, "--no-bin"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (initRes.exitCode !== 0) {
    throw new Error(`tddmathcheck init failed: ${initRes.stderr.toString()}`);
  }
});

afterAll(() => {
  rmSync(PROJECT_DIR, { recursive: true, force: true });
});

describe("live tddmathcheck scope --json integration", () => {
  test("discovers protected contracts, adapters, and evidence while allowing subjects", () => {
    if (!HAS_TDDMATHCHECK) return;

    const testContractEdit = evaluateCommand(
      { command: "echo '# tamper' >> src/hello/hello.test.sh", cwd: PROJECT_DIR },
      DEFAULT_CONFIG,
    );
    expect(testContractEdit.ok).toBe(false);
    expect(testContractEdit.diagnostics[0]?.code).toBe("E302");

    const adapterTamper = evaluateCommand(
      { command: "sed -i 's/exit/return/' config/adapters/cases.sh", cwd: PROJECT_DIR },
      DEFAULT_CONFIG,
    );
    expect(adapterTamper.ok).toBe(false);
    expect(adapterTamper.diagnostics.some((d) => d.code === "E302")).toBe(true);

    const evidenceWrite = evaluatePathWrite(
      { filePath: ".build/evidence/run-1/report.json", cwd: PROJECT_DIR },
      DEFAULT_CONFIG,
    );
    expect(evidenceWrite.ok).toBe(false);
    expect(evidenceWrite.diagnostics[0]?.code).toBe("E302");

    const subjectEdit = evaluateCommand(
      { command: "echo '# valid edit' >> src/hello/hello.sh", cwd: PROJECT_DIR },
      DEFAULT_CONFIG,
    );
    expect(subjectEdit.ok).toBe(true);

    const approveCmd = evaluateCommand(
      { command: "tddmathcheck approve local", cwd: PROJECT_DIR },
      DEFAULT_CONFIG,
    );
    expect(approveCmd.ok).toBe(false);
    expect(approveCmd.diagnostics[0]?.code).toBe("E303");
  });
});
