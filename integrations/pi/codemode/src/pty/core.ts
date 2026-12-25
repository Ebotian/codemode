import path from "node:path";
import { checkPtyShouldUseBash, type PtyStepCache } from "../router/router.ts";
import type { PtySocketClient } from "./socket-client.ts";
import {
  ALLOWED_PARAMS_BY_ACTION,
  CM_PTY_ACTIONS,
  CM_PTY_DESCRIPTION,
  CM_PTY_INPUT_VALIDATORS,
  CM_PTY_OUTPUT_VALIDATORS,
  CM_PTY_PROFILES,
  type CmPtyAction,
  type CmPtyInput,
  type CmPtyProfile,
  type CmPtyStructured,
  type FieldValidator,
  validateCmPtyInputSchema,
  validateCmPtyOutputSchema,
} from "./spec.ts";

export {
  ALLOWED_PARAMS_BY_ACTION,
  CM_PTY_ACTIONS,
  CM_PTY_DESCRIPTION,
  CM_PTY_INPUT_VALIDATORS,
  CM_PTY_OUTPUT_VALIDATORS,
  CM_PTY_PROFILES,
  type CmPtyAction,
  type CmPtyInput,
  type CmPtyProfile,
  type CmPtyStructured,
  type FieldValidator,
  validateCmPtyInputSchema,
  validateCmPtyOutputSchema,
};

function parseLineRange(
  raw: string | number,
):
  | { readonly ok: true; readonly start: number; readonly end: number }
  | { readonly ok: false; readonly error: string } {
  if (typeof raw === "number") {
    if (!Number.isSafeInteger(raw) || raw < 1) {
      return { ok: false, error: `lines expects positive integer N or A-B range, got '${raw}'` };
    }
    return { ok: true, start: 1, end: raw };
  }
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    const end = Number(trimmed);
    if (end >= 1) {
      return { ok: true, start: 1, end };
    }
  }
  const m = /^(\d+)-(\d+)$/.exec(trimmed);
  if (m === null) {
    return { ok: false, error: `lines expects positive integer N or A-B range, got '${raw}'` };
  }
  const start = Number(m[1]);
  const end = Number(m[2]);
  if (start < 1 || end < start) {
    return { ok: false, error: `lines expects 1 <= A <= B, got '${raw}'` };
  }
  return { ok: true, start, end };
}

export const CM_PTY_DEFAULT_TIMEOUT_MS = 15_000;
export const CM_PTY_MAX_TIMEOUT_MS = 300_000;

export function resolveCmPtyMaxTimeoutMs(
  rawEnv: string | undefined = process.env.CM_PTY_MAX_TIMEOUT_MS,
): number {
  if (typeof rawEnv === "string" && rawEnv.trim().length > 0) {
    const n = Number(rawEnv.trim());
    if (Number.isFinite(n) && n > 0) {
      return Math.min(Math.max(1, Math.trunc(n)), CM_PTY_MAX_TIMEOUT_MS);
    }
  }
  return CM_PTY_MAX_TIMEOUT_MS;
}

export function clampCmPtyTimeoutMs(
  timeoutMs?: number,
  maxMs: number = resolveCmPtyMaxTimeoutMs(),
): number {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return Math.min(CM_PTY_DEFAULT_TIMEOUT_MS, maxMs);
  }
  return Math.min(Math.max(1, Math.trunc(timeoutMs)), maxMs);
}

function appendStepOpts(
  req: Record<string, unknown>,
  params: CmPtyInput,
  opts: { readonly withExpect: boolean; readonly withFull: boolean },
): void {
  if (opts.withExpect && params.expect !== undefined && params.expect.length > 0) {
    req.expect = params.expect;
  }
  if (params.timeoutMs !== undefined) {
    req.timeoutMs = clampCmPtyTimeoutMs(params.timeoutMs);
  }
  if (params.idleMs !== undefined) req.idleMs = params.idleMs;
  if (params.maxLines !== undefined) req.maxLines = params.maxLines;
  if (params.maxBytes !== undefined) req.maxBytes = params.maxBytes;
  if (params.focusPane !== undefined) req.focusPane = params.focusPane;
  if (opts.withFull && params.full !== undefined) req.full = params.full;
}

