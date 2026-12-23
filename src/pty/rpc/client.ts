import { spawn } from "node:child_process";
import { existsSync, mkdirSync, unlinkSync } from "node:fs";
import path from "node:path";
import type { DaemonRequest, DaemonResponse } from "../protocol.ts";

export interface ClientRequestOptions {
  readonly autoSpawn?: boolean;
  readonly daemonCmd?: readonly string[];
}

function tryConnectAndSend(
  socketPath: string,
  req: DaemonRequest,
  connectTimeoutMs = 1500,
): Promise<DaemonResponse> {
  return new Promise((resolve, reject) => {
    let buffer = "";
    let finished = false;
    const timer = setTimeout(() => {
      if (!finished) {
        finished = true;
        reject(new Error("daemon request timed out"));
      }
    }, connectTimeoutMs);

    const done = (err: Error | null, res?: DaemonResponse): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (err !== null) {
        reject(err);
        return;
      }
      if (res === undefined) {
        reject(new Error("empty response from daemon"));
        return;
      }
      resolve(res);
    };

    void Bun.connect({
      unix: socketPath,
      socket: {
        open(socket) {
          socket.write(`${JSON.stringify(req)}\n`);
        },
        data(socket, chunk) {
          buffer += Buffer.from(chunk).toString("utf8");
          const nl = buffer.indexOf("\n");
          if (nl !== -1) {
            const line = buffer.slice(0, nl).trim();
            socket.end();
            try {
              const parsed = JSON.parse(line) as DaemonResponse;
              done(null, parsed);
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              done(new Error(`invalid JSON from daemon: ${msg}`));
            }
          }
        },
        close() {
          if (!finished) {
            const trimmed = buffer.trim();
            if (trimmed.length > 0) {
              try {
                done(null, JSON.parse(trimmed) as DaemonResponse);
                return;
              } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                done(new Error(`truncated response from daemon: ${msg}`));
                return;
              }
            }
            done(new Error("daemon closed connection without response"));
          }
        },
        error(_socket, err) {
          done(err);
        },
      },
    }).catch((err: unknown) => {
      done(err instanceof Error ? err : new Error(String(err)));
    });
  });
}

function resolveDaemonCommand(socketPath: string, override?: readonly string[]): readonly string[] {
  if (override !== undefined && override.length > 0) {
    return override;
  }
  const baseExec = path.basename(process.execPath);
  if (baseExec !== "bun") {
    return [process.execPath, "--daemon", "--socket", socketPath];
  }
  const entry = path.resolve(import.meta.dir, "../../pty-cli.ts");
  return [process.execPath, "run", entry, "--daemon", "--socket", socketPath];
}

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function spawnDaemonProcess(socketPath: string, override?: readonly string[]): void {
  mkdirSync(path.dirname(socketPath), { recursive: true });
  if (existsSync(socketPath)) {
    try {
      unlinkSync(socketPath);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`failed to remove stale socket '${socketPath}': ${msg}`);
    }
  }
  const cmd = resolveDaemonCommand(socketPath, override);
  const [bin, ...rest] = cmd;
  if (bin === undefined) {
    throw new Error("cannot resolve daemon command binary");
  }
  const child = spawn(bin, rest, {
    detached: true,
    stdio: "ignore",
    env: process.env,
  });
  child.on("error", (err) => {
    process.stderr.write(`cm-pty daemon spawn error: ${err.message}\n`);
  });
  child.unref();
}

export async function sendDaemonRequest(
  socketPath: string,
  req: DaemonRequest,
  opts: ClientRequestOptions = {},
): Promise<DaemonResponse> {
  const reqTimeoutMs =
    req.action === "open" ||
    req.action === "send" ||
    req.action === "key" ||
    req.action === "read" ||
    req.action === "interrupt"
      ? (req.timeoutMs ?? 20_000) + 5_000
      : 5_000;

  try {
    return await tryConnectAndSend(socketPath, req, reqTimeoutMs);
  } catch (firstErr) {
    if (opts.autoSpawn === false) {
      throw firstErr;
    }
    const msg = firstErr instanceof Error ? firstErr.message : String(firstErr);
    const connRefused =
      msg.includes("ENOENT") ||
      msg.includes("ECONNREFUSED") ||
      msg.includes("No such file") ||
      msg.includes("Connection refused") ||
      msg.includes("Failed to connect");
    if (!connRefused) {
      throw firstErr;
    }

    spawnDaemonProcess(socketPath, opts.daemonCmd);

    const retryDelayMs = 40;
    const pingTimeoutMs = 400;
    let ready = false;
    for (let attempt = 0; attempt < 50; attempt++) {
      await delayMs(retryDelayMs);
      try {
        const pong = await tryConnectAndSend(socketPath, { action: "ping" }, pingTimeoutMs);
        if (pong.ok) {
          ready = true;
          break;
        }
      } catch (pingErr) {
        if (attempt === 49) {
          const pMsg = pingErr instanceof Error ? pingErr.message : String(pingErr);
          throw new Error(`daemon failed to start on '${socketPath}': ${pMsg}`);
        }
      }
    }
    if (!ready) {
      throw new Error(`daemon did not become ready on '${socketPath}'`);
    }
    return await tryConnectAndSend(socketPath, req, reqTimeoutMs);
  }
}
