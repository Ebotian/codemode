import type {
  LogResponse,
  OutputFormat,
  ReproResponse,
  SessionSummary,
  StepResponse,
} from "./protocol.ts";

export const PRIME_CARD = [
  "@CM-PTY   Stateful streaming PTY driver (1D delta output, zero MCP).",
  "@CMD      cm-pty open [--profile auto|gdb|lldb|pwndbg|gef|r2|python|raw] -- <cmd...>",
  "          cm-pty send <id> [cmd|stdin-lines] [--bare] [--full] | read <id> | interrupt <id>",
  "          cm-pty log <id> --lines A-B | repro <id> | list | close <id|--all>",
  "@RULE     Use native debugger commands (b/r/c/n/s/bt/x/p). Multi-line send runs sequentially.",
  "          Outputs are delta-only; pwndbg/gef panels diff into @REG_DELTA/@STACK_DELTA/@BT.",
  "@TRUNC    On omitted lines, use the printed 'cm-pty log ... --lines A-B' command.",
].join("\n");

export function formatStepOutput(step: StepResponse, format: OutputFormat): string {
  if (format === "json") {
    return JSON.stringify(step);
  }
  if (format === "bare") {
    return step.output;
  }

  const parts: string[] = [
    `@PTY id=${step.id}`,
    `profile=${step.profile}`,
    `seq=${step.seq}`,
    `state=${step.state}`,
    `mode=${step.mode}`,
    `dt=${step.elapsedMs}ms`,
    `delta=${step.deltaLines}L`,
  ];
  if (step.truncated) {
    parts.push(`omitted=${step.omittedLines}L`);
  }
  if (step.timedOut) {
    parts.push("timeout=1");
  }
  if (step.exitCode !== null) {
    parts.push(`exit=${step.exitCode}`);
  }

  const lines: string[] = [parts.join(" ")];
  if (step.mode === "alt-screen") {
    lines.push("@HINT alt-screen TUI active; send quit/q or use stream-mode CLI flags");
  } else if (step.timedOut) {
    lines.push(
      `@HINT command still running; run 'cm-pty read ${step.id}' or 'cm-pty interrupt ${step.id}'`,
    );
  }
  if (step.output.length > 0) {
    lines.push(step.output);
  }
  return lines.join("\n");
}

export function formatLogOutput(log: LogResponse, format: OutputFormat): string {
  if (format === "json") {
    return JSON.stringify(log);
  }
  if (format === "bare") {
    return log.output;
  }
  const header = `@LOG id=${log.id} lines=${log.startLine}-${log.endLine}/${log.totalLines}`;
  return log.output.length > 0 ? `${header}\n${log.output}` : header;
}

export function formatReproOutput(repro: ReproResponse, format: OutputFormat): string {
  if (format === "json") {
    return JSON.stringify(repro);
  }
  return repro.script;
}

export function formatStatusOutput(summary: SessionSummary, format: OutputFormat): string {
  if (format === "json") {
    return JSON.stringify(summary);
  }
  if (format === "bare") {
    return `${summary.id}\t${summary.profile}\t${summary.state}\t${summary.pid}`;
  }
  const lines = [
    `@STATUS id=${summary.id} profile=${summary.profile} state=${summary.state} mode=${summary.mode} seq=${summary.seq} pid=${summary.pid}`,
    `cwd=${summary.cwd} lines=${summary.totalLines} exit=${summary.exitCode ?? "-"}`,
    `cmd=${summary.command.join(" ")}`,
    `log=${summary.logPath}`,
  ];
  return lines.join("\n");
}

export function formatListOutput(
  sessions: readonly SessionSummary[],
  format: OutputFormat,
): string {
  if (format === "json") {
    return JSON.stringify({ sessions });
  }
  if (format === "bare") {
    return sessions.map((s) => `${s.id}\t${s.profile}\t${s.state}\t${s.pid}`).join("\n");
  }
  if (sessions.length === 0) {
    return "@LIST count=0";
  }
  const lines = [`@LIST count=${sessions.length}`];
  for (const s of sessions) {
    lines.push(
      `  ${s.id} profile=${s.profile} state=${s.state} seq=${s.seq} pid=${s.pid} lines=${s.totalLines} cmd=${s.command.join(" ")}`,
    );
  }
  return lines.join("\n");
}
