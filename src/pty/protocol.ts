import os from "node:os";
import path from "node:path";
import { APP_VERSION } from "../version.ts";

export const PTY_VERSION = APP_VERSION;

export const EXIT_OK = 0;
export const EXIT_RUNTIME = 1;
export const EXIT_USAGE = 2;
export const EXIT_INTERNAL = 3;

export const DEFAULT_MAX_LINES = 120;
export const DEFAULT_MAX_BYTES = 8192;
export const DEFAULT_IDLE_EXIT_MS = 600_000;
export const DEFAULT_STEP_TIMEOUT_MS = 15_000;
export const EVAL_STEP_TIMEOUT_MS = 30_000;
export const MAX_STEP_TIMEOUT_MS = 300_000;

export function resolveMaxStepTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.CM_PTY_MAX_TIMEOUT_MS?.trim();
  if (raw !== undefined && raw.length > 0) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.min(Math.max(1, Math.trunc(parsed)), MAX_STEP_TIMEOUT_MS);
    }
  }
  return MAX_STEP_TIMEOUT_MS;
}

export function clampStepTimeoutMs(
  requested: number | undefined,
  fallbackMs: number,
  maxMs: number = resolveMaxStepTimeoutMs(),
): number {
  const base =
    requested !== undefined && Number.isFinite(requested) && requested > 0 ? requested : fallbackMs;
  return Math.min(Math.max(1, Math.trunc(base)), maxMs);
}

export type SessionState = "ready" | "running" | "alt-screen" | "exited";
export type SessionMode = "stream" | "alt-screen";
export type OutputFormat = "default" | "bare" | "json";
export type ProfileName =
  "auto" | "gdb" | "lldb" | "pwndbg" | "gef" | "r2" | "python" | "tui" | "raw";

export type ResolvedProfileName = Exclude<ProfileName, "auto">;

export interface StepExecOptions {
  readonly expect?: string;
  readonly timeoutMs?: number;
  readonly idleMs?: number;
  readonly maxLines?: number;
  readonly maxBytes?: number;
  readonly full?: boolean;
  readonly focusPane?: number;
}

export function resolveSocketPath(explicit?: string): string {
  if (explicit !== undefined && explicit.length > 0) {
    return path.resolve(explicit);
  }
  const fromEnv = process.env.CM_PTY_SOCKET;
  if (fromEnv !== undefined && fromEnv.length > 0) {
    return path.resolve(fromEnv);
  }
  const xdg = process.env.XDG_RUNTIME_DIR;
  if (xdg !== undefined && xdg.length > 0) {
    return path.join(xdg, "cm-pty.sock");
  }
  const baseTmp = os.tmpdir();
  const uid = typeof process.getuid === "function" ? process.getuid() : 0;
  return path.join(baseTmp, `cm-pty-${uid}.sock`);
}

export function resolveLogDir(socketPath: string): string {
  const dir = path.dirname(socketPath);
  const base = path.basename(socketPath, ".sock");
  return path.join(dir, `${base}.logs`);
}

