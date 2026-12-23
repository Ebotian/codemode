import { describe, expect, test } from "bun:test";
import {
  verifyBashRawArgvOracle,
  verifyDifferentialSandboxPairs,
  verifyQuickJsErasableOracle,
  verifyShellSyntaxOracles,
} from "../../scripts/verify/pi/autofix-oracles.ts";

describe("REQ-VER-002: pipe+PTY dual-transport, QuickJS, shfmt & 2-line Bash set-- oracles", () => {
  test("verifies 2-line Bash raw-lexeme argv oracle on static fixture", () => {
    const res = verifyBashRawArgvOracle('sed -i "s/foo/it\'s/g" notes.txt # KEEP-THIS-COMMENT', [
      "sed",
      "-i",
      "s/foo/it's/g",
      "notes.txt",
    ]);
    expect(res.ok).toBe(true);
  });

  test("verifies QuickJS 3.6.2 vs nested-compilerOptions ts.transpileModule parity", async () => {
    const res = await verifyQuickJsErasableOracle();
    expect(res.errors).toEqual([]);
    expect(res.ok).toBe(true);
    expect(res.fixtures).toBeGreaterThanOrEqual(5);
  });

  test("verifies bash -n and /usr/bin/shfmt syntax oracles", () => {
    const res = verifyShellSyntaxOracles([
      "set -o pipefail; g++ a.cpp | head -5",
      "sd -F -- foo bar notes.txt",
      "rg --no-config --encoding=none --color=never --no-heading -N -I -F -- foo a.txt",
    ]);
    expect(res.errors).toEqual([]);
    expect(res.ok).toBe(true);
  });

  test("verifies >=12 W203, >=24 pipe+PTY grep/rg combos, >=4 E106, and >=32 negatives with 0 diffs", async () => {
    const res = await verifyDifferentialSandboxPairs();
    expect(res.errors).toEqual([]);
    expect(res.ok).toBe(true);
    expect(res.liveW203Pairs).toBeGreaterThanOrEqual(12);
    expect(res.ptyGrepCombos).toBeGreaterThanOrEqual(24);
    expect(res.e106Pairs).toBeGreaterThanOrEqual(4);
    expect(res.negativeFixtures).toBeGreaterThanOrEqual(32);
    expect(res.pipeByteDiffs).toBe(0);
    expect(res.ptyByteDiffs).toBe(0);
  });
});
