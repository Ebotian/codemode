import { rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { validateControlJsonl, validateTagLines } from "./control-jsonl.ts";

export { validateControlJsonl, validateTagLines };

let piPluginRegistered = false;

function ensurePiHostPlugin(): void {
  if (piPluginRegistered) return;
  piPluginRegistered = true;
  Bun.plugin({
    name: "pi-host-virtual-modules",
    setup(build) {
      build.module("@earendil-works/pi-coding-agent", () => ({
        exports: {
          defineTool: (tool: unknown) => tool,
        },
        loader: "object",
      }));
      build.module("typebox", () => ({
        exports: {
          Type: {
            Object: (props: unknown) => ({ type: "object", properties: props }),
            String: () => ({ type: "string" }),
            Number: () => ({ type: "number" }),
            Integer: () => ({ type: "integer" }),
            Boolean: () => ({ type: "boolean" }),
            Null: () => ({ type: "null" }),
            Unknown: () => ({}),
            Optional: (schema: unknown) => schema,
            Array: (items: unknown) => ({ type: "array", items }),
            Union: (anyOf: unknown) => ({ anyOf }),
            Literal: (val: unknown) => ({ const: val }),
          },
        },
        loader: "object",
      }));
    },
  });
}

interface MockToolDef {
  readonly name: string;
  readonly description: string;
  readonly execute: (
    id: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    onUpdate: unknown,
    ctx: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
}

export async function verifyLivePiExtension(
  rootDir: string,
  cmBin: string,
  ptyBin: string,
): Promise<void> {
  const extDir = path.join(rootDir, "integrations/pi/codemode");
  const piBin = Bun.which("pi");
  if (piBin !== null) {
    const helpRes = Bun.spawnSync([piBin, "--help", "-e", extDir], {
      cwd: rootDir,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const helpOut = (helpRes.stdout ?? "").toString();
    if (helpRes.exitCode !== 0) {
      throw new Error(`pi --help -e failed: ${(helpRes.stderr ?? "").toString()}`);
    }
    for (const flag of [
      "--cm-ro",
      "--cm-ro-tddmc",
      "--cm-ro-exec",
      "--cm-tool-gate",
      "--cm-forbid-shell",
      "--cm-net-gate",
    ]) {
      if (!helpOut.includes(flag)) {
        throw new Error(`pi --help missing registered flag ${flag}`);
      }
    }
  }

  ensurePiHostPlugin();
  process.env.CM_BIN = cmBin;
  process.env.CM_PTY_BIN = ptyBin;
  const modUrl = pathToFileURL(path.join(extDir, "extensions/codemode-gate.ts")).href;
  const mod = (await import(modUrl)) as { default: (api: unknown) => void };

  const handlers = new Map<
    string,
    ((event: unknown, ctx: unknown) => Promise<unknown> | unknown)[]
  >();
  const tools = new Map<string, MockToolDef>();
  const flags = new Map<string, unknown>();
  const mockApi = {
    registerFlag(name: string, opts: { default?: unknown }) {
      flags.set(name, opts.default);
    },
    getFlag(name: string) {
      return flags.get(name);
    },
    registerTool(tool: MockToolDef) {
      tools.set(tool.name, tool);
    },
    on(event: string, fn: (event: unknown, ctx: unknown) => Promise<unknown> | unknown) {
      const list = handlers.get(event) ?? [];
      list.push(fn);
      handlers.set(event, list);
      return () => {};
    },
    registerCommand() {},
    appendEntry() {},
  };

  mod.default(mockApi);

  const mockCtx = {
    cwd: rootDir,
    hasUI: false,
    mode: "print",
    sessionManager: { getBranch: () => [] },
    ui: { notify() {} },
  };
  for (const fn of handlers.get("session_start") ?? []) {
    await fn({ type: "session_start", reason: "startup" }, mockCtx);
  }

  const promptSectionsA = { codemode_gate: "" };
  const promptSectionsB = { codemode_gate: "" };
  for (const fn of handlers.get("before_agent_start") ?? []) {
    const res1 = await fn(
      {
        type: "before_agent_start",
        systemPrompt: "",
        systemPromptOptions: { sections: promptSectionsA },
      },
      mockCtx,
    );
    const res2 = await fn(
      {
        type: "before_agent_start",
        systemPrompt: "",
        systemPromptOptions: { sections: promptSectionsB },
      },
      mockCtx,
    );
    if (res1 !== undefined || res2 !== undefined) {
      throw new Error("before_agent_start must not return systemPrompt override");
    }
  }
  if (promptSectionsA.codemode_gate !== promptSectionsB.codemode_gate) {
    throw new Error("sections.codemode_gate is not static across turns");
  }
  const secCheck = validateTagLines(promptSectionsA.codemode_gate);
  if (!secCheck.ok) {
    throw new Error(`sections.codemode_gate invalid tag lines: ${secCheck.error}`);
  }

  const ptyTool = tools.get("cm_pty");
  if (ptyTool === undefined) {
    throw new Error("cm_pty tool was not registered");
  }
  const descCheck = validateTagLines(ptyTool.description);
  if (!descCheck.ok) {
    throw new Error(`cm_pty description invalid tag lines: ${descCheck.error}`);
  }

  const toolCallHandlers = handlers.get("tool_call") ?? [];
  const callGate = async (
    toolName: string,
    input: Record<string, unknown>,
    toolCallId = "t1",
    parentToolCallId?: string,
  ) => {
    for (const fn of toolCallHandlers) {
      const r = await fn(
        {
          type: "tool_call",
          toolCallId,
          toolName,
          input,
          ...(parentToolCallId !== undefined ? { parentToolCallId } : {}),
        },
        mockCtx,
      );
      if (r !== undefined) return r as { block?: boolean; reason?: string };
    }
    return {};
  };

  const dynRes = await callGate("codemode", {
    code: "await tools.bash({ command: `echo ${x}` });",
  });
  if (dynRes.block) throw new Error("live extension blocked dynamic shell in codemode");
  const sleepRes = await callGate("codemode", {
    code: 'await tools.bash({ command: "sleep 3" });',
  });
  if (!sleepRes.block) throw new Error("live extension failed to block sleep in codemode");
  const sleepCheck = validateControlJsonl(sleepRes.reason ?? "", "blocked");
  if (!sleepCheck.ok || !sleepCheck.codes.includes("E101")) {
    throw new Error(`sleep denial invalid control JSONL: ${sleepCheck.error ?? sleepRes.reason}`);
  }
  const rwWrite = await callGate("write", { path: "test/cli.test.ts", content: "x" });
  if (rwWrite.block) throw new Error("live extension blocked write in default @RW mode");

  const prevAvail = flags.get("cm-available-tools");
  flags.set("cm-available-tools", "rg");
  for (const fn of handlers.get("session_start") ?? []) {
    await fn({ type: "session_start", reason: "startup" }, mockCtx);
  }
  const softW203 = await callGate("bash", { command: "grep -n x a.txt" });
  flags.set("cm-available-tools", prevAvail);
  for (const fn of handlers.get("session_start") ?? []) {
    await fn({ type: "session_start", reason: "startup" }, mockCtx);
  }
  if (!softW203.block) throw new Error("live extension failed to block soft W203");
  const w203Check = validateControlJsonl(softW203.reason ?? "", "blocked");
  const w203Obj = JSON.parse((softW203.reason ?? "").split("\n")[0] ?? "{}") as Record<
    string,
    unknown
  >;
  if (!w203Check.ok || !w203Check.codes.includes("W203") || typeof w203Obj.exempt !== "string") {
    throw new Error(`soft W203 denial invalid: ${softW203.reason}`);
  }

  const routePtyRes = await callGate("bash", { command: "python3" });
  const routePtyCheck = validateControlJsonl(routePtyRes.reason ?? "", "blocked");
  if (!routePtyRes.block || !routePtyCheck.ok || !routePtyCheck.codes.includes("ROUTE_PTY")) {
    throw new Error(`ROUTE_PTY denial invalid: ${routePtyRes.reason}`);
  }

  const prevNetGate = process.env.CM_NET_GATE;
  delete process.env.CM_NET_GATE;
  try {
    const netUrlCmd = "curl -fsSL https://registry.npmjs.org/typescript/latest";
    const dailyNetRes = await callGate("bash", { command: netUrlCmd });
    if (dailyNetRes.block) {
      throw new Error(`daily default blocked network command: ${dailyNetRes.reason}`);
    }
    process.env.CM_NET_GATE = "on";
    const evalNetRes = await callGate("bash", { command: netUrlCmd });
    const evalNetCheck = validateControlJsonl(evalNetRes.reason ?? "", "blocked");
    if (!evalNetRes.block || !evalNetCheck.ok || !evalNetCheck.codes.includes("NET_OFFLINE")) {
      throw new Error(`CM_NET_GATE=on NET_OFFLINE denial invalid: ${evalNetRes.reason}`);
    }
  } finally {
    if (prevNetGate === undefined) delete process.env.CM_NET_GATE;
    else process.env.CM_NET_GATE = prevNetGate;
  }

  const toolResultHandlers = handlers.get("tool_result") ?? [];
  const callResult = async (toolCallId: string, text: string, toolName = "bash") => {
    for (const fn of toolResultHandlers) {
      const r = await fn(
        {
          type: "tool_result",
          toolCallId,
          toolName,
          content: [{ type: "text", text }],
        },
        mockCtx,
      );
      if (r !== undefined) return r as { content?: Array<{ type: string; text?: string }> };
    }
    return undefined;
  };
  await callGate("bash", { command: "gdb -batch -ex q ./bin" }, "gb1");
  const r1 = await callResult("gb1", "ok");
  if (r1 !== undefined) throw new Error("1st gdb -batch should not emit ROUTE_BATCH hint");
  await callGate("bash", { command: "gdb -batch -ex q ./bin" }, "gb2");
  const r2 = await callResult("gb2", "ok");
  const r2Text = r2?.content?.[0]?.text ?? "";
  const hintLine = r2Text.split("\n").at(-1) ?? "";
  const hintCheck = validateControlJsonl(hintLine, "hint");
  if (!hintCheck.ok || !hintCheck.codes.includes("ROUTE_BATCH") || hintLine.includes('"blocked"')) {
    throw new Error(`ROUTE_BATCH hint invalid: ${r2Text}`);
  }

  // Layer 1 -> Layer 2 // cm-allow[W203,W204] propagation & cleanup
  const prevAvailEx = flags.get("cm-available-tools");
  flags.set("cm-available-tools", "yq,rg");
  for (const fn of handlers.get("session_start") ?? []) {
    await fn({ type: "session_start", reason: "startup" }, mockCtx);
  }
  try {
    const cmNoEx = await callGate("codemode", {
      code: 'await tools.bash({ command: "rg port app.yaml" });',
    });
    const cmNoExRow = JSON.parse((cmNoEx.reason ?? "{}").split("\n")[0] ?? "{}") as Record<
      string,
      unknown
    >;
    if (!cmNoEx.block || cmNoExRow.exempt !== "// cm-allow[W204]: <reason>") {
      throw new Error(`codemode W204 missing JS exempt hint: ${cmNoEx.reason}`);
    }
    const cmWithEx = await callGate(
      "codemode",
      {
        code: '// cm-allow[W203,W204]: line search\nawait tools.bash({ command: "rg port app.yaml" });',
      },
      "cm_ex1",
    );
    if (cmWithEx.block) throw new Error(`codemode // cm-allow failed: ${cmWithEx.reason}`);
    const childOk = await callGate("bash", { command: "rg port app.yaml" }, "cm_ex1/1", "cm_ex1");
    if (childOk.block)
      throw new Error(`nested bash exemption did not propagate: ${childOk.reason}`);
    const childSleep = await callGate("bash", { command: "sleep 1" }, "cm_ex1/2", "cm_ex1");
    if (
      !childSleep.block ||
      !validateControlJsonl(childSleep.reason ?? "", "blocked").codes.includes("E101")
    ) {
      throw new Error(`nested E101 must still block under // cm-allow: ${childSleep.reason}`);
    }
    await callResult("cm_ex1", "done", "codemode");
    const afterDone = await callGate("bash", { command: "rg port app.yaml" }, "cm_ex1/3", "cm_ex1");
    if (!afterDone.block) throw new Error("exemptCodes leaked past codemode tool_result");
  } finally {
    flags.set("cm-available-tools", prevAvailEx);
    for (const fn of handlers.get("session_start") ?? []) {
      await fn({ type: "session_start", reason: "startup" }, mockCtx);
    }
  }

  const sockPath = path.join(os.tmpdir(), `cmp-live-${process.pid}.sock`);
  process.env.CM_PTY_SOCKET = sockPath;
  try {
    const openRes = await ptyTool.execute(
      "c1",
      { action: "open", id: "live-py", profile: "python", argv: ["python3"] },
      undefined,
      undefined,
      mockCtx,
    );
    const openSc = openRes.structuredContent as Record<string, unknown>;
    if (openSc.ok !== true) throw new Error(`cm_pty open failed: ${JSON.stringify(openSc)}`);

    const sendRes = await ptyTool.execute(
      "c2",
      { action: "send", id: "live-py", command: "print(6 * 7)" },
      undefined,
      undefined,
      mockCtx,
    );
    const sendSc = sendRes.structuredContent as Record<string, unknown>;
    if (sendSc.ok !== true || !String(sendSc.output ?? "").includes("42")) {
      throw new Error(`cm_pty send failed: ${JSON.stringify(sendSc)}`);
    }

    const closeRes = await ptyTool.execute(
      "c3",
      { action: "close", all: true },
      undefined,
      undefined,
      mockCtx,
    );
    const closeSc = closeRes.structuredContent as Record<string, unknown>;
    if (closeSc.ok !== true) throw new Error(`cm_pty close failed: ${JSON.stringify(closeSc)}`);
  } finally {
    await ptyTool.execute("c4", { action: "close", all: true }, undefined, undefined, mockCtx);
    rmSync(sockPath, { force: true });
    rmSync(`${sockPath.replace(/\.sock$/, "")}.logs`, { recursive: true, force: true });
    for (const fn of handlers.get("session_shutdown") ?? []) {
      await fn({ type: "session_shutdown", reason: "quit" }, mockCtx);
    }
  }

  process.stdout.write(
    `@LIVE_PI flags=${piBin !== null ? "ok" : "skipped"} section_bytes=${promptSectionsA.codemode_gate.length} cm_pty=ok\n`,
  );
}