export type DaemonRequest =
  | { readonly action: "ping" }
  | { readonly action: "shutdown" }
  | {
      readonly action: "open";
      readonly id?: string;
      readonly profile: ProfileName;
      readonly argv: readonly string[];
      readonly cwd: string;
      readonly cols?: number;
      readonly rows?: number;
      readonly prompt?: string;
      readonly withInit?: boolean;
      readonly timeoutMs?: number;
      readonly idleMs?: number;
      readonly maxLines?: number;
      readonly maxBytes?: number;
      readonly focusPane?: number;
    }
  | {
      readonly action: "send";
      readonly id: string;
      readonly command: string;
      readonly expect?: string;
      readonly timeoutMs?: number;
      readonly idleMs?: number;
      readonly maxLines?: number;
      readonly maxBytes?: number;
      readonly full?: boolean;
      readonly focusPane?: number;
    }
  | {
      readonly action: "key";
      readonly id: string;
      readonly keys: readonly string[];
      readonly timeoutMs?: number;
      readonly idleMs?: number;
      readonly maxLines?: number;
      readonly maxBytes?: number;
      readonly full?: boolean;
      readonly focusPane?: number;
    }
  | {
      readonly action: "read";
      readonly id: string;
      readonly expect?: string;
      readonly timeoutMs?: number;
      readonly idleMs?: number;
      readonly maxLines?: number;
      readonly maxBytes?: number;
      readonly full?: boolean;
      readonly focusPane?: number;
    }
  | {
      readonly action: "screen";
      readonly id: string;
      readonly pane?: number;
      readonly startLine?: number;
      readonly endLine?: number;
      readonly full?: boolean;
      readonly rawGrid?: boolean;
    }
  | {
      readonly action: "resize";
      readonly id: string;
      readonly cols: number;
      readonly rows: number;
    }
  | {
      readonly action: "interrupt";
      readonly id: string;
      readonly timeoutMs?: number;
      readonly idleMs?: number;
    }
  | {
      readonly action: "log";
      readonly id: string;
      readonly startLine?: number;
      readonly endLine?: number;
      readonly tail?: number;
    }
  | { readonly action: "repro"; readonly id: string }
  | { readonly action: "status"; readonly id: string }
  | { readonly action: "list" }
  | { readonly action: "close"; readonly id?: string; readonly all?: boolean };

export interface SessionSummary {
  readonly id: string;
  readonly profile: ResolvedProfileName;
  readonly state: SessionState;
  readonly mode: SessionMode;
  readonly seq: number;
  readonly pid: number;
  readonly cwd: string;
  readonly command: readonly string[];
  readonly logPath: string;
  readonly totalLines: number;
  readonly exitCode: number | null;
  readonly createdAt: string;
  readonly lastActivityAt: string;
}

export interface StepResponse {
  readonly id: string;
  readonly profile: ResolvedProfileName;
  readonly seq: number;
  readonly state: SessionState;
  readonly mode: SessionMode;
  readonly elapsedMs: number;
  readonly deltaLines: number;
  readonly totalLines: number;
  readonly truncated: boolean;
  readonly omittedLines: number;
  readonly timedOut: boolean;
  readonly exitCode: number | null;
  readonly logCommand: string | null;
  readonly output: string;
}

export interface LogResponse {
  readonly id: string;
  readonly totalLines: number;
  readonly startLine: number;
  readonly endLine: number;
  readonly output: string;
}

export interface ReproResponse {
  readonly id: string;
  readonly profile: ResolvedProfileName;
  readonly script: string;
}

export interface ScreenResponse {
  readonly id: string;
  readonly cols: number;
  readonly rows: number;
  readonly mode: SessionMode;
  readonly panes: number;
  readonly output: string;
}

export type DaemonResponse =
  | { readonly ok: true; readonly kind: "pong"; readonly pid: number; readonly sessions: number }
  | { readonly ok: true; readonly kind: "shutdown"; readonly closed: number }
  | { readonly ok: true; readonly kind: "step"; readonly step: StepResponse }
  | { readonly ok: true; readonly kind: "log"; readonly log: LogResponse }
  | { readonly ok: true; readonly kind: "repro"; readonly repro: ReproResponse }
  | { readonly ok: true; readonly kind: "screen"; readonly screen: ScreenResponse }
  | {
      readonly ok: true;
      readonly kind: "resize";
      readonly id: string;
      readonly cols: number;
      readonly rows: number;
    }
  | { readonly ok: true; readonly kind: "status"; readonly summary: SessionSummary }
  | { readonly ok: true; readonly kind: "list"; readonly sessions: readonly SessionSummary[] }
  | { readonly ok: true; readonly kind: "close"; readonly closedIds: readonly string[] }
  | {
      readonly ok: false;
      readonly error: string;
      readonly code: "USAGE" | "NOT_FOUND" | "RUNTIME";
      readonly fix?: string;
    };

export interface DaemonRequestMeta {
  readonly reqId?: string | number;
  readonly keepAlive?: boolean;
}

export type DaemonWireRequest = DaemonRequest & DaemonRequestMeta;
export type DaemonWireResponse = DaemonResponse & { readonly reqId?: string | number };
