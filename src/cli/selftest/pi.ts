import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSetToolAvailability } from "../../core/config/tool-probe.ts";
import { parseCliArgs } from "../commands/args.ts";
import { evaluatePiHookInput } from "../hooks/pi/evaluate.ts";

export interface PiSelftestCase {
  readonly name: string;
  readonly run: () => void;
}

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    throw new Error(msg);
  }
}

function isPureAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x09 || code === 0x0a) continue;
    if (code >= 0x20 && code <= 0x7e) continue;
    return false;
  }
  return true;
}

const FORBIDDEN_KEYS = ["kind", "level", "rule", "span", "notes", "repro"] as const;

function assertBlockedControlJsonl(reason: string, label: string): Record<string, unknown>[] {
  assert(reason.length > 0, `${label}: empty reason`);
  assert(isPureAscii(reason), `${label}: reason is not pure ASCII`);
  const lines = reason.split("\n");
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    assert(line.length > 0, `${label}: blank line at index ${i}`);
    const parsed: unknown = JSON.parse(line);
    assert(
      typeof parsed === "object" && parsed !== null && !Array.isArray(parsed),
      `${label}: JSONL line ${i} is not an object`,
    );
    const obj = parsed as Record<string, unknown>;
    assert(obj.blocked === true, `${label}: expected blocked=true`);
    for (const bad of FORBIDDEN_KEYS) {
      assert(!(bad in obj), `${label}: forbidden key '${bad}' in ${line}`);
    }
    if (obj.truncated === true) {
      assert(typeof obj.omitted === "number", `${label}: truncated missing omitted`);
    } else {
      assert(typeof obj.code === "string", `${label}: missing code`);
      assert(typeof obj.reason === "string" && obj.reason.length > 0, `${label}: missing reason`);
    }
    rows.push(obj);
  }
  return rows;
}

function resolveTmpBase(): string {
  return process.env.TMPDIR || os.tmpdir();
}

