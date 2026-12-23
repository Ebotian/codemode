import { accessSync, constants, existsSync, readFileSync } from "node:fs";

export type FvZ3FailureReason =
  | "INVALID_ARGS"
  | "MISSING_FILE"
  | "MISSING_Z3"
  | "ZERO_QUERIES"
  | "QUERY_COUNT_MISMATCH"
  | "Z3_NONZERO_EXIT"
  | "Z3_STDERR_ERROR"
  | "LINE_COUNT_MISMATCH"
  | "SOLVER_SAT"
  | "SOLVER_UNKNOWN"
  | "UNEXPECTED_STDOUT";

export interface FvZ3Result {
  readonly ok: boolean;
  readonly filePath: string;
  readonly expectedUnsat: number;
  readonly lexedQueries: number;
  readonly outputs: readonly string[];
  readonly exitCode: number;
  readonly reason?: FvZ3FailureReason;
  readonly detail?: string;
}

export interface FvZ3Options {
  readonly z3Bin?: string;
}

const DEFAULT_Z3_BIN = process.env.CM_Z3_BIN?.trim() || Bun.which("z3") || "/usr/bin/z3";

function isExecutable(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK);
    return true;
  } catch (err) {
    void err;
    return false;
  }
}

export function countSmtCheckSatQueries(source: string): number {
  let count = 0;
  let depth = 0;
  let i = 0;
  const n = source.length;
  const skipTrivia = (pos: number): number => {
    let p = pos;
    while (p < n) {
      const ch = source[p] ?? "";
      if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
        p++;
        continue;
      }
      if (ch === ";") {
        while (p < n && source[p] !== "\n") p++;
        continue;
      }
      break;
    }
    return p;
  };
  const readSimpleAtom = (pos: number): { readonly text: string; readonly end: number } => {
    let p = pos;
    while (p < n) {
      const ch = source[p] ?? "";
      if (
        ch === " " ||
        ch === "\t" ||
        ch === "\r" ||
        ch === "\n" ||
        ch === "(" ||
        ch === ")" ||
        ch === ";" ||
        ch === '"' ||
        ch === "|"
      ) {
        break;
      }
      p++;
    }
    return { text: source.slice(pos, p), end: p };
  };

  while (i < n) {
    const ch = source[i] ?? "";
    if (ch === ";") {
      while (i < n && source[i] !== "\n") i++;
      continue;
    }
    if (ch === '"') {
      i++;
      while (i < n) {
        if (source[i] === '"') {
          if (source[i + 1] === '"') {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === "|") {
      i++;
      while (i < n && source[i] !== "|") i++;
      if (i < n) i++;
      continue;
    }
    if (ch === "(") {
      if (depth === 0) {
        const afterOpen = skipTrivia(i + 1);
        const atom = readSimpleAtom(afterOpen);
        if (atom.text === "check-sat") {
          const afterAtom = skipTrivia(atom.end);
          if (source[afterAtom] === ")") {
            count++;
          }
        }
      }
      depth++;
      i++;
      continue;
    }
    if (ch === ")") {
      if (depth > 0) depth--;
      i++;
      continue;
    }
    i++;
  }
  return count;
}

export function parseZ3CheckSatOutputs(stdout: string): readonly string[] {
  const normalized = stdout.replace(/\r\n/g, "\n").replace(/\n+$/, "");
  if (normalized.length === 0) return [];
  return normalized.split("\n");
}

function classifyNonUnsatLine(line: string): FvZ3FailureReason {
  if (line === "sat") return "SOLVER_SAT";
  if (line === "unknown") return "SOLVER_UNKNOWN";
  return "UNEXPECTED_STDOUT";
}

export function verifyZ3UnsatProof(
  filePath: string,
  expectedUnsat: number,
  opts?: FvZ3Options,
): FvZ3Result {
  if (!Number.isInteger(expectedUnsat) || expectedUnsat < 1) {
    return {
      ok: false,
      filePath,
      expectedUnsat,
      lexedQueries: 0,
      outputs: [],
      exitCode: -1,
      reason: "INVALID_ARGS",
      detail: `expectedUnsat must be an integer >= 1, got ${expectedUnsat}`,
    };
  }
  if (!existsSync(filePath)) {
    return {
      ok: false,
      filePath,
      expectedUnsat,
      lexedQueries: 0,
      outputs: [],
      exitCode: -1,
      reason: "MISSING_FILE",
      detail: `SMT-LIB2 file not found: ${filePath}`,
    };
  }
  const source = readFileSync(filePath, "utf8");
  const lexedQueries = countSmtCheckSatQueries(source);
  if (lexedQueries < 1) {
    return {
      ok: false,
      filePath,
      expectedUnsat,
      lexedQueries,
      outputs: [],
      exitCode: -1,
      reason: "ZERO_QUERIES",
      detail: "file contains 0 top-level (check-sat) queries",
    };
  }
  if (lexedQueries !== expectedUnsat) {
    return {
      ok: false,
      filePath,
      expectedUnsat,
      lexedQueries,
      outputs: [],
      exitCode: -1,
      reason: "QUERY_COUNT_MISMATCH",
      detail: `expected ${expectedUnsat} (check-sat) queries, lexed ${lexedQueries}`,
    };
  }

  const z3Bin = opts?.z3Bin ?? DEFAULT_Z3_BIN;
  if (!isExecutable(z3Bin)) {
    return {
      ok: false,
      filePath,
      expectedUnsat,
      lexedQueries,
      outputs: [],
      exitCode: -1,
      reason: "MISSING_Z3",
      detail: `z3 binary missing or not executable: ${z3Bin}`,
    };
  }

  const proc = Bun.spawnSync([z3Bin, "-smt2", filePath], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = proc.stdout.toString("utf8");
  const stderr = proc.stderr.toString("utf8");
  const outputs = parseZ3CheckSatOutputs(stdout);

  if (proc.exitCode !== 0) {
    return {
      ok: false,
      filePath,
      expectedUnsat,
      lexedQueries,
      outputs,
      exitCode: proc.exitCode,
      reason: stderr.trim().length > 0 ? "Z3_STDERR_ERROR" : "Z3_NONZERO_EXIT",
      detail: (stderr.trim() || stdout.trim() || `exit ${proc.exitCode}`).slice(0, 240),
    };
  }
  if (stderr.trim().length > 0) {
    return {
      ok: false,
      filePath,
      expectedUnsat,
      lexedQueries,
      outputs,
      exitCode: proc.exitCode,
      reason: "Z3_STDERR_ERROR",
      detail: stderr.trim().slice(0, 240),
    };
  }
  if (outputs.length !== expectedUnsat) {
    const firstBad = outputs.find((line) => line !== "unsat");
    return {
      ok: false,
      filePath,
      expectedUnsat,
      lexedQueries,
      outputs,
      exitCode: proc.exitCode,
      reason:
        firstBad !== undefined && outputs.length > expectedUnsat
          ? "UNEXPECTED_STDOUT"
          : "LINE_COUNT_MISMATCH",
      detail: `expected ${expectedUnsat} stdout line(s), got ${outputs.length}`,
    };
  }
  for (let idx = 0; idx < outputs.length; idx++) {
    const line = outputs[idx] ?? "";
    if (line !== "unsat") {
      return {
        ok: false,
        filePath,
        expectedUnsat,
        lexedQueries,
        outputs,
        exitCode: proc.exitCode,
        reason: classifyNonUnsatLine(line),
        detail: `query #${idx + 1} returned '${line}' instead of 'unsat'`,
      };
    }
  }
  return {
    ok: true,
    filePath,
    expectedUnsat,
    lexedQueries,
    outputs,
    exitCode: 0,
  };
}

export function runFvZ3Cli(argv: readonly string[] = process.argv.slice(2)): number {
  let filePath = "";
  let expectedRaw = "";
  let z3Bin: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--expect-unsat") {
      expectedRaw = argv[i + 1] ?? "";
      i++;
      continue;
    }
    if (arg === "--z3") {
      z3Bin = argv[i + 1] ?? "";
      i++;
      continue;
    }
    if (arg === "-h" || arg === "--help") {
      process.stdout.write("Usage: fv-z3.ts <file.smt2> --expect-unsat <Q> [--z3 <path>]\n");
      return 0;
    }
    if (filePath.length === 0 && !arg.startsWith("-")) {
      filePath = arg;
      continue;
    }
    process.stderr.write(`${JSON.stringify({ ok: false, reason: "INVALID_ARGS", arg })}\n`);
    return 2;
  }

  const expectedUnsat = /^\d+$/.test(expectedRaw) ? Number.parseInt(expectedRaw, 10) : -1;
  if (filePath.length === 0 || expectedUnsat < 1) {
    process.stderr.write(
      `${JSON.stringify({ ok: false, reason: "INVALID_ARGS", detail: "need <file.smt2> --expect-unsat <Q>=1+" })}\n`,
    );
    return 2;
  }

  const result = verifyZ3UnsatProof(
    filePath,
    expectedUnsat,
    z3Bin !== undefined ? { z3Bin } : undefined,
  );
  const stream = result.ok ? process.stdout : process.stderr;
  stream.write(`${JSON.stringify(result)}\n`);
  return result.ok ? 0 : 1;
}

if (import.meta.main) {
  process.exit(runFvZ3Cli());
}
