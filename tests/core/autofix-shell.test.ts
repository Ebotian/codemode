import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildHookCommandConfig } from "../../src/cli/hooks/common.ts";
import {
  checkAdmissibleW203,
  checkSinglePipelineE106Scope,
} from "../../src/core/autofix/admission.ts";
import {
  applyDisjointPatches,
  autofixCodemodeScript,
  autofixShellCommand,
} from "../../src/core/autofix/autofix.ts";
import { createSetToolAvailability } from "../../src/core/config/tool-probe.ts";
import { DEFAULT_CONFIG } from "../../src/core/config.ts";
import { parseShell } from "../../src/frontends/shell/parser.ts";

const SCRATCH = "/home/ebt/.cache/agy-tmp";
const TOOLS = createSetToolAvailability(["rg", "sd", "fd", "ast-grep"]);
const HOOK_CONFIG = buildHookCommandConfig(DEFAULT_CONFIG);

function withSandbox(fn: (dir: string) => void): void {
  const dir = mkdtempSync(path.join(SCRATCH, "autofix-sh-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("REQ-FIX-001: closed-lexeme shell/codemode autofixer & Layer-2 deferral", () => {
  test("hardens multi-line makeSpan and ANSI-C $'...' escape decoding", () => {
    const parsed = parseShell("sed -i s/foo/bar/g no\\\ntes.txt # KEEP-THIS-COMMENT", "t");
    expect(parsed.issues.length).toBe(0);
    const ansi = parseShell("echo $'\\x61.txt\\n\\101'", "ansi");
    expect(ansi.root?.kind).toBe("simple");
    if (ansi.root?.kind === "simple") {
      expect(ansi.root.words[1]?.value).toBe("a.txt\nA");
    }
  });

  test("rewrites admissible sed -> sd preserving apostrophe quoting and trailing # comment", () => {
    withSandbox((dir) => {
      const f = path.join(dir, "notes.txt");
      writeFileSync(f, "foo bar\n", "utf8");
      const cmd = 'sed -i "s/foo/it\'s/g" notes.txt # KEEP-THIS-COMMENT';
      const res = autofixShellCommand(cmd, {
        cwd: dir,
        hookConfig: HOOK_CONFIG,
        availableTools: TOOLS,
      });
      expect(res.ok).toBe(true);
      expect(res.changed).toBe(true);
      expect(res.rewritten).toBe("sd -F -- foo 'it'\\''s' notes.txt # KEEP-THIS-COMMENT");
      // 1-step idempotence
      const again = autofixShellCommand(res.rewritten, {
        cwd: dir,
        hookConfig: HOOK_CONFIG,
        availableTools: TOOLS,
      });
      expect(again.ok).toBe(true);
      expect(again.changed).toBe(false);
    });
  });

  test("rewrites admissible grep -> rg --no-config --encoding=none --color=never --no-heading", () => {
    withSandbox((dir) => {
      writeFileSync(path.join(dir, "a.txt"), "foo 1\n", "utf8");
      writeFileSync(path.join(dir, "b.txt"), "foo 2\n", "utf8");
      const res = autofixShellCommand("grep -F -i foo a.txt b.txt", {
        cwd: dir,
        hookConfig: HOOK_CONFIG,
        availableTools: TOOLS,
        env: { LC_ALL: "C.UTF-8" },
      });
      expect(res.ok).toBe(true);
      expect(res.rewritten).toBe(
        "rg --no-config --encoding=none --color=never --no-heading -j1 -N -H -F -i -- foo a.txt b.txt",
      );
      expect(readFileSync(path.join(dir, "a.txt"), "utf8")).toBe("foo 1\n");
    });
  });

  test("rejects multi-line, ANSI-C, globs, symlinks, NUL-without--a, and Turkic locales", () => {
    withSandbox((dir) => {
      writeFileSync(path.join(dir, "a.txt"), "foo\n", "utf8");
      writeFileSync(path.join(dir, "bin.txt"), "bar\0foo\n", "utf8");
      symlinkSync(path.join(dir, "a.txt"), path.join(dir, "link.txt"));

      const badCases: readonly { cmd: string; env?: NodeJS.ProcessEnv }[] = [
        { cmd: "sed -i s/foo/bar/g no\\\ntes.txt # KEEP-THIS-COMMENT" },
        { cmd: "sed -i s/foo/bar/g $'\\x61.txt'" },
        { cmd: "sed -i s/foo/bar/g ?.txt" },
        { cmd: "sed -i s/foo/bar/g link.txt" },
        { cmd: "grep -F foo bin.txt" },
        { cmd: "grep -F foo" }, // stdin deferred
        { cmd: "grep -F -i foo a.txt", env: { LC_ALL: "tr_TR.UTF-8" } },
        { cmd: "grep -F -i foo a.txt", env: { LC_ALL: "az_AZ.UTF-8" } },
        { cmd: "grep -F -i foo a.txt", env: { LC_ALL: "", LC_CTYPE: "tr_TR.UTF-8" } },
        { cmd: "grep -F -i foo a.txt", env: { LANG: "en_US.ISO-8859-9" } },
        { cmd: "grep -F -i foo a.txt", env: { LC_ALL: "tr-TR.utf8@euro" } },
      ];
      for (const tc of badCases) {
        const adm = checkAdmissibleW203(tc.cmd, { cwd: dir, env: tc.env ?? { LC_ALL: "C.UTF-8" } });
        expect(adm.admissible, `should reject: ${tc.cmd} env=${JSON.stringify(tc.env)}`).toBe(
          false,
        );
      }
    });
  });

  test("admits positional E106 script --help & rustc --print and rejects leading # / SHELLOPTS", () => {
    withSandbox((dir) => {
      for (const cmd of [
        "node missing.js --help | tail -1",
        "rustc missing.rs --print cfg | head -20",
        "g++ a.cpp | head -5",
      ]) {
        const res = autofixShellCommand(cmd, {
          cwd: dir,
          hookConfig: HOOK_CONFIG,
          availableTools: TOOLS,
          env: {},
        });
        expect(res.ok, cmd).toBe(true);
        expect(res.rewritten, cmd).toBe(`set -o pipefail; ${cmd}`);
      }
      expect(checkSinglePipelineE106Scope("# cm-next\ng++ a.cpp | head", {}).admissible).toBe(
        false,
      );
      expect(
        checkSinglePipelineE106Scope("g++ a.cpp | head", { SHELLOPTS: "pipefail" }).admissible,
      ).toBe(false);
    });
  });

  test("defers file-state W203 in Layer-1 codemode while applying TS erasure + static E106", () => {
    withSandbox((dir) => {
      writeFileSync(path.join(dir, "sample.txt"), "foo\n", "utf8");
      const code = [
        "const p: string = 'sample.txt';",
        'await tools.write({ path: p, content: "bar\\0foo\\n" });',
        'await tools.bash({ command: "grep -F -q -x foo sample.txt" });',
        'await tools.bash({ command: "g++ a.cpp | head -5" });',
      ].join("\n");
      const res = autofixCodemodeScript(code, {
        cwd: dir,
        hookConfig: HOOK_CONFIG,
        availableTools: TOOLS,
        env: {},
      });
      expect(res.ok).toBe(true);
      expect(res.deferredW203).toBe(true);
      // Raw grep literal preserved for execution-time Layer-2 bash!
      expect(res.rewritten).toContain("grep -F -q -x foo sample.txt");
      // Static E106 prefixed cleanly
      expect(res.rewritten).toContain("set -o pipefail; g++ a.cpp | head -5");
      // TS annotation erased cleanly
      expect(res.rewritten).not.toContain(": string");
    });
  });

  test("applyDisjointPatches splices right-to-left and rejects overlap", () => {
    expect(
      applyDisjointPatches("abcdef", [
        { startOffset: 1, endOffset: 2, replacement: "XX", code: "W203" },
        { startOffset: 4, endOffset: 5, replacement: "YY", code: "E106" },
      ]),
    ).toBe("aXXcdYYf");
    expect(() =>
      applyDisjointPatches("abcdef", [
        { startOffset: 1, endOffset: 4, replacement: "X", code: "W203" },
        { startOffset: 3, endOffset: 5, replacement: "Y", code: "W203" },
      ]),
    ).toThrow();
  });
});
