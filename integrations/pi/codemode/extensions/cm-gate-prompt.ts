import { accessSync, constants } from "node:fs";
import path from "node:path";

export const GATE_MODERN_TOOLS = [
  "ast-grep",
  "duckdb",
  "fd",
  "fdfind",
  "jq",
  "mlr",
  "rg",
  "sd",
  "xmllint",
  "yq",
] as const;

export type GateModernTool = (typeof GATE_MODERN_TOOLS)[number];

export const GATE_PRIORITY_DECLARATIONS: Readonly<Record<GateModernTool, string>> = {
  "ast-grep": "ast-grep(code)",
  duckdb: "duckdb(.csv/.tsv/.jsonl/.parquet)",
  fd: "fd>find",
  fdfind: "fdfind>find",
  jq: "jq(.json/.jsonl)",
  mlr: "mlr(.csv/.tsv/.jsonl)",
  rg: "rg>grep",
  sd: "sd>sed",
  xmllint: "xmllint(.xml)",
  yq: "yq(.yaml/.yml/.toml/.xml)",
};

function isExecutableOnPath(tool: string): boolean {
  const pathEnv = process.env.PATH ?? "";
  for (const dir of pathEnv.split(path.delimiter)) {
    if (dir.length === 0) continue;
    try {
      accessSync(path.join(dir, tool), constants.X_OK);
      return true;
    } catch (err) {
      void err;
    }
  }
  return false;
}

export function resolveDeclaredAvailableTools(
  explicitTools: readonly string[] | undefined,
): readonly GateModernTool[] {
  if (explicitTools !== undefined) {
    const allowed = new Set<string>(explicitTools);
    return GATE_MODERN_TOOLS.filter((tool) => allowed.has(tool));
  }
  return GATE_MODERN_TOOLS.filter((tool) => isExecutableOnPath(tool));
}

export interface GateSectionOptions {
  readonly hasPty: boolean;
  readonly hasRo: boolean;
  readonly toolGate: "soft" | "strict" | "off";
  readonly availableTools: readonly string[] | undefined;
}

export function buildGateSectionJsonl(opts: GateSectionOptions): string {
  const lines = [
    JSON.stringify({
      id: "cm.gate",
      level: "MUST",
      scope: "tool_call",
      rule: "On gate denial, apply fix or exempt pragma before retry; MUST NOT bypass.",
    }),
    JSON.stringify({
      id: "cm.hygiene",
      level: "MUST",
      scope: "bash",
      rule: "E101: no sleep/time.sleep (<=0.5s socket pacing ok); E106: 'set -o pipefail; <cmd> | head/tail/tee' for python3/gcc/make/cargo/bun/node/./bin.",
    }),
  ];

  if (opts.toolGate === "soft" || opts.toolGate === "strict") {
    const activeTools = resolveDeclaredAvailableTools(opts.availableTools);
    if (activeTools.length > 0) {
      const substitutions = activeTools.map((tool) => GATE_PRIORITY_DECLARATIONS[tool]).join("; ");
      const exemptSuffix =
        opts.toolGate === "soft" ? " | exempt: # cm-allow[W203,W204]: <reason>" : "";
      lines.push(
        JSON.stringify({
          id: "cm.priority",
          level: opts.toolGate === "strict" ? "MUST" : "SHOULD",
          scope: "bash",
          rule: `W203/W204: ${substitutions}${exemptSuffix}`,
        }),
      );
    }
  }

  if (opts.hasPty) {
    lines.push(
      JSON.stringify({
        id: "cm.pty",
        level: "MUST",
        scope: "interactive",
        rule: "Use tools.cm_pty for interactive debuggers/REPLs/TUIs; tools.bash for one-shot/script runs.",
      }),
    );
  }
  if (opts.hasRo) {
    lines.push(
      JSON.stringify({
        id: "cm.ro",
        level: "MUST NOT",
        scope: "write,edit,bash",
        rule: "Modify @RO paths enforced by active CLI policy.",
      }),
    );
  }
  return lines.join("\n");
}
