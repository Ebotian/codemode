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

const VALID_RFC2119 = new Set(["MUST", "MUST NOT", "SHOULD", "SHOULD NOT", "MAY"]);

function isPureAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x09 || code === 0x0a) continue;
    if (code >= 0x20 && code <= 0x7e) continue;
    return false;
  }
  return true;
}

export function validateJsonlRfc2119(text: string): {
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
    if (obj.kind === "truncated") continue;
    if (typeof obj.level !== "string" || !VALID_RFC2119.has(obj.level)) {
      return { ok: false, codes, error: `missing/invalid RFC 2119 level '${String(obj.level)}'` };
    }
    if (typeof obj.rule !== "string" || obj.rule.length === 0) {
      return { ok: false, codes, error: `missing rule at line ${i}` };
    }
    if (typeof obj.code === "string") {
      codes.push(obj.code);
    }
  }
  return { ok: true, codes };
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
  const secCheck = validateJsonlRfc2119(promptSectionsA.codemode_gate);
  if (!secCheck.ok) {
    throw new Error(`sections.codemode_gate invalid JSONL+RFC2119: ${secCheck.error}`);
  }

  const ptyTool = tools.get("cm_pty");
  if (ptyTool === undefined) {
    throw new Error("cm_pty tool was not registered");
  }
  const descCheck = validateJsonlRfc2119(ptyTool.description);
  if (!descCheck.ok) {
    throw new Error(`cm_pty description invalid JSONL+RFC2119: ${descCheck.error}`);
  }

  const toolCallHandlers = handlers.get("tool_call") ?? [];
  const callGate = async (toolName: string, input: Record<string, unknown>) => {
    for (const fn of toolCallHandlers) {
      const r = await fn({ type: "tool_call", toolCallId: "t1", toolName, input }, mockCtx);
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
  const rwWrite = await callGate("write", { path: "test/cli.test.ts", content: "x" });
  if (rwWrite.block) throw new Error("live extension blocked write in default @RW mode");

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
