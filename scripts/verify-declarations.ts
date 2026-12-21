import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildDaemonPayload,
  CM_PTY_OUTPUT_VALIDATORS,
  executeCmPtyCore,
  validateCmPtyInputSchema,
  validateCmPtyOutputSchema,
} from "../integrations/pi/codemode/extensions/cm-pty-core.ts";
import { PtySocketClient } from "../integrations/pi/codemode/extensions/pty-socket-client.ts";
import {
  buildShortCircuitReadStructured,
  checkBashShouldUsePty,
  checkPtyShouldUseBash,
  PtyStepCache,
  type RouteDecision,
  SessionToolRouter,
} from "../integrations/pi/codemode/extensions/tool-router.ts";
import { verifyGateDeclarationsLive } from "./verify-declarations-gate.ts";
import { assert, ROOT_DIR, verifyCmPtyInputBijection } from "./verify-declarations-schema.ts";
import { verifyW203AndW204FixesLive } from "./verify-declarations-w203.ts";
import { validateControlJsonl } from "./verify-pi-live.ts";

async function verifyLiveDaemonOutputBijectionAndRoutes(): Promise<{
  readonly observedOutputFields: number;
  readonly executedRoutes: number;
}> {
  const tmpBase = process.env.TMPDIR ?? os.tmpdir();
  const workDir = mkdtempSync(path.join(tmpBase, "cm-verif-pty-"));
  const sockPath = path.join(workDir, "v.sock");
  const prevSock = process.env.CM_PTY_SOCKET;
  process.env.CM_PTY_SOCKET = sockPath;

  const ptyBin = path.join(ROOT_DIR, "dist/cm-pty");
  const ptyClient = new PtySocketClient(ptyBin);
  const stepCache = new PtyStepCache();
  const observedKeys = new Set<string>();

  const callPty = async (input: Record<string, unknown>): Promise<Record<string, unknown>> => {
    assert(
      validateCmPtyInputSchema(input),
      `cm_pty call failed cmPtyParamsSchema: ${JSON.stringify(input)}`,
    );
    const res = await executeCmPtyCore(input, workDir, ptyClient, stepCache);
    const structured = res.structured as unknown as Record<string, unknown>;
    assert(
      validateCmPtyOutputSchema(structured),
      `Runtime cm_pty output violated cmPtyOutputSchema: ${JSON.stringify(structured)}`,
    );
    for (const [k, v] of Object.entries(structured)) {
      if (v !== undefined) observedKeys.add(k);
    }
    return structured;
  };

  try {
    const cFile = path.join(workDir, "tiny.c");
    const binFile = path.join(workDir, "tiny_bin");
    const pyFile = path.join(workDir, "tiny_script.py");
    writeFileSync(cFile, "int main(void) { return 0; }\n", "utf8");
    writeFileSync(pyFile, "x = 41 + 1\nprint(x)\n", "utf8");
    const gccRes = Bun.spawnSync(["gcc", "-g", "-O0", cFile, "-o", binFile]);
    assert(gccRes.exitCode === 0, "gcc failed building tiny_bin");

    await callPty({ action: "open", id: "py1", profile: "python", argv: ["python3"] });
    const healthySend = await callPty({ action: "send", id: "py1", command: "1 + 1" });
    assert(healthySend.ok === true, `healthy send failed: ${JSON.stringify(healthySend)}`);
    for (const omitted of ["truncated", "omittedLines", "timedOut", "exitCode", "logCommand"]) {
      assert(
        !(omitted in healthySend),
        `healthy send must omit default field '${omitted}': ${JSON.stringify(healthySend)}`,
      );
    }
    const truncSend = await callPty({
      action: "send",
      id: "py1",
      command: 'print("\\n".join(f"row-{i}" for i in range(60)))',
      maxLines: 10,
    });
    assert(
      truncSend.truncated === true &&
        typeof truncSend.omittedLines === "number" &&
        truncSend.omittedLines > 0 &&
        typeof truncSend.logCommand === "string" &&
        truncSend.logCommand.includes("cm-pty log py1 --lines "),
      `expected real truncation on 60-line send: ${JSON.stringify(truncSend)}`,
    );
    const timeoutSend = await callPty({
      action: "send",
      id: "py1",
      command: "2 + 2",
      expect: "__never_match__",
      timeoutMs: 80,
    });
    assert(
      timeoutSend.timedOut === true && timeoutSend.ok === false,
      `expected timedOut=true on unmatched expect: ${JSON.stringify(timeoutSend)}`,
    );
    await callPty({ action: "read", id: "py1" });
    await callPty({ action: "read", id: "py1", idleMs: 50, timeoutMs: 250 });
    await callPty({ action: "status", id: "py1" });
    await callPty({ action: "list" });
    await callPty({ action: "log", id: "py1", lines: "1-5" });
    await callPty({ action: "repro", id: "py1" });
    await callPty({ action: "interrupt", id: "py1" });
    const exitSend = await callPty({ action: "send", id: "py1", command: "raise SystemExit(0)" });
    assert(
      typeof exitSend.exitCode === "number" && Number.isInteger(exitSend.exitCode),
      `expected integer exitCode on exited python session: ${JSON.stringify(exitSend)}`,
    );
    await callPty({ action: "close", id: "py1" });

    // Factual + counterfactual verification for cm_pty open cwd
    const subDir = path.join(workDir, "sub_cwd");
    mkdirSync(subDir, { recursive: true });
    await callPty({
      action: "open",
      id: "pycwd",
      profile: "python",
      cwd: subDir,
      argv: ["python3"],
    });
    const cwdSend = await callPty({
      action: "send",
      id: "pycwd",
      command: "import os; print(os.getcwd())",
    });
    assert(
      cwdSend.ok === true && String(cwdSend.output).includes(subDir),
      `cm_pty open cwd factual mismatch: expected ${subDir}, got ${JSON.stringify(cwdSend)}`,
    );
    const cwdStatus = await callPty({ action: "status", id: "pycwd" });
    assert(
      cwdStatus.cwd === subDir,
      `cm_pty status.cwd mismatch: expected ${subDir}, got ${JSON.stringify(cwdStatus)}`,
    );
    await callPty({ action: "close", id: "pycwd" });
    const badCwdOpen = await callPty({
      action: "open",
      id: "pybadcwd",
      profile: "python",
      cwd: path.join(workDir, "does-not-exist"),
      argv: ["python3"],
    });
    assert(
      badCwdOpen.ok === false &&
        typeof badCwdOpen.error === "string" &&
        badCwdOpen.error.length > 0,
      `cm_pty nonexistent cwd counterfactual should fail cleanly: ${JSON.stringify(badCwdOpen)}`,
    );
    await callPty({ action: "close", id: "pybadcwd" });

    // Factual + counterfactual verification for cm_pty open cols/rows
    await callPty({
      action: "open",
      id: "pydim",
      profile: "python",
      cols: 200,
      rows: 50,
      argv: ["python3"],
    });
    const dimSend = await callPty({
      action: "send",
      id: "pydim",
      command: "import os; s = os.get_terminal_size(); print(s.columns, s.lines)",
    });
    assert(
      dimSend.ok === true && String(dimSend.output).includes("200 50"),
      `cm_pty open cols/rows terminal size mismatch: ${JSON.stringify(dimSend)}`,
    );
    const dimScreen = await callPty({ action: "screen", id: "pydim" });
    assert(
      dimScreen.cols === 200 && dimScreen.rows === 50,
      `cm_pty screen cols/rows mismatch: ${JSON.stringify(dimScreen)}`,
    );
    await callPty({ action: "close", id: "pydim" });
    let badColsRejected = false;
    try {
      await callPty({
        action: "open",
        id: "pybadcols",
        profile: "python",
        cols: 0,
        argv: ["python3"],
      });
    } catch {
      badColsRejected = true;
    }
    assert(badColsRejected, "cm_pty open cols=0 counterfactual must fail cleanly");

    await callPty({ action: "open", id: "tui1", profile: "tui", argv: ["less", pyFile] });
    await callPty({ action: "resize", id: "tui1", cols: 90, rows: 28 });
    await callPty({ action: "screen", id: "tui1", full: true });
    await callPty({ action: "key", id: "tui1", keys: ["q"] });
    await callPty({ action: "close", all: true });
    await callPty({ action: "status", id: "nonexistent-session" });

    const declaredOutputKeys = Object.keys(CM_PTY_OUTPUT_VALIDATORS).sort();
    const observedSorted = [...observedKeys].sort();
    assert(
      JSON.stringify(observedSorted) === JSON.stringify(declaredOutputKeys),
      `cmPtyOutputSchema bijection mismatch:\ndeclaredOnly=${declaredOutputKeys.filter((k) => !observedKeys.has(k)).join(",")}\nobservedOnly=${observedSorted.filter((k) => !declaredOutputKeys.includes(k)).join(",")}`,
    );

    const routeDecisions: RouteDecision[] = [];
    const mustPush = (d: RouteDecision | null, label: string): void => {
      if (d === null) throw new Error(`Expected RouteDecision for ${label}`);
      routeDecisions.push(d);
    };

    mustPush(checkBashShouldUsePty("python3 -c 'import pty; pty.spawn(\"/bin/sh\")'"), "pty.spawn");
    mustPush(checkBashShouldUsePty(`less ${pyFile}`), "less");
    if (Bun.which("top") !== null) mustPush(checkBashShouldUsePty("top"), "top");
    if (Bun.which("gdb") !== null) mustPush(checkBashShouldUsePty("gdb ./tiny_bin"), "gdb");
    mustPush(checkBashShouldUsePty("python3"), "python3-repl");
    mustPush(checkBashShouldUsePty("python3 -m pdb tiny_script.py"), "pdb");
    mustPush(checkPtyShouldUseBash(["file", binFile]), "route-bash-file");
    if (Bun.which("gdb") !== null) {
      mustPush(
        checkPtyShouldUseBash(["gdb", "-q", "-batch", "-ex", "info files", binFile]),
        "route-bash-gdb-batch",
      );
    }
    if (Bun.which("r2") !== null) {
      mustPush(checkPtyShouldUseBash(["r2", "-q", "-c", "i", binFile]), "route-bash-r2");
    }
    mustPush(checkPtyShouldUseBash(["python3", pyFile]), "route-bash-py-script");
    if (Bun.which("sqlite3") !== null) {
      mustPush(
        checkPtyShouldUseBash(["sqlite3", path.join(workDir, "t.db"), "SELECT 42;"]),
        "route-bash-sqlite3",
      );
    }
    if (Bun.which("gdb") !== null) {
      const sRouter = new SessionToolRouter();
      assert(sRouter.takeBashResultHint("c1", `gdb -batch -ex q ${binFile}`) === null, "1st batch");
      mustPush(sRouter.takeBashResultHint("c2", `gdb -batch -ex q ${binFile}`), "route-batch-gdb");
    }

    const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (
      arg: string,
      body: string,
    ) => (tools: Record<string, unknown>) => Promise<unknown>;

    const liveTools = {
      cm_pty: async (args: Record<string, unknown>) => {
        const patched =
          args.action === "open" &&
          Array.isArray(args.argv) &&
          args.argv.length === 1 &&
          args.argv[0] === "less"
            ? { ...args, argv: ["less", pyFile] }
            : args;
        const out = await callPty(patched);
        assert(out.ok === true, `Verbatim route cm_pty failed: ${JSON.stringify(out)}`);
        return out;
      },
      bash: async (args: Record<string, unknown>) => {
        const keys = Object.keys(args);
        assert(
          keys.every((k) => k === "command" || k === "timeout") && typeof args.command === "string",
          `Invalid tools.bash parameters in route fix: ${JSON.stringify(args)}`,
        );
        const proc = Bun.spawnSync(["bash", "-ec", args.command as string], {
          cwd: workDir,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        });
        assert(proc.exitCode === 0, `Verbatim route bash failed: ${args.command}`);
        return {
          exit_code: proc.exitCode,
          output: proc.stdout.toString(),
          truncated: false,
          wall_time_seconds: 0.01,
        };
      },
    };

    const scRead = buildShortCircuitReadStructured("py1", {
      action: "send",
      state: "ready",
      output: "ok",
    });
    assert(
      !("timedOut" in scRead),
      `short-circuit read must omit timedOut: ${JSON.stringify(scRead)}`,
    );
    const routeBashPayload = buildDaemonPayload(
      { action: "open", argv: ["file", binFile] },
      workDir,
    );
    assert(
      !routeBashPayload.ok &&
        routeBashPayload.error.startsWith("ROUTE_BASH: ") &&
        !routeBashPayload.error.includes('{"blocked"'),
      `cm_pty open file must reject cleanly with ROUTE_BASH prefix: ${JSON.stringify(routeBashPayload)}`,
    );

    let executedRoutes = 0;
    for (const d of routeDecisions) {
      const mode = d.code === "ROUTE_BATCH" ? "hint" : "blocked";
      const rc = validateControlJsonl(JSON.stringify(d), mode);
      assert(rc.ok, `Route ${d.code} failed control JSONL check: ${rc.error ?? "unknown"}`);
      const boundFix = d.fix.replaceAll("<target>", binFile).replaceAll("<script>", pyFile);
      const runner = new AsyncFunction("tools", boundFix);
      const output = await runner(liveTools);
      assert(typeof output === "string", `Route ${d.code} fix did not return string output`);
      await callPty({ action: "close", all: true });
      executedRoutes++;
    }

    return { observedOutputFields: observedKeys.size, executedRoutes };
  } finally {
    ptyClient.close();
    Bun.spawnSync([ptyBin, "--socket", sockPath, "daemon-stop", "--json"], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    if (prevSock === undefined) delete process.env.CM_PTY_SOCKET;
    else process.env.CM_PTY_SOCKET = prevSock;
    rmSync(workDir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const pairChecks = verifyCmPtyInputBijection();
  const gateChecks = verifyGateDeclarationsLive();
  const livePty = await verifyLiveDaemonOutputBijectionAndRoutes();
  const w203Count = verifyW203AndW204FixesLive();
  process.stdout.write(
    `verify-declarations: ok (cm_pty_param_pairs=${pairChecks}, gate_checks=${gateChecks}, cm_pty_output_fields=${livePty.observedOutputFields}, live_routes=${livePty.executedRoutes}, live_w203_fixes=${w203Count})\n`,
  );
}

await main();
