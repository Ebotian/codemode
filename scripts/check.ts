import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT_DIR = path.resolve(import.meta.dir, "..");

interface StepSpec {
  readonly label: string;
  readonly argv: readonly string[];
  readonly cwd?: string;
  readonly capture?: boolean;
}

function runCommand(spec: StepSpec): {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
} {
  process.stdout.write(`[check] ${spec.label}\n`);
  const res = Bun.spawnSync([...spec.argv], {
    cwd: spec.cwd ?? ROOT_DIR,
    stdin: "ignore",
    stdout: spec.capture ? "pipe" : "inherit",
    stderr: spec.capture ? "pipe" : "inherit",
  });
  return {
    status: res.exitCode,
    stdout: spec.capture && res.stdout !== undefined ? res.stdout.toString() : "",
    stderr: spec.capture && res.stderr !== undefined ? res.stderr.toString() : "",
  };
}

function fail(message: string): never {
  process.stderr.write(`check: error: ${message}\n`);
  process.exit(1);
}

function readPackageVersion(): string {
  const pkgPath = path.join(ROOT_DIR, "package.json");
  const parsed: unknown = JSON.parse(readFileSync(pkgPath, "utf8"));
  if (typeof parsed !== "object" || parsed === null) {
    fail("package.json must be a JSON object");
  }
  const rec = parsed as Record<string, unknown>;
  if (typeof rec.version !== "string" || rec.version.length === 0) {
    fail("package.json missing valid string version");
  }
  return rec.version;
}

function verifyBinaryVersion(binName: string, binPath: string, expectedVersion: string): void {
  const res = runCommand({
    label: `${binName} --version matches ${expectedVersion}`,
    argv: [binPath, "--version"],
    capture: true,
  });
  if (res.status !== 0) {
    fail(`${binName} --version failed (exit ${res.status}): ${res.stderr.trim()}`);
  }
  const expectedPrefix = `${binName} ${expectedVersion}\n`;
  if (!res.stdout.startsWith(expectedPrefix)) {
    fail(
      `${binName} --version mismatch: expected prefix ${JSON.stringify(expectedPrefix)}, got ${JSON.stringify(res.stdout)}`,
    );
  }
}

