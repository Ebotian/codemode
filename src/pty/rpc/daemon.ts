import { existsSync, mkdirSync, unlinkSync } from "node:fs";
import path from "node:path";
import {
  type DaemonResponse,
  type DaemonWireRequest,
  type DaemonWireResponse,
  DEFAULT_IDLE_EXIT_MS,
  resolveLogDir,
} from "../protocol.ts";
import type { PtySession } from "../session/session.ts";
import { createDaemonRequestHandler } from "./router.ts";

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
  let lastActiveAt = Date.now();
  let shuttingDown = false;

  const handleRequest = createDaemonRequestHandler({
    logDir,
    sessions,
    touchActivity: () => {
      lastActiveAt = Date.now();
    },
  });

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
