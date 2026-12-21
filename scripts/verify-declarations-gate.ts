import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import {
  buildGateSectionJsonl,
  GATE_MODERN_TOOLS,
} from "../integrations/pi/codemode/extensions/cm-gate-prompt.ts";
import { evaluatePiHookInput, type PiHookDecision } from "../src/cli/hook-pi.ts";
import { assert, ROOT_DIR } from "./verify-declarations-schema.ts";
import { validateJsonlRfc2119 } from "./verify-pi-live.ts";

const LEGACY_TOOL_NAMES = new Set([
  "grep",
  "egrep",
  "fgrep",
  "sed",
  "find",
  "awk",
  "gawk",
  "mawk",
  "nawk",
  "cut",
]);

function extractGateModernToolsAst(): string[] {
  const filePath = path.join(ROOT_DIR, "integrations/pi/codemode/extensions/cm-gate-prompt.ts");
  const src = readFileSync(filePath, "utf8");
  const sf = ts.createSourceFile(filePath, src, ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || decl.name.text !== "GATE_MODERN_TOOLS") continue;
      let init = decl.initializer;
      if (init !== undefined && ts.isAsExpression(init)) {
        init = init.expression;
      }
      if (init !== undefined && ts.isArrayLiteralExpression(init)) {
        for (const elem of init.elements) {
          if (ts.isStringLiteral(elem)) out.push(elem.text);
        }
      }
    }
  }
  return out.sort();
}

function extractCatalogModernToolsAst(): string[] {
  const filePath = path.join(ROOT_DIR, "src/rules/tool-priority-catalog.ts");
  const src = readFileSync(filePath, "utf8");
  const sf = ts.createSourceFile(filePath, src, ts.ScriptTarget.Latest, true);
  const found = new Set<string>();

  const collectFromExpr = (node: ts.Node): void => {
    if (ts.isArrayLiteralExpression(node)) {
      const hasNestedArray = node.elements.some((el) => ts.isArrayLiteralExpression(el));
      if (hasNestedArray) {
        for (const tier of node.elements) {
          if (!ts.isArrayLiteralExpression(tier)) continue;
          for (const item of tier.elements) {
            if (ts.isStringLiteral(item) && !LEGACY_TOOL_NAMES.has(item.text)) {
              found.add(item.text);
            }
          }
        }
      }
    }
    ts.forEachChild(node, collectFromExpr);
  };

  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === "getPriorityTiers") {
      collectFromExpr(stmt);
    }
  }
  return [...found].sort();
}

function parseSectionRows(text: string): ReadonlyMap<string, Record<string, unknown>> {
  const check = validateJsonlRfc2119(text);
  assert(check.ok, `invalid <codemode_gate> JSONL+RFC2119: ${check.error ?? "unknown"}`);
  const map = new Map<string, Record<string, unknown>>();
  for (const line of text.split("\n")) {
    const obj = JSON.parse(line) as Record<string, unknown>;
    assert(typeof obj.id === "string", `missing id in gate row: ${line}`);
    assert(!map.has(obj.id), `duplicate gate row id: ${obj.id}`);
    map.set(obj.id, obj);
  }
  return map;
}

