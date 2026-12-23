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
  readonly autofix?: "on" | "off";
  readonly availableTools?: readonly string[];
  readonly exemptCodes?: readonly string[];
}

export interface PiHookFixRecord {
  readonly code: "E106" | "W203" | "TS_ERASE";
  readonly startOffset: number;
  readonly endOffset: number;
  readonly before: string;
  readonly after: string;
}

export interface PiHookRewrite {
  readonly key: string;
  readonly value: string;
  readonly fixes: readonly PiHookFixRecord[];
}

export interface PiHookRequest {
  readonly cwd: string;
  readonly toolName: string;
  readonly input: Record<string, unknown>;
  readonly parentToolCallId?: string;
  readonly policy: PiHookPolicy;
}

export type PiHookDecision =
  | {
      readonly decision: "allow";
      readonly exemptCodes?: readonly string[];
      readonly rewrite?: PiHookRewrite;
    }
  | { readonly decision: "deny"; readonly reason: string };

interface PendingCall {
  readonly resolve: (decision: PiHookDecision) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

interface ChildSession {
  readonly proc: ChildProcessWithoutNullStreams;
  readonly rl: readline.Interface;
  readonly pending: Map<number, PendingCall>;
  readonly seenIds: Set<number>;
  closed: boolean;
}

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
    if (isExecutableFile(cand)) return cand;
  }
  const usrLocal = path.join("/usr/local/bin", name);
  if (isExecutableFile(usrLocal)) return usrLocal;
  return null;
}

export function makeClientErrorDecision(reason: string): PiHookDecision {
  return {
    decision: "deny",
    reason: JSON.stringify({
      blocked: true,
      code: "HOOK_INTERNAL",
      reason: reason.slice(0, 240),
    }),
  };
}

function isValidRewrite(raw: unknown): raw is PiHookRewrite {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.key !== "string" || obj.key.length === 0) return false;
  if (typeof obj.value !== "string") return false;
  if (!Array.isArray(obj.fixes) || obj.fixes.length === 0) return false;
  for (const f of obj.fixes) {
    if (typeof f !== "object" || f === null || Array.isArray(f)) return false;
    const rec = f as Record<string, unknown>;
    if (rec.code !== "E106" && rec.code !== "W203" && rec.code !== "TS_ERASE") return false;
    if (typeof rec.startOffset !== "number" || typeof rec.endOffset !== "number") return false;
    if (typeof rec.before !== "string" || typeof rec.after !== "string") return false;
  }
  return true;
}

export function parseWireDecision(
  line: string,
):
  | { readonly ok: true; readonly id: number; readonly decision: PiHookDecision }
  | { readonly ok: false; readonly reason: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch (err) {
    void err;
    return { ok: false, reason: "malformed JSON response from hook server" };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: "hook server response is not a JSON object" };
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.id !== "number" || !Number.isFinite(obj.id)) {
    return { ok: false, reason: "hook server response missing numeric id" };
  }
  if (obj.decision === "deny") {
    if (typeof obj.reason !== "string" || obj.reason.length === 0) {
      return { ok: false, reason: "deny response missing non-empty reason" };
    }
    return { ok: true, id: obj.id, decision: { decision: "deny", reason: obj.reason } };
  }
  if (obj.decision === "allow") {
    const exemptCodes = Array.isArray(obj.exemptCodes)
      ? obj.exemptCodes.filter((c): c is string => c === "W203" || c === "W204")
      : undefined;
    if (obj.rewrite !== undefined && !isValidRewrite(obj.rewrite)) {
      return { ok: false, reason: "allow response has invalid rewrite schema" };
    }
    const rewrite = obj.rewrite !== undefined ? (obj.rewrite as PiHookRewrite) : undefined;
    return {
      ok: true,
      id: obj.id,
      decision: {
        decision: "allow",
        ...(exemptCodes !== undefined && exemptCodes.length > 0 ? { exemptCodes } : {}),
        ...(rewrite !== undefined ? { rewrite } : {}),
      },
    };
  }
  return { ok: false, reason: `invalid hook decision: ${String(obj.decision)}` };
}

export function flushPendingDeny(pending: Map<number, PendingCall>, reason: string): void {
  const denial = makeClientErrorDecision(reason);
  for (const entry of pending.values()) {
    clearTimeout(entry.timer);
    entry.resolve(denial);
  }
  pending.clear();
}

