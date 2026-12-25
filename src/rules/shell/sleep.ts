import type { Word } from "../../frontends/shell/ast.ts";
import type { InlineScript, InspectedCommand } from "../../frontends/shell/unwrap.ts";

const UNIT_SEC: Readonly<Record<string, number>> = {
  "": 1,
  s: 1,
  m: 60,
  h: 3600,
  d: 86400,
};

const SHELL_SOCKET_CONTEXT_RE =
  /(?:\/dev\/(?:tcp|udp)\/|\b(?:ss|netstat|lsof|nc|ncat|netcat|socat|curl|wget|xh|telnet|nmap|http\.server|TCPServer|HTTPServer|uvicorn|gunicorn|flask|fastapi|socket|pwn|remote|sendall|sendline|recv)\b|\b(?:127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\]):?\d*|\b(?:https?|wss?):\/\/|--(?:listen|bind|port)\b)/i;

const PYTHON_SOCKET_CONTEXT_RE =
  /\b(?:socket|pwn|remote|process|sendall|sendline|send|recv|open_connection|StreamReader|StreamWriter|urllib|requests|httpx|aiohttp|websockets|http\.client|HTTPServer|TCPServer)\b|127\.0\.0\.1|localhost/;

export function parseShellSleepSeconds(args: readonly Word[]): number | null {
  let total = 0;
  let count = 0;
  let afterDash = false;
  for (const w of args) {
    if (w.dynamic) return null;
    const val = w.value;
    if (!afterDash && val === "--") {
      afterDash = true;
      continue;
    }
    const m = /^(\d+(?:\.\d+)?|\.\d+)([smhd]?)$/.exec(val);
    if (m === null) return null;
    const num = Number(m[1]);
    const mult = UNIT_SEC[m[2] ?? ""] ?? 0;
    if (!Number.isFinite(num) || mult <= 0) return null;
    total += num * mult;
    count++;
  }
  return count > 0 ? total : null;
}

export function collectShellSocketCorpus(
  commands: readonly InspectedCommand[],
  inlineScripts: readonly InlineScript[],
): string {
  const parts: string[] = [];
  for (const c of commands) {
    if (c.commandName.length > 0) parts.push(c.commandName);
    for (const w of c.allWords) parts.push(w.value);
    for (const r of c.redirects) {
      parts.push(r.target.value);
      if (r.heredocBody !== undefined) parts.push(r.heredocBody);
    }
  }
  for (const s of inlineScripts) {
    parts.push(s.code);
  }
  return parts.join(" ");
}

export function hasShellSocketPacingContext(corpus: string): boolean {
  return SHELL_SOCKET_CONTEXT_RE.test(corpus);
}

export function isAllowedShellSleep(cmd: InspectedCommand, socketCorpus: string): boolean {
  if (cmd.inLoop === true) return false;
  const secs = parseShellSleepSeconds(cmd.args);
  if (secs === null || secs < 0 || secs > 0.5) return false;
  if (secs === 0) return true;
  return hasShellSocketPacingContext(socketCorpus);
}

function isInsidePythonLoop(
  lines: readonly string[],
  lineIdx: number,
  activeLine: string,
): boolean {
  if (/\b(?:while|for)\b/.test(activeLine)) return true;
  const currentIndent = (lines[lineIdx] ?? "").search(/\S|$/);
  let minIndent = currentIndent;
  for (let i = lineIdx - 1; i >= 0; i--) {
    const raw = lines[i] ?? "";
    const trimmed = raw.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    const indent = raw.search(/\S|$/);
    if (indent < minIndent) {
      minIndent = indent;
      if (/^(?:async\s+)?(?:while|for)\b/.test(trimmed)) {
        return true;
      }
      if (minIndent === 0) break;
    }
  }
  return false;
}

export function isAllowedPythonSleep(
  lines: readonly string[],
  lineIdx: number,
  fullCode: string,
  activeLine: string,
  outerInLoop: boolean,
): boolean {
  if (outerInLoop) return false;
  const sleepMatch = /\b(?:time|asyncio)\.sleep\s*\(\s*([0-9]*\.?[0-9]+)\s*\)/.exec(activeLine);
  if (sleepMatch === null) return false;
  const val = Number(sleepMatch[1]);
  if (!Number.isFinite(val) || val < 0 || val > 0.5) return false;
  if (isInsidePythonLoop(lines, lineIdx, activeLine)) return false;
  if (val === 0) return true;
  return PYTHON_SOCKET_CONTEXT_RE.test(fullCode);
}