function parsePriorityRule(rule: string): {
  readonly tools: readonly string[];
  readonly exempt: string | null;
} {
  const m = /^W203\/W204: (.+?)(?: \| exempt: (# cm-allow\[[^\]]+\]: <reason>))?$/.exec(rule);
  assert(m !== null, `malformed cm.priority rule: ${rule}`);
  const rawList = m[1] ?? "";
  const tools: string[] = [];
  const seen = new Set<string>();
  for (const seg of rawList.split("; ")) {
    const tm = /^([a-z0-9-]+)(?:>|\()/.exec(seg);
    assert(tm !== null, `malformed cm.priority entry '${seg}' in rule: ${rule}`);
    const name = tm[1] ?? "";
    assert(!seen.has(name), `duplicate tool '${name}' in cm.priority rule: ${rule}`);
    seen.add(name);
    tools.push(name);
  }
  return { tools, exempt: m[2] ?? null };
}

function evalBash(
  command: string,
  toolGate: "soft" | "strict" | "off",
  availableTools: readonly string[],
): PiHookDecision {
  return evaluatePiHookInput(
    JSON.stringify({
      cwd: ROOT_DIR,
      toolName: "bash",
      input: { command },
      policy: { toolGate, availableTools },
    }),
  );
}

function assertDeniedWithCode(decision: PiHookDecision, code: string, label: string): void {
  assert(decision.decision === "deny", `${label}: expected deny(${code}), got allow`);
  assert(
    decision.reason.includes(`"code":"${code}"`),
    `${label}: expected code ${code}, got ${decision.reason}`,
  );
  const parsed = JSON.parse(decision.reason.split("\n")[0] ?? "{}") as Record<string, unknown>;
  assert(
    !("repro" in parsed) && !("notes" in parsed) && !("span" in parsed),
    `${label}: Pi denial JSONL must omit repro/notes/span, got ${decision.reason}`,
  );
}

export function verifyGateDeclarationsLive(): number {
  let checks = 0;

  // 1. AST bijection: GATE_MODERN_TOOLS == modern tools in src/rules/tool-priority-catalog.ts
  const gateAst = extractGateModernToolsAst();
  const catalogAst = extractCatalogModernToolsAst();
  assert(
    JSON.stringify(gateAst) === JSON.stringify(catalogAst),
    `GATE_MODERN_TOOLS AST mismatch: gate=${JSON.stringify(gateAst)} catalog=${JSON.stringify(catalogAst)}`,
  );
  checks++;

  const fullTools = [...GATE_MODERN_TOOLS];

  // 2. Shell hygiene (E101 + E106) declared in all modes and paired against real hook-pi
  const softRows = parseSectionRows(
    buildGateSectionJsonl({
      hasPty: true,
      hasRo: false,
      toolGate: "soft",
      availableTools: fullTools,
    }),
  );
  assert(
    softRows.has("cm.gate") && softRows.has("cm.hygiene") && softRows.has("cm.pty"),
    "soft missing base rows",
  );
  assert(!softRows.has("cm.ro"), "soft with hasRo=false must omit cm.ro");
  const softGateRow = softRows.get("cm.gate");
  assert(
    softGateRow !== undefined && !String(softGateRow.rule).toLowerCase().includes("sleep"),
    "cm.gate must not duplicate sleep hygiene rule",
  );
  const softPrio = softRows.get("cm.priority");
  assert(
    softPrio !== undefined && softPrio.level === "SHOULD",
    "soft must emit SHOULD cm.priority",
  );
  assert(
    JSON.stringify(Object.keys(softPrio).sort()) ===
      JSON.stringify(["id", "level", "rule", "scope"]),
    `soft cm.priority must contain no duplicate keys: ${JSON.stringify(softPrio)}`,
  );
  const softParsed = parsePriorityRule(String(softPrio.rule));
  assert(
    JSON.stringify([...softParsed.tools].sort()) === JSON.stringify([...fullTools].sort()),
    `soft cm.priority tools mismatch: ${JSON.stringify(softParsed.tools)}`,
  );
  assert(
    softParsed.exempt === "# cm-allow[W203,W204]: <reason>",
    `soft cm.priority must declare exact '# cm-allow[W203,W204]: <reason>', got ${String(softParsed.exempt)}`,
  );

  assertDeniedWithCode(evalBash("sleep 1", "soft", fullTools), "E101", "E101 bad");
  assert(evalBash("echo ok", "soft", fullTools).decision === "allow", "E101 good");
  assert(
    evalBash(
      "python3 -c 'import time, socket\ns = socket.socket()\ntime.sleep(0.5)\ns.send(b\"a\")'",
      "soft",
      fullTools,
    ).decision === "allow",
    "E101 0.5s socket pacing allow",
  );
  assertDeniedWithCode(
    evalBash(
      "python3 -c 'import time, socket\ns = socket.socket()\ntime.sleep(0.6)\ns.send(b\"a\")'",
      "soft",
      fullTools,
    ),
    "E101",
    "E101 0.6s socket pacing deny",
  );
  assertDeniedWithCode(
    evalBash(
      "python3 -c 'import time, socket\ns = socket.socket()\nfor _ in range(3):\n    time.sleep(0.5)\n    s.send(b\"a\")'",
      "soft",
      fullTools,
    ),
    "E101",
    "E101 loop 0.5s deny",
  );
  assertDeniedWithCode(
    evalBash("python3 -c 'print(1)' | head -n 1", "soft", fullTools),
    "E106",
    "E106 bad",
  );
  assert(
    evalBash("/lib/x86_64-linux-gnu/libc.so.6 | head -2", "soft", fullTools).decision === "allow",
    "E106 libc.so.6 allow",
  );
  assertDeniedWithCode(evalBash("./bin | head -2", "soft", fullTools), "E106", "E106 ./bin deny");
  assert(
    evalBash("set -o pipefail; python3 -c 'print(1)' | head -n 1", "soft", fullTools).decision ===
      "allow",
    "E106 good",
  );
  assert(
    evalBash("rg -n 'def ret2dlresolve' -A 30 a.py", "soft", fullTools).decision === "allow",
    "W204 def+name with -A allow",
  );
  assertDeniedWithCode(
    evalBash("rg -n 'foo(1)' a.py", "soft", fullTools),
    "W204",
    "W204 foo(1) deny",
  );
  assertDeniedWithCode(evalBash("grep -n x a.txt", "soft", fullTools), "W203", "soft W203 bad");
  assert(evalBash("rg -n x a.txt", "soft", fullTools).decision === "allow", "soft W203 good");
  assert(
    evalBash("grep -n x a.txt # cm-allow[W203]: verif", "soft", fullTools).decision === "allow",
    "soft W203 exempt",
  );
  assert(
    evalBash("grep -n x a.txt # cm-allow[W203,W204]: verif", "soft", fullTools).decision ===
      "allow",
    "soft W203,W204 combined exempt on W203",
  );
  assertDeniedWithCode(
    evalBash("grep -n x a.txt # cm-allow[W203|W204]: verif", "soft", fullTools),
    "E003",
    "pipe separator rejected with E003",
  );
  assertDeniedWithCode(
    evalBash("sed -i 's/a/b/' a.py", "soft", fullTools),
    "W204",
    "soft W204 bad",
  );
  assert(
    evalBash("ast-grep run -p 'a' a.py", "soft", fullTools).decision === "allow",
    "soft W204 good",
  );
  assert(
    evalBash("sed -i 's/a/b/' a.py # cm-allow[W204]: verif", "soft", fullTools).decision ===
      "allow",
    "soft W204 exempt",
  );
  assert(
    evalBash("sed -i 's/a/b/' a.py # cm-allow[W203,W204]: verif", "soft", fullTools).decision ===
      "allow",
    "soft W203,W204 combined exempt on W204",
  );
  checks += 20;

  // 3. strict mode: cm.priority is MUST, no exempt suffix, real hook denies cm-allow
  const strictRows = parseSectionRows(
    buildGateSectionJsonl({
      hasPty: false,
      hasRo: true,
      toolGate: "strict",
      availableTools: fullTools,
    }),
  );
  assert(!strictRows.has("cm.pty") && strictRows.has("cm.ro"), "strict pty/ro gating mismatch");
  const strictPrio = strictRows.get("cm.priority");
  assert(
    strictPrio !== undefined && strictPrio.level === "MUST",
    "strict must emit MUST cm.priority",
  );
  assert(
    JSON.stringify(Object.keys(strictPrio).sort()) ===
      JSON.stringify(["id", "level", "rule", "scope"]),
    `strict cm.priority must contain no duplicate keys: ${JSON.stringify(strictPrio)}`,
  );
  const strictParsed = parsePriorityRule(String(strictPrio.rule));
  assert(
    strictParsed.exempt === null && !String(strictPrio.rule).includes("cm-allow"),
    "strict cm.priority must omit cm-allow exemptions",
  );
  assertDeniedWithCode(
    evalBash("grep -n x a.txt # cm-allow[W203,W204]: verif", "strict", fullTools),
    "W203",
    "strict denies cm-allow",
  );
  checks += 2;

  // 4. off mode & empty toolset: cm.priority omitted and legacy commands allowed
  const offRows = parseSectionRows(
    buildGateSectionJsonl({
      hasPty: true,
      hasRo: false,
      toolGate: "off",
      availableTools: fullTools,
    }),
  );
  assert(!offRows.has("cm.priority"), "off mode must omit cm.priority");
  assert(evalBash("grep -n x a.txt", "off", fullTools).decision === "allow", "off allows grep");
  const emptyRows = parseSectionRows(
    buildGateSectionJsonl({ hasPty: true, hasRo: false, toolGate: "soft", availableTools: [] }),
  );
  assert(!emptyRows.has("cm.priority"), "empty availableTools must omit cm.priority");
  assert(evalBash("grep -n x a.txt", "soft", []).decision === "allow", "empty tools allows grep");
  checks += 4;

  // 5. Minus-one ablation for key modern tools: declaration drops tool AND real hook matches
  const ablations: ReadonlyArray<readonly [string, string, readonly string[]]> = [
    ["ast-grep", "grep -n helper a.py", ["rg", "sd", "fd", "jq", "yq", "mlr"]],
    ["rg", "grep -n alpha a.txt", ["ast-grep", "sd", "fd", "jq", "yq", "mlr"]],
    ["sd", "sed -i 's/a/b/g' a.txt", ["ast-grep", "rg", "fd", "jq", "yq", "mlr"]],
    ["fd", "find . -name '*.py'", ["ast-grep", "rg", "sd", "jq", "yq", "mlr"]],
    ["jq", "grep k a.json", ["ast-grep", "sd", "fd", "yq", "mlr"]],
    ["yq", "grep k a.yaml", ["ast-grep", "sd", "fd", "jq", "mlr"]],
    ["mlr", "cut -d, -f1 a.csv", ["ast-grep", "rg", "sd", "fd", "jq", "yq"]],
  ];
  for (const [removed, legacyCmd, remaining] of ablations) {
    const abRows = parseSectionRows(
      buildGateSectionJsonl({
        hasPty: true,
        hasRo: false,
        toolGate: "soft",
        availableTools: remaining,
      }),
    );
    const abPrio = abRows.get("cm.priority");
    assert(abPrio !== undefined, `ablation(${removed}) unexpectedly dropped cm.priority`);
    const abTools = [...parsePriorityRule(String(abPrio.rule)).tools].sort();
    const expectedRemaining = [...remaining].sort();
    assert(
      JSON.stringify(abTools) === JSON.stringify(expectedRemaining),
      `ablation(${removed}) mismatch: got=${JSON.stringify(abTools)} exp=${JSON.stringify(expectedRemaining)}`,
    );
    if (removed !== "ast-grep") {
      assert(
        evalBash(legacyCmd, "soft", remaining).decision === "allow",
        `ablation(${removed}) real hook still blocked '${legacyCmd}'`,
      );
    } else {
      assertDeniedWithCode(
        evalBash(legacyCmd, "soft", remaining),
        "W203",
        `ablation(ast-grep) falls back to rg`,
      );
    }
    checks++;
  }

  return checks;
}
