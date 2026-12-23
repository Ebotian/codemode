import { spawn } from "node:child_process";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const PING_RETRY_MS = 25;
const MAX_CONNECT_ATTEMPTS = 80;
const REQUEST_TIMEOUT_MS = 120_000;
const SOCKET_TIMEOUT_MARGIN_MS = 15_000;

interface PendingRequest {
  readonly resolve: (resp: Record<string, unknown>) => void;
  readonly reject: (err: Error) => void;
  readonly cleanup: () => void;
}

export function resolvePtySocketPath(): string {
  const fromEnv = process.env.CM_PTY_SOCKET?.trim();
  if (fromEnv !== undefined && fromEnv.length > 0) {
    return path.resolve(fromEnv);
  }
  const xdg = process.env.XDG_RUNTIME_DIR?.trim();
  if (xdg !== undefined && xdg.length > 0) {
    return path.join(xdg, "cm-pty.sock");
  }
  const uid = typeof process.getuid === "function" ? process.getuid() : 0;
  return path.join(os.tmpdir(), `cm-pty-${uid}.sock`);
}

function tryConnectSocket(socketPath: string): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(socketPath);
    const onConnect = (): void => {
      sock.removeListener("error", onError);
      resolve(sock);
    };
    const onError = (err: Error): void => {
      sock.removeListener("connect", onConnect);
      sock.destroy();
      reject(err);
    };
    sock.once("connect", onConnect);
    sock.once("error", onError);
  });
}

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Persistent multiplexed AF_UNIX socket client for `cm-pty --daemon`. */
export class PtySocketClient {
  private readonly ptyPath: string;
  private socket: net.Socket | null = null;
  private activeSocketPath: string | null = null;
  private connectingPromise: Promise<net.Socket> | null = null;
  private connectingSocketPath: string | null = null;
  private readBuffer = "";
  private nextReqId = 1;
  private readonly pending = new Map<number, PendingRequest>();

  constructor(ptyPath: string) {
    this.ptyPath = ptyPath;
  }

  private dropSocket(reason: string): void {
    const sock = this.socket;
    this.socket = null;
    this.activeSocketPath = null;
    this.readBuffer = "";
    if (sock !== null && !sock.destroyed) {
      sock.destroy();
    }
    if (this.pending.size > 0) {
      const entries = [...this.pending.values()];
      this.pending.clear();
      for (const entry of entries) {
        entry.cleanup();
        entry.reject(new Error(reason));
      }
    }
  }

  private attachSocket(sock: net.Socket, sockPath: string): void {
    this.socket = sock;
    this.activeSocketPath = sockPath;
    this.readBuffer = "";
    sock.unref();

    sock.on("data", (chunk: Buffer) => {
      this.readBuffer += chunk.toString("utf8");
      const lines = this.readBuffer.split("\n");
      this.readBuffer = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.length === 0) continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(trimmed);
        } catch (err) {
          void err;
          continue;
        }
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          continue;
        }
        const obj = parsed as Record<string, unknown>;
        const reqId = typeof obj.reqId === "number" ? obj.reqId : null;
        if (reqId === null) continue;
        const entry = this.pending.get(reqId);
        if (entry === undefined) continue;
        this.pending.delete(reqId);
        entry.cleanup();
        entry.resolve(obj);
      }
    });

    sock.on("error", (err: Error) => {
      this.dropSocket(`cm-pty socket error: ${err.message}`);
    });

    sock.on("close", () => {
      this.dropSocket("cm-pty socket closed");
    });
  }

  private async connectWithAutoSpawn(sockPath: string): Promise<net.Socket> {
    try {
      const direct = await tryConnectSocket(sockPath);
      this.attachSocket(direct, sockPath);
      return direct;
    } catch (err) {
      void err;
    }

    const child = spawn(this.ptyPath, ["--daemon", "--socket", sockPath], {
      detached: true,
      stdio: "ignore",
    });
    child.unref();

    for (let i = 0; i < MAX_CONNECT_ATTEMPTS; i++) {
      try {
        const sock = await tryConnectSocket(sockPath);
        this.attachSocket(sock, sockPath);
        return sock;
      } catch (err) {
        void err;
        await delayMs(PING_RETRY_MS);
      }
    }
    throw new Error(`failed to connect to cm-pty daemon socket '${sockPath}'`);
  }

  private async ensureConnected(signal?: AbortSignal): Promise<net.Socket> {
    if (signal?.aborted) {
      throw new Error("cm_pty request aborted");
    }
    const targetPath = resolvePtySocketPath();
    if (this.socket !== null && !this.socket.destroyed && this.activeSocketPath === targetPath) {
      return this.socket;
    }
    if (this.socket !== null && this.activeSocketPath !== targetPath) {
      this.dropSocket("cm-pty socket path updated");
    }
    if (this.connectingPromise !== null && this.connectingSocketPath === targetPath) {
      return this.connectingPromise;
    }
    this.connectingSocketPath = targetPath;
    const promise = this.connectWithAutoSpawn(targetPath).finally(() => {
      if (this.connectingPromise === promise) {
        this.connectingPromise = null;
        this.connectingSocketPath = null;
      }
    });
    this.connectingPromise = promise;
    return promise;
  }

  async request(
    payload: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const sock = await this.ensureConnected(signal);
    if (signal?.aborted) {
      throw new Error("cm_pty request aborted");
    }
    const reqId = this.nextReqId++;
    return new Promise((resolve, reject) => {
      const releasePending = (): void => {
        if (this.pending.delete(reqId) && this.pending.size === 0 && !sock.destroyed) {
          sock.unref();
        }
      };

      const payloadTimeoutMs =
        typeof payload.timeoutMs === "number" &&
        Number.isFinite(payload.timeoutMs) &&
        payload.timeoutMs > 0
          ? payload.timeoutMs
          : 0;
      const effectiveTimeoutMs = Math.max(
        REQUEST_TIMEOUT_MS,
        payloadTimeoutMs + SOCKET_TIMEOUT_MARGIN_MS,
      );

      const timer = setTimeout(() => {
        if (this.pending.has(reqId)) {
          releasePending();
          signal?.removeEventListener("abort", onAbort);
          reject(new Error(`cm-pty socket request timed out (${reqId})`));
        }
      }, effectiveTimeoutMs);

      const onAbort = (): void => {
        if (this.pending.has(reqId)) {
          releasePending();
          clearTimeout(timer);
          reject(new Error("cm_pty request aborted"));
        }
      };

      if (signal !== undefined) {
        signal.addEventListener("abort", onAbort, { once: true });
      }

      const cleanup = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        if (this.pending.size === 0 && !sock.destroyed) {
          sock.unref();
        }
      };

      sock.ref();
      this.pending.set(reqId, { resolve, reject, cleanup });
      const wireLine = `${JSON.stringify({ ...payload, reqId, keepAlive: true })}\n`;
      sock.write(wireLine, "utf8", (err) => {
        if (err !== null && err !== undefined && this.pending.has(reqId)) {
          releasePending();
          cleanup();
          reject(err);
        }
      });
    });
  }

  close(): void {
    this.dropSocket("cm-pty client closed");
  }
}