export const PI_SELFTEST_CASES: readonly PiSelftestCase[] = [
  {
    name: "CLI parses hook pi and hook pi --serve",
    run: () => {
      const p1 = parseCliArgs(["hook", "pi"], "/workspace");
      assert(
        p1.ok && p1.action.kind === "hook" && p1.action.target === "pi" && !p1.action.serve,
        "hook pi should parse",
      );
      const p2 = parseCliArgs(["hook", "pi", "--serve"], "/workspace");
      assert(
        p2.ok && p2.action.kind === "hook" && p2.action.target === "pi" && p2.action.serve,
        "hook pi --serve should parse",
      );
      const p3 = parseCliArgs(["hook", "agy", "--serve"], "/workspace");
      assert(!p3.ok, "hook agy --serve must fail");
      const p4 = parseCliArgs(["hook", "unknown"], "/workspace");
      assert(!p4.ok, "hook unknown must fail");
    },
  },
  {
    name: "Pi Layer 1 codemode allows dynamic shell while blocking static violations & @RO paths",
    run: () => {
      const dyn = evaluatePiHookInput(
        JSON.stringify({
          id: 1,
          cwd: "/workspace",
          toolName: "codemode",
          input: {
            code: 'const id = "123"; const r = await tools.bash({ command: `curl -s https://example.com/${id}` }); return r;',
          },
        }),
      );
      assert(dyn.id === 1 && dyn.decision === "allow", "dynamic tools.bash must be allowed");

      const sleepDeny = evaluatePiHookInput(
        JSON.stringify({
          id: 2,
          cwd: "/workspace",
          toolName: "codemode",
          input: { code: 'await tools.bash({ command: "sleep 5" });' },
        }),
      );
      assert(sleepDeny.decision === "deny", "static sleep in codemode must deny");
      if (sleepDeny.decision === "deny") {
        const rows = assertBlockedControlJsonl(sleepDeny.reason, "L1-sleep");
        assert(rows[0]?.code === "E101" && rows[0]?.blocked === true, "expected blocked E101");
      }

      const pipeDeny = evaluatePiHookInput(
        JSON.stringify({
          cwd: "/workspace",
          toolName: "codemode",
          input: { code: 'await tools.bash({ command: "g++ a.cpp | head -5" });' },
        }),
      );
      assert(pipeDeny.decision === "deny", "static E106 in codemode must deny");
      if (pipeDeny.decision === "deny") {
        const rows = assertBlockedControlJsonl(pipeDeny.reason, "L1-pipefail");
        assert(rows[0]?.code === "E106", "expected E106");
      }

      const forbidShell = evaluatePiHookInput(
        JSON.stringify({
          cwd: "/workspace",
          toolName: "codemode",
          input: { code: 'await tools.bash({ command: "ls -la" });' },
          policy: { forbidShell: true },
        }),
      );
      assert(forbidShell.decision === "deny", "forbidShell must deny E105");
      if (forbidShell.decision === "deny") {
        const rows = assertBlockedControlJsonl(forbidShell.reason, "L1-E105");
        assert(rows[0]?.code === "E105", "expected E105");
      }

      const rwWrite = evaluatePiHookInput(
        JSON.stringify({
          cwd: "/workspace",
          toolName: "codemode",
          input: { code: 'await tools.write({ path: "test/cli.test.ts", content: "x" });' },
        }),
      );
      assert(rwWrite.decision === "allow", "default Pi policy must allow write to test/**");

      const roWrite = evaluatePiHookInput(
        JSON.stringify({
          cwd: "/workspace",
          toolName: "codemode",
          input: { code: 'await tools.write({ path: "test/cli.test.ts", content: "x" });' },
          policy: { readonlyGlobs: ["test/**"] },
        }),
      );
      assert(roWrite.decision === "deny", "CLI --cm-ro must block static tools.write in Layer 1");
      if (roWrite.decision === "deny") {
        const rows = assertBlockedControlJsonl(roWrite.reason, "L1-E302");
        assert(rows[0]?.code === "E302" && rows[0]?.blocked === true, "expected blocked E302");
      }
    },
  },
  {
    name: "Pi Layer 2 defaults all @RW (ignores cm.config.json/.tddmc) and enforces CLI @RO / exec / E303",
    run: () => {
      const dir = path.join(resolveTmpBase(), `cm-pi-selftest-${process.pid}-${Date.now()}`);
      try {
        mkdirSync(path.join(dir, ".tddmc"), { recursive: true });
        mkdirSync(path.join(dir, "locked"), { recursive: true });
        writeFileSync(
          path.join(dir, "cm.config.json"),
          JSON.stringify({ readonly: ["locked/**"], boundary: { contractEdit: "strict" } }),
        );
        writeFileSync(path.join(dir, ".tddmc", "manifest.json"), "{}\n");
        writeFileSync(path.join(dir, "locked", "a.ts"), "export const a = 1;\n");
        writeFileSync(path.join(dir, "locked", "notes.txt"), "foo 1\n");

        const verifier = path.join(dir, "check-ro.sh");
        writeFileSync(
          verifier,
          '#!/bin/sh\ncase "$1" in *.lock) echo "locked extension"; exit 1;; *) exit 0;; esac\n',
        );
        chmodSync(verifier, 0o755);

        // Default Pi policy ignores cm.config.json and .tddmc
        for (const p of ["cm.config.json", ".tddmc/manifest.json", "locked/a.ts"]) {
          const allowWrite = evaluatePiHookInput(
            JSON.stringify({ cwd: dir, toolName: "write", input: { path: p } }),
          );
          assert(allowWrite.decision === "allow", `default @RW must allow write to ${p}`);
          const allowBash = evaluatePiHookInput(
            JSON.stringify({ cwd: dir, toolName: "bash", input: { command: `echo x > ${p}` } }),
          );
          assert(allowBash.decision === "allow", `default @RW must allow bash redirect to ${p}`);
        }

        // E303 approve is always blocked
        const approveDeny = evaluatePiHookInput(
          JSON.stringify({
            cwd: dir,
            toolName: "bash",
            parentToolCallId: "cm/1",
            input: { command: "tddmathcheck approve local" },
          }),
        );
        assert(approveDeny.decision === "deny", "E303 approve must be denied");
        if (approveDeny.decision === "deny") {
          const rows = assertBlockedControlJsonl(approveDeny.reason, "L2-E303");
          assert(rows[0]?.code === "E303", "expected E303");
        }

        // CLI readonlyGlobs blocks write, edit, bash (rm, sed -i, sd) while allowing sd -p preview
        const roPolicy = { readonlyGlobs: ["locked/**"] };
        const evalRo = (toolName: string, input: Record<string, string>) =>
          evaluatePiHookInput(JSON.stringify({ cwd: dir, toolName, input, policy: roPolicy }));
        assert(evalRo("write", { path: "locked/a.ts" }).decision === "deny", "RO must block write");
        assert(evalRo("edit", { path: "locked/a.ts" }).decision === "deny", "RO must block edit");
        for (const cmd of [
          "rm locked/a.ts",
          "sd -F -- 1 2 locked/notes.txt",
          "sd -Fn 1 1 2 locked/notes.txt",
          "sed -i --expression=s/1/2/ locked/notes.txt",
        ]) {
          const bRes = evalRo("bash", { command: cmd });
          const code = `await tools.bash({ command: ${JSON.stringify(cmd)} });`;
          const cmRes = evalRo("codemode", { code });
          assert(
            bRes.decision === "deny" && bRes.reason.includes('"code":"E302"'),
            `RO bash must E302-block ${cmd}`,
          );
          assert(
            cmRes.decision === "deny" && cmRes.reason.includes('"code":"E302"'),
            `RO codemode must E302-block ${cmd}`,
          );
        }
        assert(
          evalRo("bash", { command: "sd -p -F -- 1 2 locked/notes.txt" }).decision === "allow",
          "sd -p preview must not trigger @RO write block",
        );

        // Absolute readonlyGlobs blocks outside-cwd target paths
        const absPolicy = { readonlyGlobs: ["/opt/locked/**"] };
        const absDeny = evaluatePiHookInput(
          JSON.stringify({
            cwd: dir,
            toolName: "write",
            input: { path: "/opt/locked/secret.json" },
            policy: absPolicy,
          }),
        );
        assert(absDeny.decision === "deny", "absolute readonlyGlobs must block /opt/locked/**");
        const absAllow = evaluatePiHookInput(
          JSON.stringify({
            cwd: dir,
            toolName: "write",
            input: { path: "/opt/other/ok.json" },
            policy: absPolicy,
          }),
        );
        assert(
          absAllow.decision === "allow",
          "absolute readonlyGlobs must allow non-matching path",
        );

        // Executable readonlyExec verifier
        const execPolicy = { readonlyExec: verifier };
        const lockDeny = evaluatePiHookInput(
          JSON.stringify({
            cwd: dir,
            toolName: "write",
            input: { path: "Cargo.lock" },
            policy: execPolicy,
          }),
        );
        assert(lockDeny.decision === "deny", "readonlyExec must block *.lock");
        if (lockDeny.decision === "deny") {
          const rows = assertBlockedControlJsonl(lockDeny.reason, "L2-ro-exec");
          assert(rows[0]?.code === "E302", "expected E302 from readonlyExec");
        }
        const tsAllow = evaluatePiHookInput(
          JSON.stringify({
            cwd: dir,
            toolName: "write",
            input: { path: "src/main.ts" },
            policy: execPolicy,
          }),
        );
        assert(tsAllow.decision === "allow", "readonlyExec must allow *.ts");

        // Tool priority soft-gate & self-exemption
        const tpSoft = evaluatePiHookInput(
          JSON.stringify({
            cwd: dir,
            toolName: "bash",
            input: { command: "grep -rn foo src/" },
          }),
          { availableTools: createSetToolAvailability(["ast-grep", "rg"]) },
        );
        assert(tpSoft.decision === "deny", "W204 soft-gate must deny grep on dir/src");
        if (tpSoft.decision === "deny") {
          const rows = assertBlockedControlJsonl(tpSoft.reason, "L2-W203-soft");
          assert(
            rows[0]?.blocked === true && typeof rows[0]?.exempt === "string",
            "soft tool priority must emit blocked=true + exempt",
          );
        }

        const tpExempt = evaluatePiHookInput(
          JSON.stringify({
            cwd: dir,
            toolName: "bash",
            input: { command: "grep -rn foo src/ # cm-allow[W203]: test" },
          }),
          { availableTools: createSetToolAvailability(["ast-grep", "rg"]) },
        );
        assert(tpExempt.decision === "allow", "# cm-allow[W203] must exempt");

        // Truncation safety: many diagnostics still emit 100% valid JSONL
        const manyCmds = Array.from({ length: 16 }, (_, i) => `sleep ${i + 1}`).join("; ");
        const manyDeny = evaluatePiHookInput(
          JSON.stringify({ cwd: dir, toolName: "bash", input: { command: manyCmds } }),
        );
        assert(manyDeny.decision === "deny", "many sleeps must deny");
        if (manyDeny.decision === "deny") {
          assertBlockedControlJsonl(manyDeny.reason, "L2-many-jsonl");
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    name: "Pi hook --serve handles concurrent NDJSON requests with matching ids",
    run: () => {
      const selfBin = process.execPath;
      const isCompiled = path.basename(selfBin) !== "bun";
      const cmd = isCompiled
        ? [selfBin, "hook", "pi", "--serve"]
        : [selfBin, "run", path.resolve(import.meta.dir, "../../cli.ts"), "hook", "pi", "--serve"];
      const reqs = [
        JSON.stringify({
          id: 101,
          cwd: process.cwd(),
          toolName: "bash",
          input: { command: "ls -la" },
        }),
        JSON.stringify({
          id: 102,
          cwd: process.cwd(),
          toolName: "bash",
          input: { command: "sleep 2" },
        }),
        JSON.stringify({
          id: 103,
          cwd: process.cwd(),
          toolName: "read",
          input: { path: "README.md" },
        }),
        JSON.stringify({
          id: 104,
          cwd: process.cwd(),
          toolName: "codemode",
          input: { code: "await tools.bash({ command: `echo ${x}` });" },
        }),
        JSON.stringify({
          id: 105,
          cwd: process.cwd(),
          toolName: "codemode",
          input: { code: 'await tools.bash({ command: "g++ a.cpp | head" });' },
        }),
        JSON.stringify({
          id: 106,
          cwd: process.cwd(),
          toolName: "write",
          input: { path: "cm.config.json" },
        }),
        JSON.stringify({
          id: 107,
          cwd: process.cwd(),
          toolName: "edit",
          input: { path: "locked/a.ts" },
          policy: { readonlyGlobs: ["locked/**"] },
        }),
        JSON.stringify({
          id: 108,
          cwd: process.cwd(),
          toolName: "bash",
          input: { command: "tddmathcheck approve" },
        }),
      ];
      const proc = Bun.spawnSync(cmd, {
        stdin: new TextEncoder().encode(`${reqs.join("\n")}\n`),
        stdout: "pipe",
        stderr: "pipe",
      });
      assert(proc.exitCode === 0, `hook pi --serve exited with ${proc.exitCode}`);
      const outLines = (proc.stdout ?? "").toString().trim().split("\n");
      assert(
        outLines.length === reqs.length,
        `expected ${reqs.length} responses, got ${outLines.length}`,
      );
      const byId = new Map<number, Record<string, unknown>>();
      for (const line of outLines) {
        const obj = JSON.parse(line) as Record<string, unknown>;
        if (typeof obj.id === "number") byId.set(obj.id, obj);
      }
      assert(byId.get(101)?.decision === "allow", "id 101 should allow");
      assert(byId.get(102)?.decision === "deny", "id 102 should deny");
      assert(byId.get(103)?.decision === "allow", "id 103 should allow");
      assert(byId.get(104)?.decision === "allow", "id 104 dynamic should allow");
      assert(byId.get(105)?.decision === "deny", "id 105 E106 should deny");
      assert(byId.get(106)?.decision === "allow", "id 106 default @RW should allow");
      assert(byId.get(107)?.decision === "deny", "id 107 --cm-ro should deny");
      assert(byId.get(108)?.decision === "deny", "id 108 E303 should deny");
      const reason105 = byId.get(105)?.reason;
      assert(typeof reason105 === "string", "id 105 missing reason");
      if (typeof reason105 === "string") {
        assertBlockedControlJsonl(reason105, "serve-105");
      }
    },
  },
  {
    name: "Pi policy.availableTools overrides host tool probe per environment",
    run: () => {
      const denyRg = evaluatePiHookInput(
        JSON.stringify({
          cwd: "/workspace",
          toolName: "bash",
          input: { command: "grep foo bar.txt" },
          policy: { toolGate: "soft", availableTools: ["rg"] },
        }),
      );
      assert(denyRg.decision === "deny", "expected W203 when rg is available");
      if (denyRg.decision === "deny") {
        const rows = assertBlockedControlJsonl(denyRg.reason, "avail-rg");
        assert(rows[0]?.code === "W203", "expected W203");
        assert(String(rows[0]?.fix ?? "").includes("rg"), "fix should mention rg");
      }

      const emptyAllow = evaluatePiHookInput(
        JSON.stringify({
          cwd: "/workspace",
          toolName: "bash",
          input: { command: "grep foo bar.txt" },
          policy: { toolGate: "soft", availableTools: [] },
        }),
      );
      assert(
        emptyAllow.decision === "allow",
        "empty policy.availableTools must silence W203 host fallback",
      );

      const allowRgOnTs = evaluatePiHookInput(
        JSON.stringify({
          cwd: "/workspace",
          toolName: "bash",
          input: { command: "rg foo a.ts" },
          policy: { toolGate: "soft", availableTools: ["rg"] },
        }),
      );
      assert(allowRgOnTs.decision === "allow", "rg on .ts must be allowed when ast-grep is absent");

      const denyAst = evaluatePiHookInput(
        JSON.stringify({
          cwd: "/workspace",
          toolName: "bash",
          input: { command: "rg foo a.ts" },
          policy: { toolGate: "soft", availableTools: ["rg", "ast-grep"] },
        }),
      );
      assert(denyAst.decision === "deny", "expected W204 when ast-grep is available");
      if (denyAst.decision === "deny") {
        const rows = assertBlockedControlJsonl(denyAst.reason, "avail-ast");
        assert(rows[0]?.code === "W204", "expected W204");
        assert(String(rows[0]?.fix ?? "").includes("ast-grep"), "fix should mention ast-grep");
      }
    },
  },
];
