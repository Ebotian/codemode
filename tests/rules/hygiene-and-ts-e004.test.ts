import { describe, expect, test } from "bun:test";
import { evaluatePiHookInput } from "../../src/cli/hooks/pi/evaluate.ts";
import { DEFAULT_CONFIG } from "../../src/core/config.ts";
import { evaluateCodemode, evaluateCommand } from "../../src/core/engine.ts";

describe("TS E004 isolation, E101 prompt-intent socket pacing, and E104 allowDynamicShell forwarding", () => {
  test("reports TS parse error (never misleading shell E004/E104) on broken codemode JS syntax", () => {
    const brokenCases = [
      "const r = await tools.bash({command: `python3 << 'EOF'\nprint(1)\nEOF\nls -la | head', timeout: 60});\nreturn r.output;",
      "const r = await tools.bash({command: \"echo hi << 'EOF'\n123\nEOF\", timeout: 130});\nreturn r.output;",
      "const r = await tools.bash({command: 'python3 -c \"print(1)\n\"'});\nreturn r.output;",
      "const fs=require(\"fs\"); fs.writeFileSync(\"/tmp/t.log\", String.raw`x`;require('child_process').execSync('id');`);",
    ];
    for (const code of brokenCases) {
      const dec = evaluatePiHookInput(
        JSON.stringify({ cwd: "/workspace", toolName: "codemode", input: { code } }),
      );
      expect(dec.decision).toBe("deny");
      if (dec.decision === "deny") {
        const first = JSON.parse(dec.reason.split("\n")[0] ?? "{}") as {
          code?: string;
          reason?: string;
        };
        expect(first.code).toBe("E004");
        expect(first.reason).toContain("TS parse error:");
      }
    }

    const shellSyntaxErr = evaluateCodemode(
      {
        code: 'const r = await tools.bash({ command: "for x in a&b; do echo $x; done" });\nreturn r.output;',
        cwd: "/workspace",
      },
      DEFAULT_CONFIG,
    );
    expect(shellSyntaxErr.ok).toBe(false);
    expect(shellSyntaxErr.diagnostics[0]?.code).toBe("E004");
    expect(shellSyntaxErr.diagnostics[0]?.message).not.toContain("TS parse error");
  });

  test("aligns E101 with prompt: allows non-loop 0s and <=0.5s socket pacing while blocking >0.5s, loops, and bare sleeps", () => {
    for (const allowed of [
      "sleep 0",
      "sleep 0.0",
      "kill -9 8631 2>/dev/null; sleep 0.3 2>/dev/null; ss -ltn | grep 1389 || echo 'port free'",
      "(timeout 10 ./license -l 127.0.0.1:12345 >/tmp/l.out &); sleep 0.5; curl -s http://127.0.0.1:12345",
      "python3 -c 'import time; time.sleep(0)'",
      "python3 -c 'import asyncio; asyncio.run(asyncio.sleep(0))'",
      "python3 -c 'import socket, time; s=socket.socket(); time.sleep(0.5); s.close()'",
    ]) {
      const res = evaluateCommand({ command: allowed, cwd: "/workspace" }, DEFAULT_CONFIG);
      expect(
        res.diagnostics.some((d) => d.code === "E101"),
        allowed,
      ).toBe(false);
    }

    for (const blocked of [
      "sleep 0.3",
      "sleep 0.6; curl -s http://127.0.0.1:8080",
      "sleep 1",
      "for i in 1 2; do sleep 0.3; curl -s http://127.0.0.1:8080; done",
      "while true; do sleep 0; done",
      "for i in 1 2; do python3 -c 'import socket, time; time.sleep(0.3)'; done",
      "python3 -c 'import socket, time\nfor _ in range(2):\n    time.sleep(0.2)'",
      "python3 -c 'import socket, time; time.sleep(0.6)'",
    ]) {
      const res = evaluateCommand({ command: blocked, cwd: "/workspace" }, DEFAULT_CONFIG);
      expect(
        res.diagnostics.some((d) => d.code === "E101"),
        blocked,
      ).toBe(true);
    }
  });

  test("forwards allowDynamicShell to inline node/bun snippets under codemode", () => {
    const code = [
      "await tools.bash({",
      "  command: `node -e '",
      '    const fn = require("child_process").execSync;',
      '    const arg = process.argv[1] || "id";',
      "    fn(arg);",
      "  '`",
      "});",
    ].join("\n");

    const cmDynamic = evaluateCodemode(
      { code, cwd: "/workspace", allowDynamicShell: true },
      DEFAULT_CONFIG,
    );
    expect(cmDynamic.diagnostics.some((d) => d.code === "E104")).toBe(false);

    const directStrict = evaluateCommand(
      {
        command: 'node -e \'const x = "id"; require("child_process").execSync(x);\'',
        cwd: "/workspace",
      },
      DEFAULT_CONFIG,
    );
    expect(directStrict.diagnostics.some((d) => d.code === "E104")).toBe(true);
  });
});
