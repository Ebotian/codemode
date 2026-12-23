import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import path from "node:path";
import * as readline from "node:readline";

export interface PiHookPolicy {
  readonly readonlyGlobs?: readonly string[];
  readonly tddmathcheck?: "off" | "auto";
  readonly readonlyExec?: string;
  readonly toolGate?: "soft" | "strict" | "off";
  readonly forbidShell?: boolean;
  readonly availableTools?: readonly string[];
  readonly exemptCodes?: readonly string[];
}

export interface PiHookRequest {
  readonly cwd: string;
  readonly toolName: string;
  readonly input: Record<string, unknown>;
  readonly parentToolCallId?: string;
  readonly policy: PiHookPolicy;
}

export type PiHookDecision =
  | { readonly decision: "allow"; readonly exemptCodes?: readonly string[] }
  | { readonly decision: "deny"; readonly reason: string };

const RPC_TIMEOUT_MS = 10_000;

function isExecutableFile(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK);
    return true;
  } catch (err) {
    void err;
    return false;
  }
}

export function resolveBinary(name: string, envVar: string): string | null {
  const fromEnv = process.env[envVar]?.trim();
  if (fromEnv !== undefined && fromEnv.length > 0 && isExecutableFile(fromEnv)) {
    return fromEnv;
  }
  const pathEnv = process.env.PATH ?? "";
  for (const dir of pathEnv.split(path.delimiter)) {
    if (dir.length === 0) continue;
    const cand = path.join(dir, name);
    if (isExecutableFile(cand)) {
      return cand;
    }
  }
  const usrLocal = path.join("/usr/local/bin", name);
  if (isExecutableFile(usrLocal)) {
    return usrLocal;
  }
  return null;
}

interface PendingCall {
  readonly resolve: (decision: PiHookDecision) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export class CmPiClient {
  private readonly cmPath: string | null;
  private proc: ChildProcessWithoutNullStreams | null = null;
  private rl: readline.Interface | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingCall>();

  constructor(cmPath?: string | null) {
    this.cmPath = cmPath !== undefined ? cmPath : resolveBinary("cm", "CM_BIN");
  }

  public get binaryPath(): string | null {
    return this.cmPath;
  }

  private flushPendingAllow(): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.resolve({ decision: "allow" });
    }
    this.pending.clear();
  }

  private handleLine(line: string): void {
    if (line.trim().length === 0) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (err) {
      void err;
      return;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return;
    }
    const obj = parsed as Record<string, unknown>;
    const id = typeof obj.id === "number" ? obj.id : null;
    if (id === null) return;
    const waiter = this.pending.get(id);
    if (waiter === undefined) return;
    this.pending.delete(id);
    clearTimeout(waiter.timer);

    if (obj.decision === "deny" && typeof obj.reason === "string" && obj.reason.length > 0) {
      waiter.resolve({ decision: "deny", reason: obj.reason });
      return;
    }
    const exemptCodes = Array.isArray(obj.exemptCodes)
      ? obj.exemptCodes.filter((c): c is string => c === "W203" || c === "W204")
      : undefined;
    waiter.resolve(
      exemptCodes !== undefined && exemptCodes.length > 0
        ? { decision: "allow", exemptCodes }
        : { decision: "allow" },
    );
  }

  private ensureRunning(): ChildProcessWithoutNullStreams | null {
    if (this.cmPath === null) return null;
    if (this.proc !== null && this.proc.exitCode === null && !this.proc.killed) {
      return this.proc;
    }
    const child = spawn(this.cmPath, ["hook", "pi", "--serve"], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.stderr.resume();
    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on("line", (line) => {
      this.handleLine(line);
    });
    child.stdin.on("error", (err) => {
      void err;
    });
    child.on("error", () => {
      this.cleanupProc(child);
    });
    child.on("exit", () => {
      this.cleanupProc(child);
    });
    this.proc = child;
    this.rl = rl;
    return child;
  }

  private cleanupProc(target: ChildProcessWithoutNullStreams): void {
    if (this.proc === target) {
      this.proc = null;
      this.rl?.close();
      this.rl = null;
      this.flushPendingAllow();
    }
  }

  public evaluate(req: PiHookRequest): Promise<PiHookDecision> {
    const child = this.ensureRunning();
    if (child === null) {
      return Promise.resolve({ decision: "allow" });
    }
    const id = this.nextId++;
    const payload = JSON.stringify({ id, ...req });

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ decision: "allow" });
      }, RPC_TIMEOUT_MS);

      this.pending.set(id, { resolve, timer });
      try {
        child.stdin.write(`${payload}\n`);
      } catch (err) {
        void err;
        this.pending.delete(id);
        clearTimeout(timer);
        resolve({ decision: "allow" });
      }
    });
  }

  public close(): void {
    const child = this.proc;
    this.proc = null;
    this.rl?.close();
    this.rl = null;
    this.flushPendingAllow();
    if (child !== null) {
      try {
        child.stdin.end();
      } catch (err) {
        void err;
      }
      if (child.exitCode === null && !child.killed) {
        child.kill();
      }
    }
  }
}
