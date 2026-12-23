import { mkdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveProfile, splitContainerExecWrapper } from "../profiles.ts";
import { resolveLogDir } from "../protocol.ts";
import { sendDaemonRequest } from "../rpc/client.ts";
import { startDaemon } from "../rpc/daemon.ts";
import { waitForStreamDelta } from "../session/helpers.ts";

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
}

/** Selftest assertions for fast TUI no-op, fallback prompt settle, batch expect, and daemon fixes. */
export async function runFastFailPtyChecks(): Promise<void> {
  // 0. Container exec wrapper unwrapping keeps docker flags separate from inner profile flags
  const dockerGdbWrapped = [
    "docker",
    "exec",
    "-i",
    "-t",
    "-u",
    "root",
    "-w",
    "/data",
    "cid123",
    "gdb",
    "./ch01",
  ];
  const parts = splitContainerExecWrapper(dockerGdbWrapped);
  assert(
    parts !== null && parts.container === "cid123" && parts.innerArgv[0] === "gdb",
    `splitContainerExecWrapper failed: ${JSON.stringify(parts)}`,
  );
  const gdbDockerProf = resolveProfile("auto", dockerGdbWrapped);
  assert(
    gdbDockerProf.name === "gdb" &&
      gdbDockerProf.argv[0] === "docker" &&
      gdbDockerProf.argv[1] === "exec",
    `docker wrapped gdb head invalid: ${JSON.stringify(gdbDockerProf.argv)}`,
  );
  const cidIdx = gdbDockerProf.argv.indexOf("cid123");
  assert(cidIdx > 2, `missing container id in docker argv: ${JSON.stringify(gdbDockerProf.argv)}`);
  assert(
    gdbDockerProf.argv.slice(2, cidIdx).includes("GDBHISTFILE=/dev/null") &&
      gdbDockerProf.argv[cidIdx + 1] === "gdb" &&
      gdbDockerProf.argv.slice(cidIdx + 2).includes("-q"),
    `gdb flags or -e env misplaced around container id: ${JSON.stringify(gdbDockerProf.argv)}`,
  );
  const pyDockerProf = resolveProfile("python", [
    "docker",
    "exec",
    "-it",
    "-w",
    "/data",
    "cid123",
    "python3",
    "-i",
  ]);
  const pyCidIdx = pyDockerProf.argv.indexOf("cid123");
  assert(
    pyCidIdx > 2 &&
      pyDockerProf.argv.slice(2, pyCidIdx).includes("PYTHON_BASIC_REPL=1") &&
      pyDockerProf.argv[pyCidIdx + 1] === "python3" &&
      pyDockerProf.argv[pyCidIdx + 2] === "-u",
    `python docker wrap invalid: ${JSON.stringify(pyDockerProf.argv)}`,
  );

  // 1. fallbackPromptRegex settles in ~40ms even when idleMs=180
  const gdbProf = resolveProfile("gdb", ["gdb", "./a.out"]);
  const tFallback0 = Date.now();
  const fallbackRes = await waitForStreamDelta(
    {
      getSlice: () => "ok\n<<CM_PTY_GDB>> ",
      isEof: () => false,
      getExitCode: () => null,
      getMode: () => "stream",
      getSyncEndCount: () => 0,
      addWaiter: () => {},
      removeWaiter: () => {},
    },
    0,
    {
      promptRegex: /NEVER_MATCHES/,
      fallbackPromptRegex: gdbProf.promptRegex,
      timeoutMs: 2000,
      idleMs: 180,
      requireInitialByte: true,
    },
  );
  const fallbackElapsed = Date.now() - tFallback0;
  assert(
    fallbackRes.timedOut === true && fallbackElapsed < 120,
    `fallback settle should be fast (<120ms), got ${fallbackElapsed}ms`,
  );

  // 2. alt-screen isActionDriven 0-byte noOpSilenceMs cap
  const tNoOp0 = Date.now();
  const noOpRes = await waitForStreamDelta(
    {
      getSlice: () => "",
      isEof: () => false,
      getExitCode: () => null,
      getMode: () => "alt-screen",
      getSyncEndCount: () => 0,
      hasGridContent: () => true,
      addWaiter: () => {},
      removeWaiter: () => {},
    },
    0,
    {
      promptRegex: null,
      timeoutMs: 4000,
      idleMs: 140,
      requireInitialByte: true,
      isActionDriven: true,
      noOpSilenceMs: 120,
    },
  );
  const noOpElapsed = Date.now() - tNoOp0;
  assert(
    noOpRes.timedOut === false && noOpElapsed < 350,
    `no-op silence should finish quickly without timeout, got timedOut=${noOpRes.timedOut} ${noOpElapsed}ms`,
  );

  // 3. Batch send last-line expect, exited fast error+fix, invalid regex error+fix
  const base = os.tmpdir();
  mkdirSync(base, { recursive: true });
  const sock = path.join(base, `cmpff-${process.pid}-${Date.now()}.sock`);
  const logDir = resolveLogDir(sock);
  const daemon = await startDaemon({ socketPath: sock, idleExitMs: 15_000, exitOnStop: false });
  try {
    const badRegex = await sendDaemonRequest(
      sock,
      {
        action: "open",
        profile: "raw",
        argv: ["bash", "-c", "cat"],
        cwd: process.cwd(),
        prompt: "[unclosed",
      },
      { autoSpawn: false },
    );
    assert(
      !badRegex.ok && badRegex.code === "USAGE" && typeof badRegex.fix === "string",
      `invalid prompt regex missing fix: ${JSON.stringify(badRegex)}`,
    );

    const openRes = await sendDaemonRequest(
      sock,
      {
        action: "open",
        id: "ff1",
        profile: "raw",
        argv: ["bash", "-c", "PS1='FF> ' exec bash --norc --noprofile -i"],
        cwd: process.cwd(),
        prompt: "FF>\\s*$",
        timeoutMs: 3000,
      },
      { autoSpawn: false },
    );
    assert(openRes.ok && openRes.kind === "step", "fast-fail open failed");

    const batchRes = await sendDaemonRequest(
      sock,
      {
        action: "send",
        id: "ff1",
        command: "echo INTERMEDIATE_ONLY\necho FINAL_TARGET",
        expect: "FINAL_TARGET",
        timeoutMs: 3000,
      },
      { autoSpawn: false },
    );
    assert(
      batchRes.ok &&
        batchRes.kind === "step" &&
        !batchRes.step.timedOut &&
        batchRes.step.output.includes("FINAL_TARGET"),
      `batch last-line expect failed: ${JSON.stringify(batchRes)}`,
    );

    const badExpect = await sendDaemonRequest(
      sock,
      { action: "send", id: "ff1", command: "echo ok", expect: "[unclosed" },
      { autoSpawn: false },
    );
    assert(
      !badExpect.ok && badExpect.code === "USAGE" && typeof badExpect.fix === "string",
      `invalid expect regex missing fix: ${JSON.stringify(badExpect)}`,
    );

    await sendDaemonRequest(
      sock,
      { action: "send", id: "ff1", command: "exit 0", timeoutMs: 2000 },
      { autoSpawn: false },
    );
    const tExit0 = Date.now();
    const afterExit = await sendDaemonRequest(
      sock,
      { action: "send", id: "ff1", command: "echo dead" },
      { autoSpawn: false },
    );
    assert(
      !afterExit.ok && typeof afterExit.fix === "string" && Date.now() - tExit0 < 200,
      `exited send should fail fast with fix: ${JSON.stringify(afterExit)}`,
    );
    await sendDaemonRequest(sock, { action: "close", id: "ff1" }, { autoSpawn: false });
  } finally {
    await daemon.stop();
    rmSync(sock, { force: true });
    rmSync(logDir, { recursive: true, force: true });
  }
}
