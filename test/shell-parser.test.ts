import { describe, expect, test } from "bun:test";
import { lexShell } from "../src/frontends/shell/lexer.ts";
import { parseShell } from "../src/frontends/shell/parser.ts";
import { unwrapShellScript } from "../src/frontends/shell/unwrap.ts";

describe("shell lexer, parser, and unwrap", () => {
  test("parses pipes, lists, and redirects cleanly", () => {
    const res = unwrapShellScript("ls -la src | rg foo && echo ok > out.txt 2>&1", "/workspace");
    expect(res.issues.length).toBe(0);
    expect(res.commands.map((c) => c.commandName)).toEqual(["ls", "rg", "echo"]);
    expect(res.commands[0]?.inPipelineWithTrailingPager).toBe(false);
    expect(res.commands[2]?.redirects.length).toBe(2);
  });

  test("captures quoted heredoc without lexing python body as shell", () => {
    const script = [
      "cat > run.py <<'EOF'",
      "if True:",
      "    import time; time.sleep(99) | grep foo",
      "EOF",
      "echo done",
    ].join("\n");
    const res = unwrapShellScript(script, "/workspace");
    expect(res.issues.length).toBe(0);
    expect(res.commands.map((c) => c.commandName)).toEqual(["cat", "echo"]);
    expect(res.commands[0]?.redirects[0]?.op).toBe(">");
    expect(res.commands[0]?.redirects[1]?.heredocBody).toContain("time.sleep(99)");
  });

  test("extracts inline python heredoc and -c scripts", () => {
    const res = unwrapShellScript(
      "python3 - <<'PY'\nimport time\ntime.sleep(3)\nPY\npython3 -c 'print(1)'",
      "/workspace",
    );
    expect(res.issues.length).toBe(0);
    expect(res.inlineScripts.length).toBe(2);
    expect(res.inlineScripts[0]?.lang).toBe("python");
    expect(res.inlineScripts[0]?.code).toContain("time.sleep(3)");
    expect(res.inlineScripts[1]?.code).toBe("print(1)");
  });

  test("parses for, while, if, case, and subshell compound blocks", () => {
    const script = [
      "for i in 1 2 3; do",
      "  if true; then echo $i; fi",
      "done",
      "while false; do sleep 1; done",
      "case $x in a) echo a ;; *) echo b ;; esac",
      "(cd sub && touch file.txt)",
    ].join("\n");
    const parsed = parseShell(script);
    expect(parsed.issues.length).toBe(0);
    const unwrapped = unwrapShellScript(script, "/workspace");
    expect(unwrapped.commands.some((c) => c.commandName === "sleep")).toBe(true);
    const touchCmd = unwrapped.commands.find((c) => c.commandName === "touch");
    expect(touchCmd?.cwd).toBe("/workspace/sub");
  });

  test("tracks cd across command chains and reverts on cd -", () => {
    const res = unwrapShellScript("cd a/b && touch x && cd - && touch y", "/workspace");
    const touches = res.commands.filter((c) => c.commandName === "touch");
    expect(touches[0]?.cwd).toBe("/workspace/a/b");
    expect(touches[1]?.cwd).toBe("/workspace");
  });

  test("parses command substitutions $(...) and backticks", () => {
    const res = unwrapShellScript('echo "$(sleep 2)" `echo hi`', "/workspace");
    expect(res.issues.length).toBe(0);
    expect(res.commands.map((c) => c.commandName)).toEqual(["sleep", "echo", "echo"]);
  });

  test("handles brace groups and find -exec {} without misparsing", () => {
    const res = unwrapShellScript("{ echo hi; } && find . -exec echo {} ;", "/workspace");
    expect(res.issues.length).toBe(0);
    expect(res.commands.map((c) => c.commandName)).toEqual(["echo", "find"]);
  });

  test("never throws on malformed shell syntax and emits E004", () => {
    const inputs = [
      'echo "unclosed',
      "echo 'unclosed",
      "cat <<EOF\nhello",
      "(echo hi",
      "echo $(ls",
    ];
    for (const bad of inputs) {
      const lex = lexShell(bad);
      const res = unwrapShellScript(bad, "/workspace");
      expect(lex.issues.length + res.issues.length).toBeGreaterThan(0);
      expect(res.issues[0]?.code).toBe("E004");
    }
  });
});