export function buildDaemonPayload(
  params: CmPtyInput,
  cwd: string,
):
  | { readonly ok: true; readonly payload: Record<string, unknown> }
  | { readonly ok: false; readonly error: string; readonly fix: string } {
  const allowed = ALLOWED_PARAMS_BY_ACTION[params.action];
  for (const [key, val] of Object.entries(params)) {
    if (val !== undefined && !allowed.has(key)) {
      const validList = [...allowed].filter((k) => k !== "action").join(", ") || "none";
      return {
        ok: false,
        error: `parameter '${key}' is not accepted by action '${params.action}'`,
        fix: `omit '${key}'; allowed parameters for '${params.action}': ${validList}`,
      };
    }
  }

  const needId = (): string | null =>
    params.id !== undefined && params.id.length > 0 ? params.id : null;

  switch (params.action) {
    case "list":
      return { ok: true, payload: { action: "list" } };
    case "open": {
      if (params.argv === undefined || params.argv.length === 0) {
        return {
          ok: false,
          error: "open requires non-empty argv",
          fix: "pass argv array e.g. ['gdb', './bin'] or ['python3']",
        };
      }
      const route = checkPtyShouldUseBash([...params.argv], params.profile);
      if (route !== null) {
        return { ok: false, error: `${route.code}: ${route.reason}`, fix: route.fix };
      }
      if (params.cwd !== undefined && params.cwd.trim().length === 0) {
        return {
          ok: false,
          error: "open cwd must be a non-empty path",
          fix: "omit cwd or pass an existing directory path",
        };
      }
      if (params.cols !== undefined && (!Number.isInteger(params.cols) || params.cols <= 0)) {
        return {
          ok: false,
          error: `open cols must be a positive integer, got '${params.cols}'`,
          fix: "omit cols or pass a positive integer (e.g. 120)",
        };
      }
      if (params.rows !== undefined && (!Number.isInteger(params.rows) || params.rows <= 0)) {
        return {
          ok: false,
          error: `open rows must be a positive integer, got '${params.rows}'`,
          fix: "omit rows or pass a positive integer (e.g. 36)",
        };
      }
      const resolvedCwd = params.cwd !== undefined ? path.resolve(cwd, params.cwd) : cwd;
      const req: Record<string, unknown> = {
        action: "open",
        profile: params.profile ?? "auto",
        argv: params.argv,
        cwd: resolvedCwd,
      };
      if (params.id !== undefined && params.id.length > 0) req.id = params.id;
      if (params.cols !== undefined) req.cols = params.cols;
      if (params.rows !== undefined) req.rows = params.rows;
      if (params.prompt !== undefined && params.prompt.length > 0) req.prompt = params.prompt;
      if (params.withInit !== undefined) req.withInit = params.withInit;
      appendStepOpts(req, params, { withExpect: false, withFull: false });
      return { ok: true, payload: req };
    }
    case "send": {
      const id = needId();
      if (id === null) {
        return { ok: false, error: "send requires id", fix: "pass session id from open" };
      }
      if (params.command === undefined) {
        return { ok: false, error: "send requires command", fix: "provide command string" };
      }
      const req: Record<string, unknown> = { action: "send", id, command: params.command };
      appendStepOpts(req, params, { withExpect: true, withFull: true });
      return { ok: true, payload: req };
    }
    case "key": {
      const id = needId();
      if (id === null) {
        return { ok: false, error: "key requires id", fix: "pass active session id" };
      }
      if (params.keys === undefined || params.keys.length === 0) {
        return { ok: false, error: "key requires non-empty keys", fix: "pass keys e.g. ['Enter']" };
      }
      const req: Record<string, unknown> = { action: "key", id, keys: params.keys };
      appendStepOpts(req, params, { withExpect: false, withFull: true });
      return { ok: true, payload: req };
    }
    case "read": {
      const id = needId();
      if (id === null) {
        return { ok: false, error: "read requires id", fix: "pass active session id" };
      }
      const req: Record<string, unknown> = { action: "read", id };
      appendStepOpts(req, params, { withExpect: true, withFull: true });
      return { ok: true, payload: req };
    }
    case "screen": {
      const id = needId();
      if (id === null) {
        return { ok: false, error: "screen requires id", fix: "pass active session id" };
      }
      const req: Record<string, unknown> = { action: "screen", id };
      if (params.pane !== undefined) req.pane = params.pane;
      if (params.lines !== undefined) {
        const range = parseLineRange(params.lines);
        if (!range.ok) {
          return {
            ok: false,
            error: range.error,
            fix: "use positive integer N (1..N) or A-B range e.g. '1-40'",
          };
        }
        req.startLine = range.start;
        req.endLine = range.end;
      }
      if (params.full !== undefined) req.full = params.full;
      if (params.rawGrid !== undefined) req.rawGrid = params.rawGrid;
      return { ok: true, payload: req };
    }
    case "resize": {
      const id = needId();
      if (id === null || params.cols === undefined || params.rows === undefined) {
        return {
          ok: false,
          error: "resize requires id, cols, and rows",
          fix: "pass id plus integer cols and rows",
        };
      }
      if (!Number.isInteger(params.cols) || params.cols <= 0) {
        return {
          ok: false,
          error: `resize cols must be a positive integer, got '${params.cols}'`,
          fix: "pass a positive integer for cols (e.g. 120)",
        };
      }
      if (!Number.isInteger(params.rows) || params.rows <= 0) {
        return {
          ok: false,
          error: `resize rows must be a positive integer, got '${params.rows}'`,
          fix: "pass a positive integer for rows (e.g. 36)",
        };
      }
      return {
        ok: true,
        payload: { action: "resize", id, cols: params.cols, rows: params.rows },
      };
    }
    case "interrupt": {
      const id = needId();
      if (id === null) {
        return { ok: false, error: "interrupt requires id", fix: "pass active session id" };
      }
      const req: Record<string, unknown> = { action: "interrupt", id };
      if (params.timeoutMs !== undefined) req.timeoutMs = params.timeoutMs;
      if (params.idleMs !== undefined) req.idleMs = params.idleMs;
      return { ok: true, payload: req };
    }
    case "log": {
      const id = needId();
      if (id === null) {
        return { ok: false, error: "log requires id", fix: "pass active session id" };
      }
      const req: Record<string, unknown> = { action: "log", id };
      if (params.lines !== undefined) {
        const range = parseLineRange(params.lines);
        if (!range.ok) {
          return {
            ok: false,
            error: range.error,
            fix: "use positive integer N (1..N) or A-B range e.g. '1-40'",
          };
        }
        req.startLine = range.start;
        req.endLine = range.end;
      }
      if (params.tail !== undefined) req.tail = params.tail;
      return { ok: true, payload: req };
    }
    case "repro":
    case "status": {
      const id = needId();
      if (id === null) {
        return { ok: false, error: `${params.action} requires id`, fix: "pass active session id" };
      }
      return { ok: true, payload: { action: params.action, id } };
    }
    case "close": {
      const id = needId();
      const hasAll = params.all === true;
      if (hasAll && id !== null) {
        return {
          ok: false,
          error: "close accepts either id or all=true, not both",
          fix: "pass either id or all: true",
        };
      }
      if (hasAll) {
        return { ok: true, payload: { action: "close", all: true } };
      }
      if (id === null) {
        return { ok: false, error: "close requires id or all=true", fix: "pass id or all: true" };
      }
      return { ok: true, payload: { action: "close", id } };
    }
  }
}

