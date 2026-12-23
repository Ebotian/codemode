import {
  ALL_DIAGNOSTIC_CODES,
  ALL_DIAGNOSTIC_GROUPS,
  type DiagnosticCode,
  getDiagnosticSpec,
} from "../../core/codes.ts";

export function renderExplainAll(): string {
  const lines: string[] = ["cm diagnostic codes", ""];
  for (const group of ALL_DIAGNOSTIC_GROUPS) {
    lines.push(`[${group}]`);
    for (const code of ALL_DIAGNOSTIC_CODES) {
      const spec = getDiagnosticSpec(code);
      if (spec.group !== group) continue;
      const sev = spec.defaultSeverity.padEnd(10);
      const sup = spec.suppressible ? "suppressible" : "fixed       ";
      lines.push(`  ${spec.code}  ${sev}  ${sup}  ${spec.summary}`);
    }
    lines.push("");
  }
  lines.push("Run 'cm explain <CODE>' for rationale and examples.");
  return lines.join("\n");
}

export function renderExplainCode(code: DiagnosticCode): string {
  const spec = getDiagnosticSpec(code);
  const suppressibleLine = !spec.suppressible
    ? "no"
    : code === "W203" || code === "W204"
      ? "yes (shell '# cm-allow[CODE]: <reason>', unless toolPriority.hookGate=strict)"
      : "yes (source lint only, requires reason)";
  const lines = [
    `${spec.code} [${spec.group}]`,
    `severity:     ${spec.defaultSeverity}`,
    `suppressible: ${suppressibleLine}`,
    `summary:      ${spec.summary}`,
    "",
    "rationale:",
    `  ${spec.rationale}`,
    "",
    "bad:",
    ...spec.badExample.split("\n").map((l) => `  ${l}`),
    "",
    "good:",
    ...spec.goodExample.split("\n").map((l) => `  ${l}`),
  ];
  return lines.join("\n");
}