function main(): number {
  const args = new Set(process.argv.slice(2));
  if (args.has("-h") || args.has("--help")) {
    process.stdout.write("Usage: bun run scripts/check.ts [--staged] [--skip-actionlint]\n");
    return 0;
  }

  const runStagedGitleaks = args.has("--staged");
  const skipActionlint = args.has("--skip-actionlint");
  const outsideDir =
    process.env.TMPDIR && existsSync(process.env.TMPDIR) ? process.env.TMPDIR : os.tmpdir();

  const steps: readonly StepSpec[] = [
    { label: "typecheck (tsc --noEmit)", argv: ["bun", "run", "typecheck"] },
    { label: "format & lint (biome check src test scripts)", argv: ["bun", "run", "lint:biome"] },
    {
      label: "format & lint tests and Pi extension (biome check tests integrations/pi/codemode)",
      argv: ["bunx", "biome", "check", "tests", "integrations/pi/codemode"],
    },
    { label: "build binaries (dist/cm + dist/cm-pty)", argv: ["bun", "run", "build"] },
    { label: "cm --selftest", argv: [path.join(ROOT_DIR, "dist/cm"), "--selftest"] },
    {
      label: "cm --selftest (outside repo)",
      argv: [path.join(ROOT_DIR, "dist/cm"), "--selftest"],
      cwd: outsideDir,
    },
    { label: "cm-pty --selftest", argv: [path.join(ROOT_DIR, "dist/cm-pty"), "--selftest"] },
    {
      label: "self-host strict lint (cm lint src test scripts --strict)",
      argv: [path.join(ROOT_DIR, "dist/cm"), "lint", "src", "test", "scripts", "--strict"],
    },
    {
      label: "Tests & Pi extension strict lint (cm lint tests integrations/pi/codemode --strict)",
      argv: [
        path.join(ROOT_DIR, "dist/cm"),
        "lint",
        "tests",
        "integrations/pi/codemode",
        "--strict",
      ],
    },
    {
      label: "Z3 formal proofs (14 SMT-LIB2 files, 40 unsat queries)",
      argv: [
        "bun",
        "-e",
        [
          "const proofs = [",
          '  ["scripts/verify/pi/fv/ts-erasure-invariants.smt2", "3"],',
          '  ["scripts/verify/pi/fv/ts-wrapper-coords.smt2", "2"],',
          '  ["scripts/verify/pi/fv/disjoint-patch-splice.smt2", "3"],',
          '  ["scripts/verify/pi/fv/veto-lattice-non-escape.smt2", "2"],',
          '  ["scripts/verify/pi/fv/topology-dag-bounds.smt2", "2"],',
          '  ["scripts/verify/pi/fv/replay-partition-and-pipefail.smt2", "3"],',
          '  ["scripts/verify/interaction/fv/base-dominance.smt2", "5"],',
          '  ["scripts/verify/interaction/fv/oracle-partition.smt2", "3"],',
          '  ["scripts/verify/interaction/fv/codec-frame.smt2", "3"],',
          '  ["scripts/verify/interaction/fv/focus-subset.smt2", "2"],',
          '  ["scripts/verify/interaction/fv/watch-fsm.smt2", "3"],',
          '  ["scripts/verify/interaction/fv/ops-a1-a5-a6.smt2", "4"],',
          '  ["scripts/verify/interaction/fv/switch-cert.smt2", "3"],',
          '  ["scripts/verify/interaction/fv/host-isolation.smt2", "2"],',
          "];",
          "for (const [f, q] of proofs) {",
          '  const r = Bun.spawnSync(["bun", "run", "scripts/verify/pi/fv-z3.ts", f, "--expect-unsat", q], { stdout: "inherit", stderr: "inherit" });',
          "  if (r.exitCode !== 0) process.exit(r.exitCode);",
          "}",
        ].join("\n"),
      ],
    },
    {
      label: "interaction L5 oracle self-verify",
      argv: ["bun", "scripts/verify/interaction/oracle.ts", "--self-verify"],
    },
    {
      label: "interaction 17-module Dual-DAG drift check",
      argv: ["bun", "scripts/verify/interaction/drift-check.ts"],
    },
    { label: "unit & integration tests (bun test)", argv: ["bun", "test"] },
    {
      label: "declaration & fix verbatim parity (bun run scripts/verify/declarations/run.ts)",
      argv: ["bun", "run", "scripts/verify/declarations/run.ts"],
    },
  ];

  for (const step of steps) {
    const res = runCommand(step);
    if (res.status !== 0) {
      fail(`${step.label} exited with code ${res.status}`);
    }
  }

  const version = readPackageVersion();
  verifyBinaryVersion("cm", path.join(ROOT_DIR, "dist/cm"), version);
  verifyBinaryVersion("cm-pty", path.join(ROOT_DIR, "dist/cm-pty"), version);

  const workflowsDir = path.join(ROOT_DIR, ".github/workflows");
  if (!skipActionlint && existsSync(workflowsDir) && Bun.which("actionlint") !== null) {
    const res = runCommand({ label: "actionlint (.github/workflows)", argv: ["actionlint"] });
    if (res.status !== 0) {
      fail(`actionlint exited with code ${res.status}`);
    }
  }

  if (runStagedGitleaks && Bun.which("gitleaks") !== null) {
    const res = runCommand({
      label: "gitleaks protect --staged --no-banner",
      argv: ["gitleaks", "protect", "--staged", "--no-banner"],
    });
    if (res.status !== 0) {
      fail(`gitleaks protect --staged exited with code ${res.status}`);
    }
  }

  process.stdout.write(`check: ok (version ${version})\n`);
  return 0;
}

process.exit(main());
