import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parsePtyArgs } from "./pty/cli/args.ts";
import {
  formatListOutput,
  formatLogOutput,
  formatReproOutput,
  formatScreenOutput,
  formatStatusOutput,
  formatStepOutput,
  PRIME_CARD,
  PTY_HELP_TEXT,
} from "./pty/cli/format.ts";
import {
  type DaemonRequest,
  type DaemonResponse,
  EXIT_INTERNAL,
  EXIT_OK,
  EXIT_RUNTIME,
  EXIT_USAGE,
  PTY_VERSION,
  resolveSocketPath,
} from "./pty/protocol.ts";
import { sendDaemonRequest } from "./pty/rpc/client.ts";
import { runDaemon } from "./pty/rpc/daemon.ts";
import { runPtySelftest } from "./pty/selftest/runner.ts";

function computeDriverSha256(): string {
  try {
    const selfPath =
      existsSync(process.execPath) && path.basename(process.execPath) !== "bun"
        ? process.execPath
        : import.meta.path;
    const bytes = readFileSync(selfPath);
    const hasher = new Bun.CryptoHasher("sha256");
    hasher.update(bytes);
    return hasher.digest("hex");
  } catch {
    return "unknown";
  }
}

async function run(): Promise<number> {
  const parsed = parsePtyArgs(process.argv.slice(2), process.cwd());
  if (!parsed.ok) {
    process.stderr.write(`cm-pty: error: ${parsed.error}\n`);
    return EXIT_USAGE;
  }

  const action = parsed.action;
  if (action.kind === "help") {
    process.stdout.write(`${PTY_HELP_TEXT}\n`);
    return EXIT_OK;
  }
  if (action.kind === "version") {
    process.stdout.write(`cm-pty ${PTY_VERSION}\ndriver sha256 ${computeDriverSha256()}\n`);
    return EXIT_OK;
  }
  if (action.kind === "prime") {
    process.stdout.write(`${PRIME_CARD}\n`);
    return EXIT_OK;
  }
  if (action.kind === "selftest") {
    const res = await runPtySelftest();
    process.stdout.write(`${res.output}\n`);
    return res.ok ? EXIT_OK : EXIT_RUNTIME;
  }

  const socketPath = resolveSocketPath(action.socket);
  if (action.kind === "daemon") {
    await runDaemon({ socketPath });
    return EXIT_OK;
  }

  let req: DaemonRequest;
  let autoSpawn = true;

  switch (action.kind) {
    case "daemon-stop": {
      autoSpawn = false;
      req = { action: "shutdown" };
      break;
    }
    case "open": {
      req = {
        action: "open",
        ...(action.id !== undefined ? { id: action.id } : {}),
        profile: action.profile,
        argv: action.argv,
        cwd: action.cwd,
        ...(action.cols !== undefined ? { cols: action.cols } : {}),
        ...(action.rows !== undefined ? { rows: action.rows } : {}),
        ...(action.prompt !== undefined ? { prompt: action.prompt } : {}),
        withInit: action.withInit,
        ...(action.timeoutMs !== undefined ? { timeoutMs: action.timeoutMs } : {}),
        ...(action.idleMs !== undefined ? { idleMs: action.idleMs } : {}),
        ...(action.maxLines !== undefined ? { maxLines: action.maxLines } : {}),
        ...(action.maxBytes !== undefined ? { maxBytes: action.maxBytes } : {}),
        ...(action.focusPane !== undefined ? { focusPane: action.focusPane } : {}),
      };
      break;
    }
    case "send": {
      let cmd = action.command;
      if (cmd === undefined) {
        cmd = (await Bun.stdin.text()).replace(/\r?\n$/, "");
      }
      req = {
        action: "send",
        id: action.id,
        command: cmd,
        ...(action.expect !== undefined ? { expect: action.expect } : {}),
        ...(action.timeoutMs !== undefined ? { timeoutMs: action.timeoutMs } : {}),
        ...(action.idleMs !== undefined ? { idleMs: action.idleMs } : {}),
        ...(action.maxLines !== undefined ? { maxLines: action.maxLines } : {}),
        ...(action.maxBytes !== undefined ? { maxBytes: action.maxBytes } : {}),
        ...(action.focusPane !== undefined ? { focusPane: action.focusPane } : {}),
        full: action.full,
      };
      break;
    }
    case "key": {
      req = {
        action: "key",
        id: action.id,
        keys: action.keys,
        ...(action.timeoutMs !== undefined ? { timeoutMs: action.timeoutMs } : {}),
        ...(action.idleMs !== undefined ? { idleMs: action.idleMs } : {}),
        ...(action.maxLines !== undefined ? { maxLines: action.maxLines } : {}),
        ...(action.maxBytes !== undefined ? { maxBytes: action.maxBytes } : {}),
        ...(action.focusPane !== undefined ? { focusPane: action.focusPane } : {}),
        full: action.full,
      };
      break;
    }
    case "read": {
      req = {
        action: "read",
        id: action.id,
        ...(action.expect !== undefined ? { expect: action.expect } : {}),
        ...(action.timeoutMs !== undefined ? { timeoutMs: action.timeoutMs } : {}),
        ...(action.idleMs !== undefined ? { idleMs: action.idleMs } : {}),
        ...(action.maxLines !== undefined ? { maxLines: action.maxLines } : {}),
        ...(action.maxBytes !== undefined ? { maxBytes: action.maxBytes } : {}),
        ...(action.focusPane !== undefined ? { focusPane: action.focusPane } : {}),
        full: action.full,
      };
      break;
    }
    case "screen": {
      req = {
        action: "screen",
        id: action.id,
        ...(action.pane !== undefined ? { pane: action.pane } : {}),
        ...(action.startLine !== undefined ? { startLine: action.startLine } : {}),
        ...(action.endLine !== undefined ? { endLine: action.endLine } : {}),
        full: action.full,
        rawGrid: action.rawGrid,
      };
      break;
    }
    case "resize": {
      req = { action: "resize", id: action.id, cols: action.cols, rows: action.rows };
      break;
    }
    case "interrupt": {
      req = {
        action: "interrupt",
        id: action.id,
        ...(action.timeoutMs !== undefined ? { timeoutMs: action.timeoutMs } : {}),
        ...(action.idleMs !== undefined ? { idleMs: action.idleMs } : {}),
      };
      break;
    }
    case "log": {
      req = {
        action: "log",
        id: action.id,
        ...(action.startLine !== undefined ? { startLine: action.startLine } : {}),
        ...(action.endLine !== undefined ? { endLine: action.endLine } : {}),
        ...(action.tail !== undefined ? { tail: action.tail } : {}),
      };
      break;
    }
    case "repro": {
      req = { action: "repro", id: action.id };
      break;
    }
    case "status": {
      req = { action: "status", id: action.id };
      break;
    }
    case "list": {
      req = { action: "list" };
      break;
    }
    case "close": {
      req = {
        action: "close",
        ...(action.id !== undefined ? { id: action.id } : {}),
        all: action.all,
      };
      break;
    }
  }

  let resp: DaemonResponse;
  try {
    resp = await sendDaemonRequest(socketPath, req, { autoSpawn });
  } catch (err) {
    if (action.kind === "daemon-stop") {
      if (action.format === "json") {
        process.stdout.write(`${JSON.stringify({ ok: true, kind: "shutdown", closed: 0 })}\n`);
      } else {
        process.stdout.write("@DAEMON not running\n");
      }
      return EXIT_OK;
    }
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`cm-pty: error: ${msg}\n`);
    return EXIT_RUNTIME;
  }

  if (!resp.ok) {
    process.stderr.write(`cm-pty: error: ${resp.error}\n`);
    return resp.code === "USAGE" ? EXIT_USAGE : EXIT_RUNTIME;
  }

  switch (resp.kind) {
    case "step": {
      const rendered = formatStepOutput(resp.step, action.format);
      if (rendered.length > 0) {
        process.stdout.write(`${rendered}\n`);
      }
      return resp.step.timedOut ? EXIT_RUNTIME : EXIT_OK;
    }
    case "log": {
      const rendered = formatLogOutput(resp.log, action.format);
      if (rendered.length > 0) {
        process.stdout.write(`${rendered}\n`);
      }
      return EXIT_OK;
    }
    case "repro": {
      process.stdout.write(`${formatReproOutput(resp.repro, action.format)}\n`);
      return EXIT_OK;
    }
    case "screen": {
      const rendered = formatScreenOutput(resp.screen, action.format);
      if (rendered.length > 0) {
        process.stdout.write(`${rendered}\n`);
      }
      return EXIT_OK;
    }
    case "resize": {
      if (action.format === "json") {
        process.stdout.write(`${JSON.stringify(resp)}\n`);
      } else {
        process.stdout.write(`@RESIZE id=${resp.id} cols=${resp.cols} rows=${resp.rows}\n`);
      }
      return EXIT_OK;
    }
    case "status": {
      process.stdout.write(`${formatStatusOutput(resp.summary, action.format)}\n`);
      return EXIT_OK;
    }
    case "list": {
      process.stdout.write(`${formatListOutput(resp.sessions, action.format)}\n`);
      return EXIT_OK;
    }
    case "close": {
      if (action.format === "json") {
        process.stdout.write(`${JSON.stringify(resp)}\n`);
      } else {
        process.stdout.write(`@CLOSE ids=${resp.closedIds.join(",") || "-"}\n`);
      }
      return EXIT_OK;
    }
    case "shutdown": {
      if (action.format === "json") {
        process.stdout.write(`${JSON.stringify(resp)}\n`);
      } else {
        process.stdout.write(`@DAEMON stopped closed=${resp.closed}\n`);
      }
      return EXIT_OK;
    }
    case "pong": {
      process.stdout.write(`${JSON.stringify(resp)}\n`);
      return EXIT_OK;
    }
  }
}

run()
  .then((code) => {
    process.exit(code);
  })
  .catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`cm-pty: internal error: ${msg}\n`);
    process.exit(EXIT_INTERNAL);
  });