function testExpectCaseInsensitive(expectPattern: string, output: string): boolean {
  try {
    return new RegExp(expectPattern, "i").test(output);
  } catch (err) {
    void err;
    return false;
  }
}

function deriveStepDiagnostics(
  action: string,
  body: Record<string, unknown>,
  params: CmPtyInput,
): { readonly error?: string; readonly fix?: string } {
  const timedOut = body.timedOut === true;
  const outputStr = typeof body.output === "string" ? body.output : "";
  const stateStr = typeof body.state === "string" ? body.state : "";
  const exitCode = typeof body.exitCode === "number" ? body.exitCode : null;

  if (timedOut) {
    if (stateStr === "ready" && params.expect !== undefined && params.expect.length > 0) {
      const caseMatch = testExpectCaseInsensitive(params.expect, outputStr);
      return {
        error: caseMatch
          ? "expect regex did not match case-sensitively, though prompt already returned"
          : "expect regex did not match output before prompt returned",
        fix: caseMatch
          ? "omit expect on prompt-ready profiles (or fix case in expect); full output is already returned"
          : "command already completed at prompt; inspect output and omit expect on prompt-ready sessions",
      };
    }
    if (action === "open" && stateStr === "running") {
      return {
        error: "session did not reach ready prompt before open timeout",
        fix: "specify a matching prompt regex, increase timeoutMs, or use read/send if already interactive",
      };
    }
    return {
      error: "command timed out before prompt or output settled",
      fix: "call action='read' with timeoutMs/expect to continue waiting, or action='interrupt' to send SIGINT",
    };
  }
  if (stateStr === "exited" && exitCode !== null && exitCode !== 0) {
    return { fix: `process exited with code ${exitCode}; inspect output or argv` };
  }
  if (
    (action === "key" || body.mode === "alt-screen") &&
    outputStr.startsWith("@TUI_DELTA changed=none")
  ) {
    return {
      fix: "key produced no screen change; inspect via action='screen', try another navigation key, or quit with keys=['q']",
    };
  }
  return {};
}

