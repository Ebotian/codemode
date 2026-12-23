import type { DiagnosticCode } from "../codes.ts";

export interface SourceSpan {
  readonly source: string;
  readonly startLine: number;
  readonly startCol: number;
  readonly endLine: number;
  readonly endCol: number;
}

export type ResolvedSeverity = "error" | "warn";

export interface Diagnostic {
  readonly code: DiagnosticCode;
  readonly severity: ResolvedSeverity;
  readonly span: SourceSpan;
  readonly message: string;
  readonly snippet?: string;
  readonly notes?: readonly string[];
  readonly fix?: string;
  readonly repro: string;
}

export interface Verdict {
  readonly ok: boolean;
  readonly diagnostics: readonly Diagnostic[];
  readonly errorCount: number;
  readonly warnCount: number;
}

export function makeVerdict(diagnostics: readonly Diagnostic[]): Verdict {
  let errorCount = 0;
  let warnCount = 0;
  for (const d of diagnostics) {
    if (d.severity === "error") {
      errorCount++;
    } else {
      warnCount++;
    }
  }
  return {
    ok: errorCount === 0,
    diagnostics,
    errorCount,
    warnCount,
  };
}

export function formatLoc(span: SourceSpan): string {
  if (span.startLine === span.endLine) {
    return `${span.source}:${span.startLine}:${span.startCol}-${span.endCol}`;
  }
  return `${span.source}:${span.startLine}:${span.startCol}-${span.endLine}:${span.endCol}`;
}

export function sanitizeSingleLine(text: string, maxLen = 64): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x0a) {
      out += "\\n";
    } else if (code === 0x0d) {
      out += "\\r";
    } else if (code === 0x09) {
      out += "\\t";
    } else if (code >= 0x20 && code <= 0x7e) {
      out += text[i] ?? "";
    } else {
      out += `\\u${code.toString(16).padStart(4, "0")}`;
    }
    if (out.length > maxLen) {
      return `${out.slice(0, Math.max(0, maxLen - 3))}...`;
    }
  }
  return out;
}

export function formatShellRepro(cmd: string): string {
  const needsAnsiC = /[\n\r\t']/.test(cmd) || /[^\x20-\x7e]/.test(cmd);
  if (!needsAnsiC) {
    return `cm gate -- '${cmd}'`;
  }
  let body = "";
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i] ?? "";
    const code = cmd.charCodeAt(i);
    if (ch === "\\") {
      body += "\\\\";
    } else if (ch === "'") {
      body += "\\'";
    } else if (code === 0x0a) {
      body += "\\n";
    } else if (code === 0x0d) {
      body += "\\r";
    } else if (code === 0x09) {
      body += "\\t";
    } else if (code >= 0x20 && code <= 0x7e) {
      body += ch;
    } else {
      body += `\\x${code.toString(16).padStart(2, "0")}`;
    }
  }
  return `cm gate -- $'${body}'`;
}

export function formatFileRepro(filePath: string, code: DiagnosticCode): string {
  return `cm lint ${sanitizeSingleLine(filePath, 160)} --only ${code}`;
}

export function renderDiagnosticsAscii(diagnostics: readonly Diagnostic[]): string {
  const lines: string[] = [];
  for (const d of diagnostics) {
    const tag = d.severity === "error" ? "error" : "warn";
    const loc = formatLoc(d.span);
    const msg = sanitizeSingleLine(d.message, 200);
    const snippetPart =
      d.snippet !== undefined && d.snippet.length > 0
        ? ` '${sanitizeSingleLine(d.snippet, 64)}'`
        : "";
    lines.push(`${loc}: ${tag}[${d.code}]: ${msg}${snippetPart}`);
    if (d.notes !== undefined) {
      for (const note of d.notes) {
        lines.push(`  note[${d.code}]: ${sanitizeSingleLine(note, 200)}`);
      }
    }
    if (d.fix !== undefined && d.fix.length > 0) {
      lines.push(`  fix[${d.code}]: ${sanitizeSingleLine(d.fix, 200)}`);
    }
    lines.push(`  repro[${d.code}]: ${sanitizeSingleLine(d.repro, 240)}`);
  }
  return lines.join("\n");
}

export interface JsonDiagnosticEntry {
  readonly code: DiagnosticCode;
  readonly severity: ResolvedSeverity;
  readonly loc: string;
  readonly message: string;
  readonly snippet?: string;
  readonly notes?: readonly string[];
  readonly fix?: string;
  readonly repro: string;
}

export interface JsonVerdict {
  readonly ok: boolean;
  readonly error_count: number;
  readonly warn_count: number;
  readonly diagnostics: readonly JsonDiagnosticEntry[];
}

export function renderVerdictJson(verdict: Verdict): string {
  const diagnostics: JsonDiagnosticEntry[] = verdict.diagnostics.map((d) => {
    const base: JsonDiagnosticEntry = {
      code: d.code,
      severity: d.severity,
      loc: formatLoc(d.span),
      message: sanitizeSingleLine(d.message, 200),
      repro: sanitizeSingleLine(d.repro, 240),
    };
    return {
      ...base,
      ...(d.snippet !== undefined ? { snippet: sanitizeSingleLine(d.snippet, 64) } : {}),
      ...(d.notes !== undefined && d.notes.length > 0
        ? { notes: d.notes.map((n) => sanitizeSingleLine(n, 200)) }
        : {}),
      ...(d.fix !== undefined ? { fix: sanitizeSingleLine(d.fix, 200) } : {}),
    };
  });
  const payload: JsonVerdict = {
    ok: verdict.ok,
    error_count: verdict.errorCount,
    warn_count: verdict.warnCount,
    diagnostics,
  };
  return JSON.stringify(payload, null, 2);
}
