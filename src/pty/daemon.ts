import { existsSync, mkdirSync, unlinkSync } from "node:fs";
import path from "node:path";
import { resolveProfile } from "./profiles.ts";
import {
  type DaemonRequest,
  type DaemonResponse,
  type DaemonWireRequest,
  type DaemonWireResponse,
  DEFAULT_IDLE_EXIT_MS,
  resolveLogDir,
} from "./protocol.ts";
import { PtySession } from "./session.ts";
import { validateRegexPattern } from "./session-io.ts";

export interface DaemonOptions {
  readonly socketPath: string;
  readonly idleExitMs?: number;
  readonly exitOnStop?: boolean;
}

export interface DaemonHandle {
  readonly stop: () => Promise<void>;
  readonly done: Promise<void>;
}

interface SocketConnState {
  buffer: string;
  closed: boolean;
}

export async function startDaemon(opts: DaemonOptions): Promise<DaemonHandle> {
  const exitOnStop = opts.exitOnStop !== false;
  const socketPath = opts.socketPath;
  const idleExitMs =
    opts.idleExitMs ??
    (process.env.CM_PTY_IDLE_MS !== undefined
      ? Number(process.env.CM_PTY_IDLE_MS) || DEFAULT_IDLE_EXIT_MS
      : DEFAULT_IDLE_EXIT_MS);

  mkdirSync(path.dirname(socketPath), { recursive: true });
  const logDir = resolveLogDir(socketPath);
  mkdirSync(logDir, { recursive: true });

  if (existsSync(socketPath)) {
    try {
      unlinkSync(socketPath);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`failed to clear stale socket '${socketPath}': ${msg}`);
    }
  }

  const sessions = new Map<string, PtySession>();
  const sessionQueues = new Map<string, Promise<void>>();
  let nextSeqId = 1;
  let lastActiveAt = Date.now();
  let shuttingDown = false;

  const enqueueSession = <T>(id: string, fn: () => Promise<T>): Promise<T> => {
    const prev = sessionQueues.get(id) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    const marker = next.then(
      () => undefined,
      () => undefined,
    );
    sessionQueues.set(id, marker);
    void marker.then(() => {
      if (sessionQueues.get(id) === marker) {
        sessionQueues.delete(id);
      }
    });
    return next;
  };

  const allocId = (requested?: string): string => {
    if (requested !== undefined && requested.length > 0) {
      return requested;
    }
    while (true) {
      const candidate = `s${nextSeqId++}`;
      if (!sessions.has(candidate)) {
        return candidate;
      }
    }
  };

  const usageErr = (error: string, fix: string): DaemonResponse => ({
    ok: false,
    code: "USAGE",
    error,
    fix,
  });

  const notFoundResp = (id: string): DaemonResponse => ({
    ok: false,
    code: "NOT_FOUND",
    error: `unknown session '${id}'`,
    fix: "call list to inspect active sessions or open a new session",
  });

  const exitedResp = (id: string, exitCode: number | null): DaemonResponse => ({
    ok: false,
    code: "RUNTIME",
    error: `session '${id}' already exited (exitCode=${exitCode ?? "unknown"})`,
    fix: `call close on '${id}' and open a new session`,
  });

  const handleRequest = async (req: DaemonRequest): Promise<DaemonResponse> => {
    lastActiveAt = Date.now();
    switch (req.action) {
      case "ping":
        return { ok: true, kind: "pong", pid: process.pid, sessions: sessions.size };

      case "list":
        return {
          ok: true,
          kind: "list",
          sessions: [...sessions.values()].map((s) => s.summary()),
        };

      case "status": {
        const s = sessions.get(req.id);
        if (s === undefined) {
          return notFoundResp(req.id);
        }
        return { ok: true, kind: "status", summary: s.summary() };
      }

      case "open": {
        if (req.argv.length === 0) {
          return usageErr("open requires a command", "provide a non-empty argv array");
        }
        const promptErr = validateRegexPattern(req.prompt, "prompt");
        if (promptErr !== null) {
          return usageErr(promptErr, "fix JavaScript RegExp syntax in prompt");
        }
        for (const [k, v, min] of [
          ["cols", req.cols, 20],
          ["rows", req.rows, 10],
        ] as const) {
          if (v !== undefined && (!Number.isInteger(v) || v < 1)) {
            return usageErr(
              `${k} expects a positive integer, got '${v}'`,
              `omit ${k} or pass a positive integer (min effective ${min})`,
            );
          }
        }
        const id = allocId(req.id);
        if (sessions.has(id)) {
          return usageErr(
            `session '${id}' already exists`,
            "reuse existing session id, close it first, or omit id to auto-allocate",
          );
        }
        const profile = resolveProfile(req.profile, req.argv, {
          ...(req.prompt !== undefined ? { prompt: req.prompt } : {}),
          ...(req.withInit !== undefined ? { withInit: req.withInit } : {}),
        });
        let session: PtySession;
        try {
          session = new PtySession({
            id,
            profile,
            rawArgv: req.argv,
            cwd: req.cwd,
            ...(req.cols !== undefined ? { cols: req.cols } : {}),
            ...(req.rows !== undefined ? { rows: req.rows } : {}),
            logDir,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return {
            ok: false,
            code: "RUNTIME",
            error: `failed to spawn '${req.argv[0]}': ${msg}`,
            fix: "verify executable exists in PATH and argv is valid",
          };
        }
        sessions.set(id, session);
        return enqueueSession(id, async () => {
          const step = await session.waitReady({
            ...(req.timeoutMs !== undefined ? { timeoutMs: req.timeoutMs } : {}),
            ...(req.idleMs !== undefined ? { idleMs: req.idleMs } : {}),
            ...(req.maxLines !== undefined ? { maxLines: req.maxLines } : {}),
            ...(req.maxBytes !== undefined ? { maxBytes: req.maxBytes } : {}),
            ...(req.focusPane !== undefined ? { focusPane: req.focusPane } : {}),
          });
          return { ok: true, kind: "step", step };
        });
      }

      case "send": {
        const expectErr = validateRegexPattern(req.expect, "expect");
        if (expectErr !== null) {
          return {
            ok: false,
            code: "USAGE",
            error: expectErr,
            fix: "fix JavaScript RegExp syntax in expect",
          };
        }
        return enqueueSession(req.id, async () => {
          const s = sessions.get(req.id);
          if (s === undefined) {
            return notFoundResp(req.id);
          }
          if (s.isExited()) {
            return exitedResp(req.id, s.getExitCode());
          }
          const step = await s.send(req.command, {
            ...(req.expect !== undefined ? { expect: req.expect } : {}),
            ...(req.timeoutMs !== undefined ? { timeoutMs: req.timeoutMs } : {}),
            ...(req.idleMs !== undefined ? { idleMs: req.idleMs } : {}),
            ...(req.maxLines !== undefined ? { maxLines: req.maxLines } : {}),
            ...(req.maxBytes !== undefined ? { maxBytes: req.maxBytes } : {}),
            ...(req.full !== undefined ? { full: req.full } : {}),
            ...(req.focusPane !== undefined ? { focusPane: req.focusPane } : {}),
          });
          return { ok: true, kind: "step", step };
        });
      }

      case "key":
        return enqueueSession(req.id, async () => {
          const s = sessions.get(req.id);
          if (s === undefined) {
            return notFoundResp(req.id);
          }
          if (s.isExited()) {
            return exitedResp(req.id, s.getExitCode());
          }
          const step = await s.sendKeys(req.keys, {
            ...(req.timeoutMs !== undefined ? { timeoutMs: req.timeoutMs } : {}),
            ...(req.idleMs !== undefined ? { idleMs: req.idleMs } : {}),
            ...(req.maxLines !== undefined ? { maxLines: req.maxLines } : {}),
            ...(req.maxBytes !== undefined ? { maxBytes: req.maxBytes } : {}),
            ...(req.full !== undefined ? { full: req.full } : {}),
            ...(req.focusPane !== undefined ? { focusPane: req.focusPane } : {}),
          });
          return { ok: true, kind: "step", step };
        });

      case "read": {
        const expectErr = validateRegexPattern(req.expect, "expect");
        if (expectErr !== null) {
          return {
            ok: false,
            code: "USAGE",
            error: expectErr,
            fix: "fix JavaScript RegExp syntax in expect",
          };
        }
        return enqueueSession(req.id, async () => {
          const s = sessions.get(req.id);
          if (s === undefined) {
            return notFoundResp(req.id);
          }
          const step = await s.read({
            ...(req.expect !== undefined ? { expect: req.expect } : {}),
            ...(req.timeoutMs !== undefined ? { timeoutMs: req.timeoutMs } : {}),
            ...(req.idleMs !== undefined ? { idleMs: req.idleMs } : {}),
            ...(req.maxLines !== undefined ? { maxLines: req.maxLines } : {}),
            ...(req.maxBytes !== undefined ? { maxBytes: req.maxBytes } : {}),
            ...(req.full !== undefined ? { full: req.full } : {}),
            ...(req.focusPane !== undefined ? { focusPane: req.focusPane } : {}),
          });
          return { ok: true, kind: "step", step };
        });
      }

      case "screen": {
        const s = sessions.get(req.id);
        if (s === undefined) {
          return notFoundResp(req.id);
        }
        const screen = s.getScreen({
          ...(req.pane !== undefined ? { pane: req.pane } : {}),
          ...(req.startLine !== undefined ? { startLine: req.startLine } : {}),
          ...(req.endLine !== undefined ? { endLine: req.endLine } : {}),
          ...(req.full !== undefined ? { full: req.full } : {}),
          ...(req.rawGrid !== undefined ? { rawGrid: req.rawGrid } : {}),
        });
        return { ok: true, kind: "screen", screen };
      }

      case "resize": {
        const s = sessions.get(req.id);
        if (s === undefined) {
          return notFoundResp(req.id);
        }
        s.resize(req.cols, req.rows);
        return { ok: true, kind: "resize", id: req.id, cols: req.cols, rows: req.rows };
      }

      case "interrupt":
        return enqueueSession(req.id, async () => {
          const s = sessions.get(req.id);
          if (s === undefined) {
            return notFoundResp(req.id);
          }
          const step = await s.interrupt({
            ...(req.timeoutMs !== undefined ? { timeoutMs: req.timeoutMs } : {}),
            ...(req.idleMs !== undefined ? { idleMs: req.idleMs } : {}),
          });
          return { ok: true, kind: "step", step };
        });

      case "log": {
        const s = sessions.get(req.id);
        if (s === undefined) {
          return notFoundResp(req.id);
        }
        const log = s.readLog({
          ...(req.startLine !== undefined ? { startLine: req.startLine } : {}),
          ...(req.endLine !== undefined ? { endLine: req.endLine } : {}),
          ...(req.tail !== undefined ? { tail: req.tail } : {}),
        });
        return { ok: true, kind: "log", log };
      }

      case "repro": {
        const s = sessions.get(req.id);
        if (s === undefined) {
          return notFoundResp(req.id);
        }
        return {
          ok: true,
          kind: "repro",
          repro: {
            id: s.id,
            profile: s.profile.name,
            script: s.renderRepro(),
          },
        };
      }

      case "close": {
        if (req.all === true) {
          const ids = [...sessions.keys()];
          await Promise.allSettled(
            ids.map((id) =>
              enqueueSession(id, async () => {
                const s = sessions.get(id);
                sessions.delete(id);
                if (s !== undefined) await s.close();
              }),
            ),
          );
          return { ok: true, kind: "close", closedIds: ids };
        }
        const targetId = req.id ?? "";
        return enqueueSession(targetId, async () => {
          const s = sessions.get(targetId);
          if (s === undefined) {
            return notFoundResp(targetId);
          }
          sessions.delete(targetId);
          await s.close();
          return { ok: true, kind: "close", closedIds: [targetId] };
        });
      }

      case "shutdown": {
        const count = sessions.size;
        return { ok: true, kind: "shutdown", closed: count };
      }
    }
  };

  let stopDaemon: (() => Promise<void>) | null = null;

  const server = Bun.listen<SocketConnState>({
    unix: socketPath,
    socket: {
      open(socket) {
        socket.data = { buffer: "", closed: false };
      },
      close(socket) {
        socket.data.closed = true;
      },
      end(socket) {
        socket.data.closed = true;
      },
      data(socket, chunk) {
        socket.data.buffer += Buffer.from(chunk).toString("utf8");
        const lines = socket.data.buffer.split("\n");
        socket.data.buffer = lines.pop() ?? "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed.length === 0) continue;
          let parsed: DaemonWireRequest;
          try {
            parsed = JSON.parse(trimmed) as DaemonWireRequest;
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            const errResp: DaemonResponse = {
              ok: false,
              code: "USAGE",
              error: `invalid daemon JSON request: ${msg}`,
            };
            if (!socket.data.closed) {
              socket.write(`${JSON.stringify(errResp)}\n`);
              socket.end();
            }
            continue;
          }

          const { reqId, keepAlive } = parsed;
          const keepSocketOpen = keepAlive === true;
          const writeWireResp = (resp: DaemonResponse): void => {
            if (socket.data.closed) return;
            const wireResp: DaemonWireResponse = reqId !== undefined ? { ...resp, reqId } : resp;
            socket.write(`${JSON.stringify(wireResp)}\n`);
          };

          void handleRequest(parsed)
            .then(async (resp) => {
              writeWireResp(resp);
              if ((!keepSocketOpen || parsed.action === "shutdown") && !socket.data.closed) {
                socket.end();
              }
              if (parsed.action === "shutdown" && stopDaemon !== null) {
                await stopDaemon();
              }
            })
            .catch((err) => {
              const msg = err instanceof Error ? err.message : String(err);
              writeWireResp({ ok: false, code: "RUNTIME", error: msg });
              if (!keepSocketOpen && !socket.data.closed) {
                socket.end();
              }
            });
        }
      },
      error(_socket, err) {
        process.stderr.write(`cm-pty daemon socket error: ${err.message}\n`);
      },
    },
  });

  const idleCheckPeriodMs = Math.min(30_000, Math.max(500, Math.floor(idleExitMs / 2)));
  const idleInterval = setInterval(() => {
    if (sessions.size === 0 && Date.now() - lastActiveAt >= idleExitMs && stopDaemon !== null) {
      void stopDaemon();
    }
  }, idleCheckPeriodMs);

  let resolveDone: (() => void) | null = null;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  stopDaemon = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(idleInterval);
    const active = [...sessions.values()];
    sessions.clear();
    await Promise.allSettled(active.map((s) => s.close()));
    server.stop(true);
    if (existsSync(socketPath)) {
      try {
        unlinkSync(socketPath);
      } catch (err) {
        process.stderr.write(
          `cm-pty daemon unlink warn: ${err instanceof Error ? err.message : String(err)}\n`,
        );
      }
    }
    if (resolveDone !== null) {
      resolveDone();
    }
    if (exitOnStop) {
      process.exit(0);
    }
  };

  if (exitOnStop) {
    process.on("SIGINT", () => {
      if (stopDaemon !== null) void stopDaemon();
    });
    process.on("SIGTERM", () => {
      if (stopDaemon !== null) void stopDaemon();
    });
  }

  return {
    stop: stopDaemon,
    done,
  };
}

export async function runDaemon(opts: DaemonOptions): Promise<void> {
  const handle = await startDaemon(opts);
  await handle.done;
}
