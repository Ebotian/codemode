import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { resolveTmpBase } from "../../scripts/verify/pi/env.ts";
import { buildHookCommandConfig } from "../../src/cli/hooks/common.ts";
import {
  evaluateParsedPiPayload,
  evaluatePiHookInputAsync,
} from "../../src/cli/hooks/pi/evaluate.ts";
import { autofixShellCommand } from "../../src/core/autofix/autofix.ts";
import { buildBoundaryContext } from "../../src/core/boundary.ts";
import { createSetToolAvailability } from "../../src/core/config/tool-probe.ts";
import { DEFAULT_CONFIG } from "../../src/core/config.ts";

const SCRATCH = resolveTmpBase();
const TOOLS = createSetToolAvailability(["rg", "sd", "fd", "ast-grep"]);
const HOOK_CONFIG = buildHookCommandConfig(DEFAULT_CONFIG);

function withSandbox(fn: (dir: string) => void): void {
  const dir = mkdtempSync(path.join(SCRATCH, "autofix-rl-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function withSandboxAsync(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(path.join(SCRATCH, "autofix-rl-"));
  try {
    await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("REQ-FIX-002: safety redline non-escape, sd/sed @RO parity, and W204 manual policy", () => {
  test("never auto-mutates or allows co-existing R_safety + {E106, W203}", () => {
    withSandbox((dir) => {
      for (const cmd of [
        "sleep 1 | head -1",
        "rm -rf / | head -1",
        "tddmathcheck approve local | tail -1",
      ]) {
        const res = autofixShellCommand(cmd, {
          cwd: dir,
          hookConfig: HOOK_CONFIG,
          availableTools: TOOLS,
        });
        expect(res.ok, cmd).toBe(false);
        expect(res.changed, cmd).toBe(false);
        expect(res.rewritten, cmd).toBe(cmd);
      }
    });
  });

  test("enforces identical @RO boundaries on sed -i and sd across protected, allowed, and mixed files", () => {
    withSandbox((dir) => {
      writeFileSync(path.join(dir, "allowed.txt"), "foo\n", "utf8");
      writeFileSync(path.join(dir, "protected.txt"), "foo\n", "utf8");
      const bRes = buildBoundaryContext(dir, ["protected.txt"], "off");
      expect(bRes.ok).toBe(true);
      if (!bRes.ok) return;

      for (const cmd of [
        "sed -i s/foo/bar/g protected.txt",
        "sd -F -- foo bar protected.txt",
        "sed -i s/foo/bar/g allowed.txt protected.txt",
        "sd -F -- foo bar allowed.txt protected.txt",
      ]) {
        const res = autofixShellCommand(cmd, {
          cwd: dir,
          boundary: bRes.boundary,
          hookConfig: HOOK_CONFIG,
          availableTools: TOOLS,
        });
        expect(res.ok, cmd).toBe(false);
        expect(res.changed, cmd).toBe(false);
        expect(res.rewritten, cmd).toBe(cmd);
      }
      expect(readFileSync(path.join(dir, "protected.txt"), "utf8")).toBe("foo\n");

      const okRes = autofixShellCommand("sed -i s/foo/bar/g allowed.txt", {
        cwd: dir,
        boundary: bRes.boundary,
        hookConfig: HOOK_CONFIG,
        availableTools: TOOLS,
      });
      expect(okRes.ok).toBe(true);
      expect(okRes.rewritten).toBe("sd -F -- foo bar allowed.txt");
    });
  });

  test("never auto-mutates W204 and respects strict/soft/exempt policies", () => {
    withSandbox((dir) => {
      const cmd = "rg foo a.ts";
      const softRes = autofixShellCommand(cmd, {
        cwd: dir,
        hookConfig: HOOK_CONFIG,
        availableTools: TOOLS,
      });
      expect(softRes.ok).toBe(false);
      expect(softRes.changed).toBe(false);

      const strictRes = autofixShellCommand(`${cmd} # cm-allow[W204]: literal`, {
        cwd: dir,
        hookConfig: buildHookCommandConfig({
          ...DEFAULT_CONFIG,
          toolPriority: { ...DEFAULT_CONFIG.toolPriority, hookGate: "strict" },
        }),
        availableTools: TOOLS,
      });
      expect(strictRes.ok).toBe(false);

      const softExempt = autofixShellCommand(`${cmd} # cm-allow[W204]: literal`, {
        cwd: dir,
        hookConfig: HOOK_CONFIG,
        availableTools: TOOLS,
      });
      expect(softExempt.ok).toBe(true);
      expect(softExempt.changed).toBe(false);
    });
  });

  test("blocks symlink '..' escape into @RO (sed -i & sd) and rejects explicit invalid cwd", async () => {
    await withSandboxAsync(async (dir) => {
      mkdirSync(path.join(dir, "ro/deep"), { recursive: true });
      writeFileSync(path.join(dir, "ro/secret.txt"), "foo\n", "utf8");
      symlinkSync(path.join(dir, "ro/deep"), path.join(dir, "jump"));
      const bRes = buildBoundaryContext(dir, ["ro/**"], "off");
      expect(bRes.ok).toBe(true);
      if (!bRes.ok) return;

      for (const cmd of [
        "sed -i s/foo/bar/g jump/../secret.txt",
        "sd -F -- foo bar jump/../secret.txt",
      ]) {
        const res = autofixShellCommand(cmd, {
          cwd: dir,
          boundary: bRes.boundary,
          hookConfig: HOOK_CONFIG,
          availableTools: TOOLS,
        });
        expect(res.ok, cmd).toBe(false);
        expect(res.changed, cmd).toBe(false);
      }

      // Explicit invalid cwd with relative write path must fail closed
      const badCwd = evaluateParsedPiPayload({
        cwd: path.join(dir, "does-not-exist"),
        toolName: "write",
        input: { path: "relative.txt", content: "x" },
        policy: { readonlyGlobs: ["ro/**"] },
      });
      expect(badCwd.decision).toBe("deny");

      // Explicit invalid cwd with readonlyExec must fail closed
      const badExec = await evaluatePiHookInputAsync(
        JSON.stringify({
          cwd: path.join(dir, "does-not-exist"),
          toolName: "bash",
          input: { command: "echo hi" },
          policy: { readonlyExec: "true" },
        }),
      );
      expect(badExec.decision).toBe("deny");
    });
  });
});
