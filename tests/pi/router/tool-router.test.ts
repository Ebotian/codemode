import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
  ToolCallEvent,
} from "@earendil-works/pi-coding-agent";
import { CmPiClient } from "../../../integrations/pi/codemode/src/gate/client.ts";
import {
  CodemodeExemptionTracker,
  createGateToolCallHandler,
} from "../../../integrations/pi/codemode/src/gate/handlers.ts";
import { PolicyController } from "../../../integrations/pi/codemode/src/gate/policy.ts";
import { buildDaemonPayload } from "../../../integrations/pi/codemode/src/pty/core.ts";
import {
  checkBashShouldUsePty,
  checkPtyShouldUseBash,
  PtyStepCache,
  SessionToolRouter,
} from "../../../integrations/pi/codemode/src/router/router.ts";
import { resolveTmpBase } from "../../../scripts/verify/pi/env.ts";

const DIST_CM = path.resolve(import.meta.dir, "../../../dist/cm");

describe("tool-router daily CLI safety and routing precision", () => {
  test("ignores quoted multiline strings and heredocs that mention TUI or debugger names", () => {
    const commitCmd = `git commit -m "fix parser\nless noise in logs\ngdb support"`;
    expect(checkBashShouldUsePty(commitCmd)).toBeNull();

    const pyInline = `python3 -c "import sys\nless = 1\ntop = 2\nprint(less + top)"`;
    expect(checkBashShouldUsePty(pyInline)).toBeNull();

    const heredoc = `cat <<'EOF' > /tmp/x\npython3\nvim\ngdb ./a\nEOF`;
    expect(checkBashShouldUsePty(heredoc)).toBeNull();

    const router = new SessionToolRouter();
    expect(
      router.takeBashResultHint("h1", `cat <<'EOF' > /tmp/note\ngdb -batch ./a\nEOF`),
    ).toBeNull();
    expect(router.takeBashResultHint("h2", commitCmd)).toBeNull();
  });

  test("only treats python -i before script target as interactive", () => {
    expect(checkBashShouldUsePty("python3 convert.py -i input.json -o output.json")).toBeNull();
    expect(checkPtyShouldUseBash(["python3", "convert.py", "-i", "input.json"])?.code).toBe(
      "ROUTE_BASH",
    );

    expect(checkBashShouldUsePty("python3")?.code).toBe("ROUTE_PTY");
    expect(checkBashShouldUsePty("python3 -i convert.py")?.code).toBe("ROUTE_PTY");
    expect(checkPtyShouldUseBash(["python3"])).toBeNull();
    expect(checkPtyShouldUseBash(["python3", "-i", "convert.py"])).toBeNull();
    expect(checkBashShouldUsePty("python3 -m pdb script.py")?.code).toBe("ROUTE_PTY");
  });

  test("allows non-interactive TUI flags, subcommands, and piped pagers while routing interactive TUIs", () => {
    for (const allowed of [
      "less --version",
      "vim --version",
      "nvim --headless +q",
      "top -v",
      "tracexec --help",
      "tracexec log -- ls",
      "ncdu -o out.json .",
      "glances --stdout cpu.total",
      "git log -n 5 | less",
    ]) {
      expect(checkBashShouldUsePty(allowed)).toBeNull();
    }

    for (const routed of ["less a.txt", "vim a.txt", "top", "tracexec tui -- ls", "ncdu"]) {
      expect(checkBashShouldUsePty(routed)?.code).toBe("ROUTE_PTY");
    }
  });

  test("only fires ROUTE_PTY on active python pty/pexpect executions, not heredoc file writes, and allows profile:'raw' python in cm_pty", () => {
    const fileWriteHeredoc = [
      "cd /tmp/pwn && cat > ov.py <<'PYEOF'",
      "import pty",
      "m, s = pty.openpty()",
      "PYEOF",
    ].join("\n");
    expect(checkBashShouldUsePty(fileWriteHeredoc)).toBeNull();
    expect(checkBashShouldUsePty('git commit -m "avoid pty.openpty false positive"')).toBeNull();
    expect(checkBashShouldUsePty('rg "pty.openpty" src/')).toBeNull();
    expect(
      checkBashShouldUsePty("python3 - <<'EOF'\nimport pty\npty.spawn('/bin/sh')\nEOF")?.code,
    ).toBe("ROUTE_PTY");

    expect(checkPtyShouldUseBash(["python3", "listen1099.py"])?.code).toBe("ROUTE_BASH");
    expect(checkPtyShouldUseBash(["python3", "listen1099.py"], "auto")?.code).toBe("ROUTE_BASH");
    expect(checkPtyShouldUseBash(["python3", "listen1099.py"], "raw")).toBeNull();
    const rawPayload = buildDaemonPayload(
      { action: "open", profile: "raw", argv: ["python3", "listen1099.py"] },
      "/tmp",
    );
    expect(rawPayload.ok).toBe(true);
  });

  test("PtyStepCache skips raw profile, explicit wait reads, interrupt, and non-cm_pty tool calls", async () => {
    const cache = new PtyStepCache();
    cache.record("rev", {
      action: "open",
      profile: "raw",
      state: "ready",
      output: "Listening on 0.0.0.0 4444",
    });
    expect(cache.tryShortCircuitRead("rev")).toBeNull();

    cache.record("g1", {
      action: "send",
      profile: "gdb",
      state: "ready",
      output: "0x401000",
    });
    expect(cache.tryShortCircuitRead("g1", undefined, true)).toBeNull();
    expect(cache.tryShortCircuitRead("g1", undefined, false)?.output).toBe("0x401000");

    cache.record("g1", { action: "send", profile: "gdb", state: "ready", output: "ok" });
    cache.syncAfterStep("interrupt", { id: "g1" }, { ok: true, id: "g1" });
    expect(cache.tryShortCircuitRead("g1")).toBeNull();

    const dir = mkdtempSync(path.join(resolveTmpBase(), "router-cache-"));
    const client = new CmPiClient(DIST_CM);
    try {
      const fakePi = {
        getFlag: () => undefined,
        registerCommand: () => undefined,
        registerFlag: () => undefined,
        appendEntry: () => undefined,
        on: () => undefined,
      } as unknown as ExtensionAPI;
      const handler = createGateToolCallHandler({
        pi: fakePi,
        client,
        policyCtrl: new PolicyController(fakePi),
        router: new SessionToolRouter(),
        exemptions: new CodemodeExemptionTracker(),
        ptyStepCache: cache,
      });
      cache.record("g2", { action: "send", profile: "gdb", state: "ready", output: "cached" });
      const res = await handler(
        {
          toolName: "codemode",
          toolCallId: "cm-clr",
          input: { code: 'await tools.bash({ command: "echo hi" });' },
        } as unknown as ToolCallEvent,
        {
          cwd: dir,
          hasUI: false,
          ui: { notify: () => undefined },
          sessionManager: { getBranch: () => [] },
        } as unknown as ExtensionContext,
      );
      expect(res).toBeUndefined();
      expect(cache.tryShortCircuitRead("g2")).toBeNull();
    } finally {
      client.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
