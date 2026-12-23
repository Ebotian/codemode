import { createHash } from "node:crypto";
import {
  cpSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
} from "node:fs";
import net from "node:net";
import path from "node:path";
import { resolveTmpBase } from "./env.ts";

const SCRATCH_BASE = resolveTmpBase();
const PTY_EOF_SENTINEL = "\x1eCM_PTY_END_7F9A\x1e";
const PTY_EOF_SENTINEL_BYTES = new TextEncoder().encode(PTY_EOF_SENTINEL);

export interface SandboxTreeEntry {
  readonly relPath: string;
  readonly kind: "file" | "dir" | "symlink" | "other";
  readonly mode: number;
  readonly nlink: number;
  readonly readlink: string;
  readonly size: number;
  readonly sha256: string;
}

export interface TransportExecResult {
  readonly exitCode: number;
  readonly stdout: Uint8Array;
  readonly stderr: Uint8Array;
}

export interface CapabilityPreflightResult {
  readonly ok: boolean;
  readonly unixSocket: boolean;
  readonly pipe: boolean;
  readonly pty: boolean;
  readonly reason?: string;
}

function sha256Bytes(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export function snapshotSandboxTreeImpl(rootDir: string): SandboxTreeEntry[] {
  const entries: SandboxTreeEntry[] = [];
  const walk = (dir: string): void => {
    const names = readdirSync(dir).sort();
    for (const name of names) {
      const full = path.join(dir, name);
      const relPath = path.relative(rootDir, full);
      const lst = lstatSync(full);
      if (lst.isDirectory()) {
        entries.push({
          relPath,
          kind: "dir",
          mode: lst.mode & 0o7777,
          nlink: lst.nlink,
          readlink: "",
          size: 0,
          sha256: "",
        });
        walk(full);
      } else if (lst.isSymbolicLink()) {
        entries.push({
          relPath,
          kind: "symlink",
          mode: lst.mode & 0o7777,
          nlink: lst.nlink,
          readlink: readlinkSync(full),
          size: 0,
          sha256: "",
        });
      } else if (lst.isFile()) {
        const bytes = readFileSync(full);
        entries.push({
          relPath,
          kind: "file",
          mode: lst.mode & 0o7777,
          nlink: lst.nlink,
          readlink: "",
          size: bytes.byteLength,
          sha256: sha256Bytes(bytes),
        });
      } else {
        entries.push({
          relPath,
          kind: "other",
          mode: lst.mode & 0o7777,
          nlink: lst.nlink,
          readlink: "",
          size: 0,
          sha256: "",
        });
      }
    }
  };
  walk(rootDir);
  entries.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
  return entries;
}

export async function runHostCapabilityPreflight(): Promise<CapabilityPreflightResult> {
  // 1. Subprocess pipe
  let pipe = false;
  try {
    const p = Bun.spawnSync(["/bin/bash", "-c", "printf ok"], { stdout: "pipe", stderr: "pipe" });
    pipe = p.exitCode === 0 && p.stdout.toString("utf8") === "ok";
  } catch (err) {
    void err;
  }

  // 2. AF_UNIX socket bind
  let unixSocket = false;
  const sockDir = mkdtempSync(path.join(SCRATCH_BASE, "cap-sock-"));
  const sockPath = path.join(sockDir, "t.sock");
  try {
    unixSocket = await new Promise<boolean>((resolve) => {
      const srv = net.createServer();
      srv.on("error", () => resolve(false));
      srv.listen(sockPath, () => {
        srv.close(() => resolve(true));
      });
    });
  } finally {
    rmSync(sockDir, { recursive: true, force: true });
  }

  // 3. Bun.Terminal PTY with verified separate stderr capture
  let pty = false;
  try {
    const sep = await runPtyCommand("printf 'OUT\\n'; printf 'ERR\\n' >&2", SCRATCH_BASE, {
      LC_ALL: "C.UTF-8",
    });
    const outText = Buffer.from(sep.stdout).toString("utf8");
    const errText = Buffer.from(sep.stderr).toString("utf8");
    pty =
      sep.exitCode === 0 &&
      outText.includes("OUT") &&
      !outText.includes("ERR") &&
      errText === "ERR\n";
  } catch (err) {
    void err;
  }

  if (!pipe || !unixSocket || !pty) {
    return {
      ok: false,
      unixSocket,
      pipe,
      pty,
      reason: `ENV_CAPABILITY_BLOCKED (pipe=${pipe}, unixSocket=${unixSocket}, pty=${pty})`,
    };
  }
  return { ok: true, unixSocket, pipe, pty };
}

export function runPipeCommand(
  cmd: string,
  cwd: string,
  env: Record<string, string>,
): TransportExecResult {
  const proc = Bun.spawnSync(["/bin/bash", "-c", cmd], {
    cwd,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    exitCode: proc.exitCode,
    stdout: new Uint8Array(proc.stdout),
    stderr: new Uint8Array(proc.stderr),
  };
}

function stripSentinel(raw: Uint8Array): Uint8Array {
  const buf = Buffer.from(raw);
  const idx = buf.lastIndexOf(PTY_EOF_SENTINEL_BYTES);
  if (idx < 0) return raw;
  return new Uint8Array(buf.subarray(0, idx));
}

export async function runPtyCommand(
  cmd: string,
  cwd: string,
  env: Record<string, string>,
): Promise<TransportExecResult> {
  const errDir = mkdtempSync(path.join(SCRATCH_BASE, "pty-err-"));
  const errFile = path.join(errDir, "stderr.bin");
  const outChunks: Uint8Array[] = [];
  let tail = "";
  let resolved = false;
  let resolveDone!: () => void;
  const doneP = new Promise<void>((r) => {
    resolveDone = r;
  });
  const markDone = (): void => {
    if (!resolved) {
      resolved = true;
      resolveDone();
    }
  };
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const term = new Bun.Terminal({
    cols: 120,
    rows: 40,
    data: (_t, data) => {
      const copy = new Uint8Array(data);
      outChunks.push(copy);
      tail = `${tail}${decoder.decode(copy, { stream: true })}`.slice(-128);
      if (tail.includes(PTY_EOF_SENTINEL)) markDone();
    },
    exit: () => {
      markDone();
    },
  });
  try {
    const proc = Bun.spawn(
      [
        "/bin/bash",
        "-c",
        '/bin/bash -c "$1" 2>"$2"; __cm_ec=$?; printf "%s" "$3"; exit "$__cm_ec"',
        "--",
        cmd,
        errFile,
        PTY_EOF_SENTINEL,
      ],
      {
        cwd,
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin", TERM: "xterm-256color", ...env },
        terminal: term,
        detached: true,
      },
    );
    const [exitCode] = await Promise.all([proc.exited, doneP]);
    term.close();
    const rawOut = new Uint8Array(Buffer.concat(outChunks));
    let errBytes: Uint8Array = new Uint8Array(0);
    try {
      errBytes = new Uint8Array(readFileSync(errFile));
    } catch (err) {
      void err;
    }
    return {
      exitCode,
      stdout: stripSentinel(rawOut),
      stderr: errBytes,
    };
  } finally {
    if (!term.closed) term.close();
    rmSync(errDir, { recursive: true, force: true });
  }
}

export function cloneSandbox(srcDir: string, prefix: string): string {
  const dst = mkdtempSync(path.join(SCRATCH_BASE, prefix));
  cpSync(srcDir, dst, { recursive: true, preserveTimestamps: false });
  return dst;
}

export function sameTree(a: readonly SandboxTreeEntry[], b: readonly SandboxTreeEntry[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x === undefined ||
      y === undefined ||
      x.relPath !== y.relPath ||
      x.kind !== y.kind ||
      x.mode !== y.mode ||
      x.nlink !== y.nlink ||
      x.readlink !== y.readlink ||
      x.size !== y.size ||
      x.sha256 !== y.sha256
    ) {
      return false;
    }
  }
  return true;
}

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function checkBinaryExists(bin: string): boolean {
  if (bin.includes("/")) {
    try {
      return statSync(bin).isFile();
    } catch (err) {
      void err;
      return false;
    }
  }
  return Bun.which(bin) !== null;
}

export function verifyBashRawArgvOracleImpl(
  rawFixtureCmd: string,
  expectedArgv: readonly string[],
): { readonly ok: boolean; readonly actual: readonly string[]; readonly reason?: string } {
  // Exact 2-line Bash raw-lexeme argv oracle for pre-audited operator-free static fixtures ONLY
  const script = `set -- ${rawFixtureCmd}\n(( $# > 0 )) && printf '%s\\0' "$@"`;
  const proc = Bun.spawnSync(["/bin/bash", "-c", script], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    return {
      ok: false,
      actual: [],
      reason: `bash oracle exited ${proc.exitCode}: ${proc.stderr.toString("utf8")}`,
    };
  }
  const rawOut = proc.stdout.toString("utf8");
  const parts = rawOut.endsWith("\0") ? rawOut.slice(0, -1).split("\0") : rawOut.split("\0");
  const actual = rawOut.length === 0 ? [] : parts;
  if (actual.length !== expectedArgv.length || actual.some((a, i) => a !== expectedArgv[i])) {
    return {
      ok: false,
      actual,
      reason: `argv mismatch: expected ${JSON.stringify(expectedArgv)}, got ${JSON.stringify(actual)}`,
    };
  }
  return { ok: true, actual };
}
