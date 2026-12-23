import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { quotePosixArg } from "../../integrations/pi/codemode/src/router/shell-parse.ts";
import { DEFAULT_CONFIG } from "../../src/core/config.ts";
import { evaluateCodemode, evaluateCommand } from "../../src/core/engine.ts";
import { quoteShellArg } from "../../src/rules/tool-priority/evaluate.ts";

const FULL_TOOLS = new Set([
  "ast-grep",
  "rg",
  "grep",
  "fd",
  "find",
  "sd",
  "sed",
  "jq",
  "yq",
  "duckdb",
  "mlr",
  "xmllint",
  "awk",
  "cut",
]);

function evalCmd(command: string) {
  return evaluateCommand(
    { command, cwd: "/workspace", availableTools: FULL_TOOLS },
    DEFAULT_CONFIG,
  );
}

describe("tool-priority daily structured-text and tilde quoting fixes", () => {
  test("allows real Clash YAML codemode query with yq + full-text regex rg", () => {
    const code = `const results = await Promise.allSettled([
  tools.read({ path: "/usr/local/bin/clash-update" }),
  tools.bash({ command: "ls -la /usr/local/bin/clash-update /etc/clash/ ~/.config/clash/ 2>&1; echo '---'; ls -la ~/.config/clash/*.yaml 2>/dev/null" }),
  tools.bash({ command: "yq 'keys' /etc/clash/config.yaml ~/.config/clash/config.yaml 2>/dev/null; echo '--- proxy-providers / 订阅相关 ---'; yq '.proxy-providers // empty, .proxies | length' /etc/clash/config.yaml 2>/dev/null | head -5; rg -n 'xlw|subscription|订阅|dingyue|qd\\\\.' /etc/clash/config.yaml ~/.config/clash/config.yaml 2>/dev/null | head -20" }),
]);
return results.map((r, i) => "#" + i + " [" + r.status + "]\\n" + (r.status === "fulfilled" ? (r.value.output ?? r.value) : String(r.reason)));`;

    const verdict = evaluateCodemode(
      {
        code,
        sourceName: "codemode.js",
        cwd: "/workspace",
        allowDynamicShell: true,
        checkStaticPathWrites: false,
        availableTools: FULL_TOOLS,
      },
      DEFAULT_CONFIG,
    );
    expect(verdict.ok).toBe(true);
    expect(verdict.diagnostics).toEqual([]);
  });

  test("allows regex, literal, case-insensitive, context, comment, and URL rg on text structured files", () => {
    for (const cmd of [
      "rg -n 'xlw|subscription|dingyue|qd\\.' /etc/clash/config.yaml ~/.config/clash/config.yaml",
      "rg -F '订阅' config.yaml",
      "rg -i token settings.json",
      "rg -C 3 timeout Cargo.toml",
      "rg -n '# proxy' config.yaml",
      "rg -n '// note' config.json",
      "rg -n '/* block' feed.xml",
      "rg -n 'https://example.com' config.yaml",
      "rg -n 'a|b' users.csv",
    ]) {
      const verdict = evalCmd(cmd);
      expect(verdict.diagnostics, cmd).toEqual([]);
    }

    // Bare key search still nudges structural tool
    const bareYaml = evalCmd("rg port app.yaml");
    expect(bareYaml.diagnostics.map((d) => d.code)).toEqual(["W204"]);

    // Legacy grep -F upgrades cleanly to rg -n -F (W203)
    const legacyGrep = evalCmd("grep -F '订阅' app.yaml");
    expect(legacyGrep.diagnostics.map((d) => d.code)).toEqual(["W203"]);
    expect(legacyGrep.diagnostics[0]?.fix).toContain("rg -n -F");

    // Binary parquet still requires duckdb
    const parquet = evalCmd("rg -F foo events.parquet");
    expect(parquet.diagnostics.map((d) => d.code)).toEqual(["W204"]);
    expect(parquet.diagnostics[0]?.fix).toContain("duckdb");
  });

  test("suppresses redundant W204 only for modern co-invoked tools, not spoofing or legacy grep", () => {
    expect(evalCmd("yq 'keys' app.yaml; rg -n port app.yaml").diagnostics).toEqual([]);
    expect(evalCmd("jq 'keys' app.json; rg -n port app.json").diagnostics).toEqual([]);

    const spoofed = evalCmd("echo yq; rg -n port app.yaml");
    expect(spoofed.diagnostics.map((d) => d.code)).toEqual(["W204"]);

    const legacyFollowup = evalCmd("yq 'keys' app.yaml; grep port app.yaml");
    expect(legacyFollowup.diagnostics.map((d) => d.code)).toEqual(["W204"]);
  });

  test("preserves POSIX tilde expansion in quoteShellArg and quotePosixArg", () => {
    for (const q of [quoteShellArg, quotePosixArg]) {
      expect(q("~/.config/clash/config.yaml")).toBe("~/.config/clash/config.yaml");
      expect(q("~")).toBe("~");
      expect(q("~/my dir/config.yaml")).toBe("~/'my dir/config.yaml'");
      expect(q("foo~bar")).toBe("'foo~bar'");
    }

    const fix = evalCmd("rg port ~/.config/clash/config.yaml").diagnostics[0]?.fix;
    expect(fix).toBe("yq '<query>' ~/.config/clash/config.yaml");

    const tmpBase = process.env.TMPDIR ?? os.tmpdir();
    const fakeHome = mkdtempSync(path.join(tmpBase, "cm-tilde-home-"));
    try {
      const targetDir = path.join(fakeHome, "my dir");
      mkdirSync(targetDir, { recursive: true });
      const targetFile = path.join(targetDir, "config.yaml");
      writeFileSync(targetFile, "ok: true\n", "utf8");

      const quoted = quoteShellArg("~/my dir/config.yaml");
      const res = Bun.spawnSync(["bash", "-c", `cat ${quoted}`], {
        env: { ...process.env, HOME: fakeHome },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(res.exitCode).toBe(0);
      expect(res.stdout.toString()).toBe("ok: true\n");
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });
});
