import { rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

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

const FORBIDDEN_CONTROL_KEYS = ["level", "kind", "rule", "span", "notes", "repro"] as const;

function isPureAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x09 || code === 0x0a) continue;
    if (code >= 0x20 && code <= 0x7e) continue;
    return false;
  }
  return true;
}

export function validateControlJsonl(
  text: string,
  expectedMode?: "blocked" | "hint",
): {
  readonly ok: boolean;
  readonly codes: string[];
  readonly error?: string;
} {
  if (text.length === 0) return { ok: false, codes: [], error: "empty text" };
  if (!isPureAscii(text)) return { ok: false, codes: [], error: "non-ASCII characters" };
  const codes: string[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.length === 0) return { ok: false, codes, error: `blank line at ${i}` };
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, codes, error: `invalid JSON at line ${i}: ${msg}` };
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { ok: false, codes, error: `line ${i} is not JSON object` };
    }
    const obj = parsed as Record<string, unknown>;
    for (const badKey of FORBIDDEN_CONTROL_KEYS) {
      if (badKey in obj) {
        return { ok: false, codes, error: `forbidden key '${badKey}' at line ${i}` };
      }
    }
    const isBlocked = obj.blocked === true;
    const isHint = obj.hint === true;
    if (isBlocked === isHint) {
      return {
        ok: false,
        codes,
        error: `line ${i} must set exactly one of blocked:true or hint:true`,
      };
    }
    if (expectedMode === "blocked" && !isBlocked) {
      return { ok: false, codes, error: `line ${i} expected blocked:true` };
    }
    if (expectedMode === "hint" && !isHint) {
      return { ok: false, codes, error: `line ${i} expected hint:true` };
    }
    if (obj.truncated === true) {
      if (!isBlocked || typeof obj.omitted !== "number") {
        return { ok: false, codes, error: `invalid truncated row at line ${i}` };
      }
      continue;
    }
    if (typeof obj.code === "string") {
      if (typeof obj.reason !== "string" || obj.reason.length === 0) {
        return { ok: false, codes, error: `missing reason at line ${i}` };
      }
      codes.push(obj.code);
    } else if (!isBlocked || typeof obj.note !== "string" || obj.note.length === 0) {
      return { ok: false, codes, error: `missing code or blocked note at line ${i}` };
    }
  }
  return { ok: true, codes };
}

export function validateTagLines(text: string): {
  readonly ok: boolean;
  readonly tags: ReadonlyMap<string, string>;
  readonly error?: string;
} {
  const tags = new Map<string, string>();
  if (text.length === 0) return { ok: false, tags, error: "empty text" };
  if (!isPureAscii(text)) return { ok: false, tags, error: "non-ASCII characters" };
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const m = /^([a-z]+): (.+)$/.exec(line);
    if (m === null) return { ok: false, tags, error: `malformed tag line ${i}: ${line}` };
    if (
      line.includes("{") ||
      line.includes('"level"') ||
      line.includes("hookGate") ||
      /\b(?:MUST|SHOULD)\b/.test(line)
    ) {
      return { ok: false, tags, error: `forbidden config token in tag line ${i}: ${line}` };
    }
    const tag = m[1] ?? "";
    const body = m[2] ?? "";
    if (tags.has(tag)) return { ok: false, tags, error: `duplicate tag '${tag}'` };
    tags.set(tag, body);
  }
  return { ok: true, tags };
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
  const callGate = async (toolName: string, input: Record<string, unknown>, toolCallId = "t1") => {
    for (const fn of toolCallHandlers) {
      const r = await fn({ type: "tool_call", toolCallId, toolName, input }, mockCtx);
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

  const toolResultHandlers = handlers.get("tool_result") ?? [];
  const callResult = async (toolCallId: string, text: string) => {
    for (const fn of toolResultHandlers) {
      const r = await fn(
        {
          type: "tool_result",
          toolCallId,
          toolName: "bash",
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
