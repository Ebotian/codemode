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
  "ast-grep": "ast-grep on code files",
  duckdb: "duckdb on .csv/.tsv/.jsonl/.parquet",
  fd: "fd over find",
  fdfind: "fdfind over find",
  jq: "jq on .json/.jsonl",
  mlr: "mlr on .csv/.tsv/.jsonl",
  rg: "rg over grep",
  sd: "sd over sed",
  xmllint: "xmllint on .xml",
  yq: "yq on .yaml/.yml/.toml/.xml",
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
      rule: "On gate denial JSONL, apply reported fix or exempt syntax before retrying; MUST NOT bypass or sleep-poll.",
    }),
    JSON.stringify({
      id: "cm.hygiene",
      level: "MUST",
      scope: "bash",
      codes: ["E101", "E106"],
      rule: "Enforced shell hygiene: E101=no blind sleep/time.sleep; E106=prefix 'set -o pipefail;' when piping python3/gcc/make/cargo/bun/node or ./bin into head/tail/tee.",
    }),
  ];

  if (opts.toolGate === "soft" || opts.toolGate === "strict") {
    const activeTools = resolveDeclaredAvailableTools(opts.availableTools);
    if (activeTools.length > 0) {
      const substitutions = activeTools.map((tool) => GATE_PRIORITY_DECLARATIONS[tool]).join("; ");
      const exempt =
        opts.toolGate === "soft"
          ? ["# cm-allow[W203]: <reason>", "# cm-allow[W204]: <reason>"]
          : [];
      const exemptSuffix =
        opts.toolGate === "soft" ? ` (exempt via '${exempt[0]}' or '${exempt[1]}')` : "";
      lines.push(
        JSON.stringify({
          id: "cm.priority",
          level: opts.toolGate === "strict" ? "MUST" : "SHOULD",
          scope: "bash",
          gate: opts.toolGate,
          codes: ["W203", "W204"],
          tools: activeTools,
          exempt,
          rule: `Tool priority: ${substitutions}${exemptSuffix}.`,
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
        rule: "Use tools.cm_pty for interactive debuggers/REPLs/2D TUIs and use tools.bash for one-shot static analysis or file-backed scripts.",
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
