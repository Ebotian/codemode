import {
  type LogResponse,
  type OutputFormat,
  PTY_VERSION,
  type ReproResponse,
  type ScreenResponse,
  type SessionSummary,
  type StepResponse,
} from "../protocol.ts";
import type { ExtractedTuiFrame } from "../tui-extract.ts";

export const PTY_HELP_TEXT = `cm-pty ${PTY_VERSION} - atomic streaming + 2D TUI PTY driver for coding agents

Usage:
  cm-pty [--socket PATH] <command> [options]

Commands:
  open [--id NAME] [--profile P] [--cols N] [--rows N] [--prompt RE] [--with-init] [--timeout MS] [--idle MS]
       [--max-lines N] [--max-bytes N] [--focus-pane N] [--bare|--json] -- <cmd...>
  send <id> [command] [--expect RE] [--timeout MS] [--idle MS] [--max-lines N]
       [--max-bytes N] [--focus-pane N] [--full] [--bare|--json]
  key <id> <keys...> [--timeout MS] [--idle MS] [--max-lines N] [--max-bytes N]
       [--focus-pane N] [--full] [--bare|--json]
  read <id> [--expect RE] [--timeout MS] [--idle MS] [--max-lines N] [--max-bytes N]
       [--focus-pane N] [--full] [--bare|--json]
  screen <id> [--pane N] [--lines A-B] [--full] [--raw-grid] [--bare|--json]
  resize <id> <cols> <rows> [--json]
  interrupt <id> [--timeout MS] [--idle MS] [--bare|--json]
  log <id> [--lines A-B | --tail N] [--bare|--json]
  repro <id> [--json]
  status <id> [--bare|--json]
  list [--bare|--json]
  close <id | --all> [--json]
  daemon-stop [--json]

Standalone flags:
  --prime               Print compact 1D zero-shot agent protocol card
  --selftest            Run embedded unit and live daemon self-tests
  --version | -V        Print version and driver SHA-256
  --help | -h           Show this help

Profiles (-p / --profile):
  auto (default), gdb, lldb, pwndbg, gef, r2, python, tui, raw

Keys (for 'key'):
  Up, Down, Left, Right, Enter, Tab, BTab, Esc, Space, BS, Del, Home, End,
  PgUp, PgDn, F1..F12, C-a..C-z, M-<ch>, or literal text tokens

Exit codes: 0 = ok, 1 = session/runtime error, 2 = usage error, 3 = internal error`;

export const PRIME_CARD = [
  "@CM-PTY   Stateful streaming + 2D TUI PTY driver (1D delta output, zero MCP).",
  "@CMD      cm-pty open --id <name> [--profile auto|gdb|lldb|pwndbg|gef|r2|python|tui|raw] [--cols N] [--rows N] -- <cmd...>",
  "          cm-pty send <id> [cmd] [--timeout MS] (or pipe multi-line commands via stdin)",
  "          cm-pty key <id> <Up|Down|Enter|Tab|F1..F12|C-c|q> | screen <id> [--pane N] [--full]",
  "          cm-pty log <id> [--tail N] [--lines A-B] | read <id> | interrupt <id> | list | close <id|--all>",
  "@RULE     Stream profiles auto-detect prompts cleanly (omit --expect on gdb/lldb/python; use stdin for batches).",
  "          Inspect full stream history via 'log <id> --tail N' (use 'screen <id>' only for 2D TUIs).",
  "          2D TUIs emit @SEL/@ALERT/@KEYS and Bayesian @TUI_DELTA; jitter folds to @JITTER_FOLDED.",
  "@EXIT     0=ok | 1=session/runtime-error | 2=usage-error | 3=internal-error",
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
  if (step.mode === "alt-screen" && !step.output.startsWith("@TUI_") && step.state !== "exited") {
    lines.push("@HINT alt-screen TUI active; send key/screen or quit");
  } else if (step.timedOut && step.state === "ready") {
    lines.push(
      "@HINT session is ready at prompt (custom --expect did not match; omit --expect for normal commands)",
    );
  } else if (step.timedOut && step.state === "running") {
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

export function renderScreenSlice(
  frame: ExtractedTuiFrame,
  opts: {
    readonly pane?: number;
    readonly startLine?: number;
    readonly endLine?: number;
    readonly rawGrid?: boolean;
  } = {},
): string {
  if (opts.rawGrid === true) {
    const total = frame.rawGridLines.length;
    const start = Math.max(1, opts.startLine ?? 1);
    const end = Math.min(total, opts.endLine ?? total);
    return frame.rawGridLines.slice(start - 1, end).join("\n");
  }

  const out: string[] = [
    `@SCREEN cols=${frame.cols} rows=${frame.rows} panes=${frame.panes.length}`,
  ];
  if (frame.keysBar !== null) {
    out.push(`@KEYS   ${frame.keysBar}`);
  }
  const targetPanes =
    opts.pane !== undefined ? frame.panes.filter((p) => p.id === opts.pane) : frame.panes;
  for (const pane of targetPanes) {
    out.push(`@PANE[${pane.id}] ${pane.title} (${pane.rows.length}L)`);
    const rows =
      opts.pane !== undefined && (opts.startLine !== undefined || opts.endLine !== undefined)
        ? pane.rows.slice(
            Math.max(0, (opts.startLine ?? 1) - 1),
            Math.min(pane.rows.length, opts.endLine ?? pane.rows.length),
          )
        : pane.rows;
    for (const r of rows) {
      const tags: string[] = [];
      if (r.selected) tags.push("[*]");
      if (r.severity === "alert") tags.push("[!]");
      else if (r.severity === "warn") tags.push("[~]");
      const prefix = tags.length > 0 ? `${tags.join("")} ` : "";
      out.push(`  L${r.rowNum}: ${prefix}${r.text}`);
    }
  }
  return out.join("\n");
}

export function formatScreenOutput(screen: ScreenResponse, format: OutputFormat): string {
  if (format === "json") {
    return JSON.stringify(screen);
  }
  return screen.output;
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