export function normalizeDaemonResponse(
  action: string,
  resp: Record<string, unknown>,
  params: CmPtyInput,
): { readonly structured: CmPtyStructured; readonly isError: boolean } {
  if (resp.ok !== true) {
    const errText =
      typeof resp.error === "string" && resp.error.length > 0 ? resp.error : "cm-pty daemon error";
    const fixText =
      typeof resp.fix === "string" && resp.fix.length > 0
        ? resp.fix
        : "inspect error details and active sessions via action='list'";
    return { structured: { ok: false, action, error: errText, fix: fixText }, isError: true };
  }
  const kind = resp.kind;
  let body: Record<string, unknown>;
  if (kind === "step" && typeof resp.step === "object" && resp.step !== null) {
    body = resp.step as Record<string, unknown>;
  } else if (kind === "log" && typeof resp.log === "object" && resp.log !== null) {
    body = resp.log as Record<string, unknown>;
  } else if (kind === "screen" && typeof resp.screen === "object" && resp.screen !== null) {
    body = resp.screen as Record<string, unknown>;
  } else if (kind === "repro" && typeof resp.repro === "object" && resp.repro !== null) {
    body = resp.repro as Record<string, unknown>;
  } else if (kind === "status" && typeof resp.summary === "object" && resp.summary !== null) {
    body = resp.summary as Record<string, unknown>;
  } else {
    const { reqId: _reqId, kind: _kind, ...rest } = resp;
    body = rest;
  }
  const timedOut = body.timedOut === true;
  const okFlag = !timedOut;
  const diag = deriveStepDiagnostics(action, body, params);
  const compactBody: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) {
    if (k === "truncated" && v === false) continue;
    if (k === "omittedLines" && v === 0) continue;
    if (k === "timedOut" && v === false) continue;
    if ((k === "exitCode" || k === "logCommand") && v === null) continue;
    compactBody[k] = v;
  }
  const structured: CmPtyStructured = {
    ...(compactBody as Omit<CmPtyStructured, "ok" | "action">),
    ok: okFlag,
    action,
    ...(diag.error !== undefined ? { error: diag.error } : {}),
    ...(diag.fix !== undefined ? { fix: diag.fix } : {}),
  };
  return { structured, isError: !okFlag };
}

export async function executeCmPtyCore(
  params: CmPtyInput,
  cwd: string,
  ptyClient: PtySocketClient,
  cache: PtyStepCache,
  signal?: AbortSignal,
): Promise<{ readonly structured: CmPtyStructured; readonly isError: boolean }> {
  const built = buildDaemonPayload(params, cwd);
  if (!built.ok) {
    throw new Error(
      JSON.stringify({
        ok: false,
        action: params.action,
        error: built.error,
        fix: built.fix,
      }),
    );
  }
  if (params.action === "read" && typeof params.id === "string" && params.id.length > 0) {
    const hasExplicitWait = params.timeoutMs !== undefined || params.idleMs !== undefined;
    const hit = cache.tryShortCircuitReadStructured(
      params.id,
      params.expect,
      hasExplicitWait,
    ) as CmPtyStructured | null;
    if (hit !== null) {
      return { structured: hit, isError: false };
    }
  }
  try {
    const resp = await ptyClient.request(built.payload, signal);
    const norm = normalizeDaemonResponse(params.action, resp, params);
    cache.syncAfterStep(
      params.action,
      {
        ...(params.id !== undefined ? { id: params.id } : {}),
        ...(params.all !== undefined ? { all: params.all } : {}),
      },
      norm.structured as unknown as Record<string, unknown>,
    );
    return norm;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      structured: {
        ok: false,
        action: params.action,
        error: msg,
        fix: "retry or inspect cm-pty daemon connectivity",
      },
      isError: true,
    };
  }
}
