import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BoundaryContext } from "../../core/boundary.ts";
import {
  createHostToolAvailability,
  type ToolAvailabilityOverride,
} from "../../core/config/tool-probe.ts";
import { type CmConfig, DEFAULT_CONFIG, parseConfigObject } from "../../core/config.ts";
import { renderDiagnosticsAscii, type Verdict } from "../../core/diagnostics/diagnostic.ts";
import { evaluateCommand } from "../../core/engine.ts";
import { evaluateAgyHookInput } from "../hooks/agy.ts";
import type { ExtraSelftestCase } from "./extra.ts";

const TEST_BOUNDARY: BoundaryContext = {
  rootDir: "/workspace",
  configGlobs: ["tests/**", "contracts/*.json"],
  tddMathcheckRoot: "/workspace",
  tddMathcheckReadonlyFiles: new Set(["config/matrix.json"]),
  tddMathcheckDirPrefixes: [".build/evidence"],
  tddMathcheckContractGlobs: ["test/**/*.test.ts"],
};

const FULL_STACK = new Set([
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

const MID_STACK = new Set(["rg", "grep", "fd", "find", "sd", "sed", "awk", "cut"]);
const LEGACY_ONLY = new Set(["grep", "find", "sed", "awk", "cut"]);

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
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

function evalCmd(
  command: string,
  availableTools: ToolAvailabilityOverride,
  config: CmConfig = DEFAULT_CONFIG,
): Verdict {
  const v = evaluateCommand(
    { command, cwd: "/workspace", boundary: TEST_BOUNDARY, availableTools },
    config,
  );
  assert(isPureAscii(renderDiagnosticsAscii(v.diagnostics)), `non-ASCII output for: ${command}`);
  return v;
}

function expectWarnTool(
  command: string,
  tools: ToolAvailabilityOverride,
  code: "W203" | "W204",
  fixIncludes: string,
  config: CmConfig = DEFAULT_CONFIG,
): void {
  const v = evalCmd(command, tools, config);
  const d = v.diagnostics.find((item) => item.code === code);
  assert(v.ok, `${command}: expected warn-only ok=true`);
  assert(
    d !== undefined,
    `${command}: expected ${code}, got [${v.diagnostics.map((x) => x.code).join(",")}]`,
  );
  assert(
    d !== undefined && (d.fix ?? "").includes(fixIncludes),
    `${command}: expected fix containing '${fixIncludes}', got '${d?.fix ?? ""}'`,
  );
}

function expectClean(
  command: string,
  tools: ToolAvailabilityOverride,
  config: CmConfig = DEFAULT_CONFIG,
): void {
  const v = evalCmd(command, tools, config);
  assert(
    v.ok && v.diagnostics.length === 0,
    `${command}: expected 0 diagnostics, got [${v.diagnostics.map((x) => `${x.code}:${x.message}`).join("; ")}]`,
  );
}

export const TOOL_PRIORITY_SELFTEST_CASES: readonly ExtraSelftestCase[] = [
  {
    name: "toolPriority: 3-tier AST search ladder (ast-grep > rg > grep) with silent fallback",
    run: () => {
      // Full stack: ast-grep available
      expectWarnTool(
        "grep -rn foo src/app.ts",
        FULL_STACK,
        "W204",
        "ast-grep run -p foo src/app.ts",
      );
      expectWarnTool("rg -n foo src/app.py", FULL_STACK, "W204", "ast-grep run -p foo src/app.py");
      expectWarnTool("rg -n foo main.rs", FULL_STACK, "W204", "ast-grep run -p foo main.rs");
      expectClean("ast-grep run -p foo src/app.ts", FULL_STACK);

      // Mid stack: ast-grep absent, rg available -> grep suggests rg, rg passes silently
      expectWarnTool("grep -rn foo src/app.ts", MID_STACK, "W203", "rg -n foo src/app.ts");
      expectClean("rg -n foo src/app.ts", MID_STACK);

      // Minimal stack: only grep available -> silent fallback passes everything
      expectClean("grep -rn foo src/app.ts", LEGACY_ONLY);
      expectClean("grep -rn foo src/", LEGACY_ONLY);
    },
  },
  {
    name: "toolPriority: suffix, filter, redirect, mixed-target, and non-AST precision",
    run: () => {
      // Directory / general text / stdin pipe
      expectClean("rg -n foo src/", FULL_STACK);
      expectClean("rg -n foo README.md", FULL_STACK);
      expectWarnTool("ps aux | grep bun", FULL_STACK, "W203", "rg -n bun");

      // Type filters, globs, and stdin redirect
      expectWarnTool("rg -t ts foo src/", FULL_STACK, "W204", "ast-grep run -l ts -p foo src/");
      expectWarnTool("rg -g '*.rs' foo .", FULL_STACK, "W204", "ast-grep run -l rs -p foo .");
      expectWarnTool(
        "grep --include='*.py' foo src/",
        FULL_STACK,
        "W204",
        "ast-grep run -l py -p foo src/",
      );
      expectWarnTool("rg foo < src/app.ts", FULL_STACK, "W204", "ast-grep run -p foo src/app.ts");

      // Pattern looks like filename, mixed targets, multi-AST languages, and unsupported .sql
      expectClean("rg -n 'main.ts' README.md", FULL_STACK);
      expectClean("rg -n foo src/app.ts README.md", FULL_STACK);
      expectClean("rg -n foo a.ts b.py", FULL_STACK);
      expectClean("rg -n foo query.sql", FULL_STACK);
    },
  },
  {
    name: "toolPriority: non-AST rg flags and grep -F exemptions",
    run: () => {
      expectClean("rg -F 'TODO' src/app.ts", FULL_STACK);
      expectClean("rg -v foo src/app.ts", FULL_STACK);
      expectClean("rg -c foo src/app.ts", FULL_STACK);
      expectClean("rg -P '(?<=a)b' src/app.ts", FULL_STACK);
      expectClean("rg -i foo src/app.ts", FULL_STACK);
      expectClean("rg --files src/", FULL_STACK);
      // grep -F / grep -v cannot use ast-grep, but still upgrade faithfully to rg
      expectWarnTool("grep -F 'TODO' src/app.ts", FULL_STACK, "W203", "rg -n -F TODO src/app.ts");
      expectWarnTool("ls -A | grep -v zip", FULL_STACK, "W203", "rg -v zip");
      expectWarnTool("grep -nv error app.log", FULL_STACK, "W203", "rg -n -v error app.log");
      expectClean("grep -F 'TODO' src/app.ts", LEGACY_ONLY);
    },
  },
  {
    name: "toolPriority: structured data families (json/jsonl/yaml/toml/xml/csv/parquet)",
    run: () => {
      // JSON -> jq -> rg -> grep; awk on json -> jq
      expectWarnTool("grep foo config.json", FULL_STACK, "W204", "jq '<query>' config.json");
      expectWarnTool("rg foo config.json", FULL_STACK, "W204", "jq '<query>' config.json");
      expectWarnTool(
        "awk '{print $1}' config.json",
        FULL_STACK,
        "W204",
        "jq '<query>' config.json",
      );
      expectWarnTool("grep foo config.json", MID_STACK, "W203", "rg -n foo config.json");
      expectClean("rg foo config.json", MID_STACK);
      expectClean("grep foo config.json", LEGACY_ONLY);
      expectClean("awk '{print $1}' config.json", LEGACY_ONLY);

      // YAML / TOML / XML -> yq
      expectWarnTool("rg port app.yaml", FULL_STACK, "W204", "yq '<query>' app.yaml");
      expectWarnTool(
        "awk -F= '{print $2}' Cargo.toml",
        FULL_STACK,
        "W204",
        "yq '<query>' Cargo.toml",
      );
      expectWarnTool("grep item feed.xml", FULL_STACK, "W204", "yq '<query>' feed.xml");

      // CSV / Parquet -> duckdb / mlr
      expectWarnTool("rg alice users.csv", FULL_STACK, "W204", "duckdb");
      expectWarnTool("cut -d, -f1 users.csv", FULL_STACK, "W204", "duckdb");
      expectWarnTool("grep foo events.parquet", FULL_STACK, "W204", "duckdb");
      expectWarnTool("cut -d, -f1 users.csv", new Set(["mlr", "cut"]), "W204", "mlr --csv");

      // Plain text and piped awk/cut stay clean
      expectClean("awk '{print $1}' notes.txt", FULL_STACK);
      expectClean("ps aux | awk '{print $2}'", FULL_STACK);

      // Full-text/regex/comment/context rg and co-invocation on text structured files stay clean
      expectClean(
        "rg -n 'xlw|subscription|dingyue|qd\\.' /etc/clash/config.yaml ~/.config/clash/config.yaml",
        FULL_STACK,
      );
      expectClean("rg -F '# comment' app.yaml", FULL_STACK);
      expectClean("rg -i port app.yaml", FULL_STACK);
      expectClean("rg -C 2 port app.yaml", FULL_STACK);
      expectClean("yq 'keys' app.yaml; rg -n port app.yaml", FULL_STACK);
      expectWarnTool(
        "rg port ~/.config/clash/config.yaml",
        FULL_STACK,
        "W204",
        "yq '<query>' ~/.config/clash/config.yaml",
      );
      expectWarnTool("rg -F foo events.parquet", FULL_STACK, "W204", "duckdb");
    },
  },
  {
    name: "toolPriority: replace (sed/sd) and file discovery (find/fd/fdfind)",
    run: () => {
      expectWarnTool(
        "sed -i 's/a/b/g' src/app.ts",
        FULL_STACK,
        "W204",
        "ast-grep run -p a -r b -U src/app.ts",
      );
      expectWarnTool("sed -i 's/a/b/g' src/app.ts", MID_STACK, "W203", "sd a b src/app.ts");
      expectClean("sed -i 's/a/b/g' src/app.ts", LEGACY_ONLY);
      expectWarnTool("sed -i 's/a/b/g' notes.txt", FULL_STACK, "W203", "sd a b notes.txt");
      expectClean("sed -n '10,20p' src/app.ts", FULL_STACK);

      expectWarnTool("find src -name '*.ts'", FULL_STACK, "W203", "fd -g '*.ts' src");
      expectWarnTool(
        "find . -type f -not -name '*.zip'",
        FULL_STACK,
        "W203",
        "fd -g '*' -E '*.zip' -t f .",
      );
      expectWarnTool(
        "find /app -maxdepth 2 -type f ! -name '*.log'",
        FULL_STACK,
        "W203",
        "fd -g '*' -E '*.log' -d 2 -t f /app",
      );
      expectClean("find . -not -type d", FULL_STACK);
      expectClean("find . -name '*.c' -o -name '*.h'", FULL_STACK);
      expectWarnTool(
        "find src -name '*.ts'",
        new Set(["fdfind", "find"]),
        "W203",
        "fdfind -g '*.ts' src",
      );
      expectClean("find src -name '*.ts'", LEGACY_ONLY);
      expectClean("find . -mtime +7 -delete", FULL_STACK);
    },
  },
  {
    name: "toolPriority: config validation, custom rules, and hook agy enforcement",
    run: () => {
      const parsed = parseConfigObject({
        toolPriority: {
          mode: "auto",
          astCode: true,
          structuredData: true,
          extraAstExtensions: ["vue"],
          customRules: [
            {
              extensions: [".proto"],
              intents: ["search"],
              tiers: [["buf"], ["rg"], ["grep"]],
            },
          ],
        },
      });
      assert(parsed.ok, "valid toolPriority config must parse");
      if (parsed.ok) {
        expectWarnTool("rg -n MyComp App.vue", FULL_STACK, "W204", "ast-grep", parsed.config);
        expectWarnTool(
          "rg -n User service.proto",
          new Set(["buf", "rg", "grep"]),
          "W204",
          "buf ...",
          parsed.config,
        );
      }

      const badExt = parseConfigObject({ toolPriority: { extraAstExtensions: ["*.ts"] } });
      assert(!badExt.ok, "wildcard extension in extraAstExtensions must fail");
      const badRule = parseConfigObject({
        toolPriority: { customRules: [{ extensions: [".x"], tiers: [] }] },
      });
      assert(!badRule.ok, "empty customRules tiers must fail");
      const badHookGate = parseConfigObject({ toolPriority: { hookGate: "invalid" } });
      assert(!badHookGate.ok, "invalid toolPriority.hookGate must fail");
      const strictHookCfg = parseConfigObject({ toolPriority: { hookGate: "strict" } });
      assert(
        strictHookCfg.ok && strictHookCfg.config.toolPriority.hookGate === "strict",
        "valid toolPriority.hookGate must parse",
      );

      const tmpBase = process.env.TMPDIR || os.tmpdir();
      const hookDir = path.join(tmpBase, `cm-toolprio-hook-${process.pid}-${Date.now()}`);
      const runHook = (cmd: string, tools: ToolAvailabilityOverride = FULL_STACK) =>
        evaluateAgyHookInput(
          JSON.stringify({
            cwd: hookDir,
            toolCall: { name: "run_command", args: { CommandLine: cmd } },
          }),
          tools,
        );

      try {
        mkdirSync(hookDir, { recursive: true });

        // 1. Default soft-gate (no cm.config.json): denies W203/W204 with # cm-allow hint
        const softW204 = runHook("rg -n foo src/app.ts");
        assert(
          softW204.decision === "deny" &&
            softW204.reason.includes("W204") &&
            softW204.reason.includes("# cm-allow[W204]"),
          "default hookGate=soft must deny W204 with self-exemption hint",
        );
        const softW203 = runHook("grep -rn foo notes.txt");
        assert(
          softW203.decision === "deny" && softW203.reason.includes("W203"),
          "default hookGate=soft must deny W203",
        );

        // 2. Agent self-exemption (trailing & standalone) and quoted fake check
        assert(
          runHook("rg -n foo src/app.ts # cm-allow[W204]: searching comment pattern").decision ===
            "allow",
          "trailing # cm-allow[W204] with reason must allow",
        );
        assert(
          runHook("# cm-allow[W203]: legacy flags required\ngrep -rn foo notes.txt").decision ===
            "allow",
          "standalone # cm-allow[W203] on preceding line must allow",
        );
        assert(
          runHook(
            "set -o pipefail; # cm-allow[W204]: multiline check\npython3 -c 'pass'\nrg -n foo /tmp/exp.py",
          ).decision === "allow",
          "command-scoped # cm-allow[W204] must allow multi-line shell command",
        );
        expectClean("rg -n 'FAKE_SYM=|STRBUF=' /tmp/exp.py", FULL_STACK);
        expectWarnTool("grep -n 'FAKE_SYM=|STRBUF=' /tmp/exp.py", FULL_STACK, "W203", "rg -n");
        expectWarnTool("sed -i 's/^A=1$/A=2/; s/^B=1$/B=2/' /tmp/exp.py", FULL_STACK, "W203", "sd");
        expectClean("rg -n 'io = ' exp.py", FULL_STACK);
        expectWarnTool("grep -n 'io = ' exp.py", FULL_STACK, "W203", "rg -n");
        expectClean("rg -n 'def ' exp.py", FULL_STACK);
        expectClean("rg -n 'def ret2dlresolve' -A 30 exp.py", FULL_STACK);
        expectClean("rg -n -C 2 foo exp.py", FULL_STACK);
        expectWarnTool(
          "grep -A1 rodata dump.txt",
          FULL_STACK,
          "W203",
          "rg -n -A 1 rodata dump.txt",
        );
        expectWarnTool("sed -i 's/foo/def bar/' exp.py", FULL_STACK, "W203", "sd");
        const fakeQuoted = runHook("echo '# cm-allow[W204]: fake' && rg -n foo src/app.ts");
        assert(
          fakeQuoted.decision === "deny" && fakeQuoted.reason.includes("W204"),
          "quoted # cm-allow string must NOT suppress W204",
        );

        // 3. Invalid / forbidden shell self-exemptions fail closed
        const missingReason = runHook("rg -n foo src/app.ts # cm-allow[W204]");
        assert(
          missingReason.decision === "deny" && missingReason.reason.includes("E001"),
          "shell # cm-allow without reason must fail with E001",
        );
        const hardExempt = runHook("sleep 5 # cm-allow[E101]: wait");
        assert(
          hardExempt.decision === "deny" &&
            hardExempt.reason.includes("E002") &&
            hardExempt.reason.includes("E101"),
          "shell # cm-allow[E101] must fail closed with E002",
        );
        const boundaryExempt = runHook("echo '{}' > cm.config.json # cm-allow[E301]: edit");
        assert(
          boundaryExempt.decision === "deny" &&
            boundaryExempt.reason.includes("E002") &&
            boundaryExempt.reason.includes("E301"),
          "shell # cm-allow[E301] must fail closed with E002",
        );

        // 4. Minimal host fallback remains silently allowed even under default soft-gate
        assert(
          runHook("grep -rn foo src/app.ts", LEGACY_ONLY).decision === "allow",
          "minimal host fallback must allow grep silently",
        );

        // 5. Human policy: hookGate=strict forbids self-exemption
        writeFileSync(
          path.join(hookDir, "cm.config.json"),
          JSON.stringify({ toolPriority: { mode: "static", hookGate: "strict" } }),
        );
        const strictBlocked = runHook("rg -n foo src/app.ts # cm-allow[W204]: override");
        assert(
          strictBlocked.decision === "deny" && strictBlocked.reason.includes("E002"),
          "hookGate=strict must reject # cm-allow with E002",
        );
        const strictNoHint = runHook("rg -n foo src/app.ts");
        assert(
          strictNoHint.decision === "deny" &&
            strictNoHint.reason.includes("BLOCKED[W203/W204]") &&
            strictNoHint.reason.includes("self-exemption disabled") &&
            !strictNoHint.reason.includes("hookGate"),
          "hookGate=strict denial should report clean BLOCKED message without hookGate leak",
        );

        // 6. Human opt-out via hookGate=off or diagnostics.warn / diagnostics.off
        writeFileSync(
          path.join(hookDir, "cm.config.json"),
          JSON.stringify({ toolPriority: { hookGate: "off" } }),
        );
        assert(
          runHook("rg -n foo src/app.ts").decision === "allow",
          "hookGate=off must allow W204 in AGY hook",
        );
        writeFileSync(
          path.join(hookDir, "cm.config.json"),
          JSON.stringify({ diagnostics: { warn: ["W204"] } }),
        );
        assert(
          runHook("rg -n foo src/app.ts").decision === "allow",
          "diagnostics.warn=['W204'] must keep W204 non-blocking in AGY hook",
        );
      } finally {
        rmSync(hookDir, { recursive: true, force: true });
      }
    },
  },
  {
    name: "toolPriority: real host probe cache invalidates on PATH change",
    run: () => {
      const probe = createHostToolAvailability();
      const prevPath = process.env.PATH;
      try {
        process.env.PATH = "";
        assert(!probe.has("grep"), "empty PATH must report grep absent");
        process.env.PATH = prevPath;
        assert(
          probe.has("sh") || probe.has("ls") || prevPath === undefined,
          "restored PATH probe check",
        );
      } finally {
        if (prevPath === undefined) {
          delete process.env.PATH;
        } else {
          process.env.PATH = prevPath;
        }
      }
    },
  },
];
