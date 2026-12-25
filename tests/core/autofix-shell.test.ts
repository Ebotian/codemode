import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { resolveTmpBase } from "../../scripts/verify/pi/env.ts";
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
import { evaluateCommand } from "../../src/core/engine.ts";
import { parseShell } from "../../src/frontends/shell/parser.ts";

const SCRATCH = resolveTmpBase();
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

  test("Finding 03/04/05/14: symlink '..', tab dispatch, wrapper/info flags, static W203, shadowed tools, ANSI-C UTF-8", () => {
    withSandbox((dir) => {
      mkdirSync(path.join(dir, "sub/deep"), { recursive: true });
      writeFileSync(path.join(dir, "sub/a.txt"), "foo\n", "utf8");
      writeFileSync(path.join(dir, "a.txt"), "foo\n", "utf8");
      symlinkSync(path.join(dir, "sub/deep"), path.join(dir, "jump"));

      // Symlink + '..' rejected for both sed and grep
      expect(checkAdmissibleW203("sed -i s/foo/bar/g jump/../a.txt", { cwd: dir }).admissible).toBe(
        false,
      );
      expect(checkAdmissibleW203("grep -F foo jump/../a.txt", { cwd: dir }).admissible).toBe(false);

      // Tab dispatch and grep -F -h
      expect(
        checkAdmissibleW203("grep\t-F foo a.txt", { cwd: dir, env: { LC_ALL: "C.UTF-8" } })
          .admissible,
      ).toBe(true);
      const hRes = autofixShellCommand("grep -F -h foo a.txt", {
        cwd: dir,
        hookConfig: HOOK_CONFIG,
        availableTools: TOOLS,
        env: { LC_ALL: "C.UTF-8" },
      });
      expect(hRes.ok).toBe(true);
      expect(hRes.rewritten).toBe(
        "rg --no-config --encoding=none --color=never --no-heading -N -I -F -- foo a.txt",
      );

      // E106 scope & wrapper hardening
      for (const cmd of [
        "node - --help | tail -1",
        "python3 - --help | tail -1",
        "node --list | tail -1",
        "rustc --print wrong | tail -1",
      ]) {
        expect(checkSinglePipelineE106Scope(cmd, {}).admissible, cmd).toBe(true);
      }
      expect(
        checkSinglePipelineE106Scope("node missing.js | /bin/bash -c true | tail -1", {})
          .admissible,
      ).toBe(false);

      // Outer tools.write + grep -r / find must be rejected immediately in Layer 1
      for (const badCm of [
        'await tools.write({ path: "a.txt", content: "x" });\nawait tools.bash({ command: "grep -r foo ." });',
        'await tools.write({ path: "a.txt", content: "x" });\nawait tools.bash({ command: "find . -name a.txt" });',
      ]) {
        const cmRes = autofixCodemodeScript(badCm, {
          cwd: dir,
          hookConfig: HOOK_CONFIG,
          availableTools: TOOLS,
        });
        expect(cmRes.ok, badCm).toBe(false);
      }

      // Shadowed local tools object / param / alias must NOT be rewritten
      for (const shadowed of [
        'const tools = { bash: (x: unknown) => x };\nawait tools.bash({ command: "g++ a.cpp | head -5" });',
        'function f(tools: { bash: (x: unknown) => unknown }) { return tools.bash({ command: "g++ a.cpp | head -5" }); }',
        'let t = tools;\nawait t.bash({ command: "g++ a.cpp | head -5" });',
      ]) {
        const shRes = autofixCodemodeScript(shadowed, {
          cwd: dir,
          hookConfig: HOOK_CONFIG,
          availableTools: TOOLS,
        });
        expect(shRes.rewritten, shadowed).not.toContain("set -o pipefail;");
      }

      // ANSI-C byte-accurate UTF-8 decoding and invalid byte dynamic flag
      const utf8 = parseShell("echo $'\\xc3\\xa9'", "u8");
      if (utf8.root?.kind === "simple") expect(utf8.root.words[1]?.value).toBe("é");
      const badUtf8 = parseShell("echo $'\\xff'", "badu8");
      if (badUtf8.root?.kind === "simple") expect(badUtf8.root.words[1]?.dynamic).toBe(true);
    });
  });

  test("handles ${...} parameter expansion with pipes/quotes and single-pipeline compound E106", () => {
    withSandbox((dir) => {
      for (const okCmd of [
        "for pair in 'a|b'; do f=${pair%%|*}; i=${pair##*|}; echo \"$f $i\"; done",
        'echo "${x:-"a}b"}"',
        "echo ${x#{a}}",
      ]) {
        expect(parseShell(okCmd, "param").issues, okCmd).toEqual([]);
      }

      const sleepInParam = evaluateCommand(
        { command: "echo ${x:-$(sleep 1)}", cwd: dir },
        HOOK_CONFIG,
      );
      expect(sleepInParam.ok).toBe(false);
      expect(sleepInParam.diagnostics.some((d) => d.code === "E101")).toBe(true);

      const unterminatedParam = parseShell("echo ${foo", "unterm");
      expect(unterminatedParam.issues.some((i) => i.code === "E004")).toBe(true);

      for (const compoundE106 of [
        "cd /tmp && g++ a.cpp | head -5",
        "cd /tmp; g++ a.cpp | head -5 && echo ok",
      ]) {
        const res = autofixShellCommand(compoundE106, {
          cwd: dir,
          hookConfig: HOOK_CONFIG,
          availableTools: TOOLS,
          env: {},
        });
        expect(res.ok, compoundE106).toBe(true);
        expect(res.rewritten, compoundE106).toBe(`set -o pipefail; ${compoundE106}`);
      }

      for (const rejectE106 of [
        "grep a b | head -1 && g++ a.cpp | head -5",
        "g++ a.cpp | head -5 || true",
        "set -e && g++ a.cpp | head -5",
        "timeout 8 bash -c 'echo hi' | head -5",
        "if true; then g++ a.cpp | head -5; fi",
        "cat <<EOF\n$(id)\nEOF\n./bin | head",
      ]) {
        expect(checkSinglePipelineE106Scope(rejectE106, {}).admissible, rejectE106).toBe(false);
      }

      for (const admitScopeOnly of [
        "python3 solve.py 2>&1 | grep -v '^--$' | head -60; xxd out.bin | head -20",
        'grep -F -v "^--$" a.txt | head -5; python3 run.py | tail -1',
      ]) {
        expect(checkSinglePipelineE106Scope(admitScopeOnly, {}).admissible, admitScopeOnly).toBe(
          true,
        );
        const noToolsRes = autofixShellCommand(admitScopeOnly, {
          cwd: dir,
          hookConfig: HOOK_CONFIG,
          availableTools: createSetToolAvailability([]),
          env: {},
        });
        expect(noToolsRes.ok, admitScopeOnly).toBe(true);
        expect(noToolsRes.rewritten, admitScopeOnly).toBe(`set -o pipefail; ${admitScopeOnly}`);
      }

      for (const admitE106 of [
        "python3 solve.py 2>&1 | rg -v '^--$' | head -60; xxd out.bin | head -20",
        'rg -F -v "^--$" a.txt | head -5; python3 run.py | tail -1',
        "python3 -c 'import sympy' 2>&1 | head -1; pip install sympy 2>&1 | tail -1",
        "for i in 1 2; do timeout 5 ./bin | head -1 > /tmp/out$i; done; cat /tmp/out1",
        "cat > brute.sh <<'EOF'\n#!/bin/bash\nout=$(curl -s http://127.0.0.1:9091)\nEOF\n./brute.sh | head -5",
        "timeout 8 bash -c 'exec 3<>/dev/tcp/127.0.0.1/9999; cat <&3' > /tmp/p; python3 p.py | tail -1",
      ]) {
        const res = autofixShellCommand(admitE106, {
          cwd: dir,
          hookConfig: HOOK_CONFIG,
          availableTools: TOOLS,
          env: {},
        });
        expect(res.ok, admitE106).toBe(true);
        expect(res.rewritten, admitE106).toBe(`set -o pipefail; ${admitE106}`);
        const second = autofixShellCommand(res.rewritten, {
          cwd: dir,
          hookConfig: HOOK_CONFIG,
          availableTools: TOOLS,
          env: {},
        });
        expect(second.ok, `idempotent: ${admitE106}`).toBe(true);
        expect(second.changed, `idempotent: ${admitE106}`).toBe(false);
      }
    });
  });
});