export function handleLine(
  line: string,
  session: ChildSession,
  onFatal: (target: ChildSession, reason: string) => void,
): void {
  if (line.trim().length === 0) return;
  const parsed = parseWireDecision(line);
  if (!parsed.ok) {
    onFatal(session, parsed.reason);
    return;
  }
  if (session.seenIds.has(parsed.id)) {
    onFatal(session, `duplicate response id ${parsed.id}`);
    return;
  }
  const waiter = session.pending.get(parsed.id);
  if (waiter === undefined) {
    onFatal(session, `unknown response id ${parsed.id}`);
    return;
  }
  session.seenIds.add(parsed.id);
  session.pending.delete(parsed.id);
  clearTimeout(waiter.timer);
  waiter.resolve(parsed.decision);
}

export function ensureRunning(
  cmPath: string | null,
  current: ChildSession | null,
  onLine: (session: ChildSession, line: string) => void,
  onClose: (session: ChildSession, reason: string) => void,
): ChildSession | null {
  if (cmPath === null) return null;
  if (
    current !== null &&
    !current.closed &&
    current.proc.exitCode === null &&
    !current.proc.killed
  ) {
    return current;
  }
  const proc = spawn(cmPath, ["hook", "pi", "--serve"], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  proc.stderr.resume();
  const rl = readline.createInterface({ input: proc.stdout, crlfDelay: Infinity });
  const session: ChildSession = {
    proc,
    rl,
    pending: new Map(),
    seenIds: new Set(),
    closed: false,
  };
  rl.on("line", (line) => {
    onLine(session, line);
  });
  rl.on("close", () => {
    onClose(session, "hook server closed stdout (EOF)");
  });
  proc.stdin.on("error", (err) => {
    onClose(session, `hook server stdin error: ${err.message}`);
  });
  proc.on("error", (err) => {
    onClose(session, `hook server spawn error: ${err.message}`);
  });
  proc.on("exit", (code, signal) => {
    onClose(session, `hook server exited (code=${String(code)}, signal=${String(signal)})`);
  });
  return session;
}

export function evaluate(client: CmPiClient, req: PiHookRequest): Promise<PiHookDecision> {
  return client.evaluate(req);
}

export class CmPiClient {
  private readonly cmPath: string | null;
  private session: ChildSession | null = null;
  private nextId = 1;

  constructor(cmPath?: string | null) {
    this.cmPath = cmPath !== undefined ? cmPath : resolveBinary("cm", "CM_BIN");
  }

  public get binaryPath(): string | null {
    return this.cmPath;
  }

  private terminateSession(target: ChildSession, reason: string): void {
    if (target.closed) return;
    target.closed = true;
    if (this.session === target) {
      this.session = null;
    }
    target.rl.close();
    flushPendingDeny(target.pending, reason);
    try {
      target.proc.stdin.end();
    } catch (err) {
      void err;
    }
    if (target.proc.exitCode === null && !target.proc.killed) {
      target.proc.kill();
    }
  }

  public injectLineForTest(line: string): void {
    if (this.session === null) return;
    handleLine(line, this.session, (s, reason) => this.terminateSession(s, reason));
  }

  public evaluate(req: PiHookRequest): Promise<PiHookDecision> {
    if (this.cmPath === null) {
      return Promise.resolve(makeClientErrorDecision("cm binary not found"));
    }
    let session: ChildSession | null;
    try {
      session = ensureRunning(
        this.cmPath,
        this.session,
        (s, line) => handleLine(line, s, (t, r) => this.terminateSession(t, r)),
        (s, reason) => this.terminateSession(s, reason),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return Promise.resolve(makeClientErrorDecision(`failed to start cm hook: ${msg}`));
    }
    if (session === null) {
      return Promise.resolve(makeClientErrorDecision("cm hook server unavailable"));
    }
    this.session = session;
    const id = this.nextId++;
    const payload = JSON.stringify({ id, ...req });

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (session.pending.delete(id)) {
          this.terminateSession(session, `hook RPC timed out after ${RPC_TIMEOUT_MS}ms`);
          resolve(makeClientErrorDecision(`hook RPC timed out after ${RPC_TIMEOUT_MS}ms`));
        }
      }, RPC_TIMEOUT_MS);

      session.pending.set(id, { resolve, timer });
      try {
        session.proc.stdin.write(`${payload}\n`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (session.pending.delete(id)) {
          clearTimeout(timer);
        }
        this.terminateSession(session, `stdin write failed: ${msg}`);
        resolve(makeClientErrorDecision(`stdin write failed: ${msg}`));
      }
    });
  }

  public close(): void {
    const active = this.session;
    this.session = null;
    if (active !== null) {
      this.terminateSession(active, "hook client closed");
    }
  }
}
