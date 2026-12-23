import { describe, expect, test } from "bun:test";
import {
  checkBashShouldUsePty,
  checkPtyShouldUseBash,
  SessionToolRouter,
} from "../../../integrations/pi/codemode/src/router/router.ts";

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
});
