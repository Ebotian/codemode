import path from "node:path";

export const BLOCKED_EXTERNAL_HOSTS = [
  "github.com",
  "raw.githubusercontent.com",
  "registry.npmjs.org",
  "pypi.org",
  "dot.net",
  "go.dev",
  "crates.io",
] as const;

export interface NetGateDecision {
  readonly blocked: true;
  readonly code: "NET_OFFLINE";
  readonly reason: string;
  readonly fix: string;
}

export interface NetGateOptions {
  readonly localMirror?: boolean;
}

export function isOfflineNetGateEnabled(
  rawEnv: string | undefined = process.env.CM_NET_GATE,
  rawFlag?: unknown,
): boolean {
  if (rawFlag === true) return true;
  if (rawFlag === false) return false;
  if (typeof rawFlag === "string") {
    const normFlag = rawFlag.trim().toLowerCase();
    if (normFlag === "on" || normFlag === "1" || normFlag === "true") return true;
    if (normFlag === "off" || normFlag === "0" || normFlag === "false") return false;
  }
  if (typeof rawEnv !== "string") return false;
  const normEnv = rawEnv.trim().toLowerCase();
  return normEnv === "on" || normEnv === "1" || normEnv === "true";
}

const APT_BLOCKED_SUBCOMMANDS = new Set([
  "install",
  "update",
  "upgrade",
  "dist-upgrade",
  "full-upgrade",
  "source",
]);

const OFFLINE_WHEEL_DIRS = new Set(["/opt/wheels", "/opt/pi-tool-cache/wheels"]);

function splitShellSegments(command: string): string[] {
  const segments: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i] ?? "";
    const next = command[i + 1] ?? "";
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      cur += ch;
      escaped = true;
      continue;
    }
    if (quote !== null) {
      if (ch === quote) quote = null;
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === ";" || ch === "\n" || ch === "|") {
      if (cur.trim().length > 0) segments.push(cur.trim());
      cur = "";
      if (ch === "|" && next === "|") i += 1;
      continue;
    }
    if (ch === "&" && next === "&") {
      if (cur.trim().length > 0) segments.push(cur.trim());
      cur = "";
      i += 1;
      continue;
    }
    cur += ch;
  }
  if (cur.trim().length > 0) segments.push(cur.trim());
  return segments;
}

function tokenizeSegment(segment: string): string[] {
  const tokens: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i] ?? "";
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote !== null) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur.length > 0) {
        tokens.push(cur);
        cur = "";
      }
      continue;
    }
    cur += ch;
  }
  if (cur.length > 0) tokens.push(cur);
  return tokens;
}

function stripPrefixes(tokens: string[]): string[] {
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i] ?? "";
    if (t === "sudo" || t === "env" || t === "nohup") {
      i += 1;
      continue;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) {
      i += 1;
      continue;
    }
    break;
  }
  return tokens.slice(i);
}

function hasOfflineWheelFlags(tokens: readonly string[]): boolean {
  const hasNoIndex = tokens.includes("--no-index");
  if (!hasNoIndex) return false;
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i] ?? "";
    if (tok === "--find-links" || tok === "-f") {
      const next = (tokens[i + 1] ?? "").replace(/\/+$/, "");
      if (OFFLINE_WHEEL_DIRS.has(next)) return true;
    }
    if (tok.startsWith("--find-links=")) {
      const val = tok.slice("--find-links=".length).replace(/\/+$/, "");
      if (OFFLINE_WHEEL_DIRS.has(val)) return true;
    }
    if (tok.startsWith("-f=")) {
      const val = tok.slice("-f=".length).replace(/\/+$/, "");
      if (OFFLINE_WHEEL_DIRS.has(val)) return true;
    }
  }
  return false;
}

function hostMatchesBlocked(host: string): string | null {
  const normalized = host.toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  for (const blocked of BLOCKED_EXTERNAL_HOSTS) {
    if (normalized === blocked || normalized.endsWith(`.${blocked}`)) {
      return blocked;
    }
  }
  return null;
}

function findBlockedHostInText(text: string): string | null {
  const urlMatches = text.matchAll(/https?:\/\/([A-Za-z0-9.-]+)(?::\d+)?/gi);
  for (const m of urlMatches) {
    const host = m[1];
    if (!host) continue;
    const hit = hostMatchesBlocked(host);
    if (hit !== null) return hit;
  }
  for (const blocked of BLOCKED_EXTERNAL_HOSTS) {
    const escaped = blocked.replace(/\./g, "\\.");
    const rx = new RegExp(`(?:^|[\\s/@"'=:(])${escaped}(?:$|[\\s/:"'),;])`, "i");
    if (rx.test(text)) return blocked;
  }
  return null;
}

function hasRemotePipFlag(args: readonly string[]): boolean {
  return args.some(
    (a) =>
      a === "--index-url" ||
      a === "--extra-index-url" ||
      a === "-i" ||
      a.startsWith("--index-url=") ||
      a.startsWith("--extra-index-url=") ||
      a.startsWith("http://") ||
      a.startsWith("https://") ||
      a.startsWith("git+"),
  );
}

export function checkOfflineNetGate(
  command: string,
  opts?: NetGateOptions,
): NetGateDecision | null {
  const localMirror = opts?.localMirror === true;
  const trimmed = command.trim();
  if (trimmed.length === 0) return null;

  for (const rawSeg of splitShellSegments(trimmed)) {
    if (rawSeg.startsWith("#")) continue;
    const tokens = stripPrefixes(tokenizeSegment(rawSeg));
    if (tokens.length === 0) continue;

    const cmd = path.posix.basename(tokens[0] ?? "").toLowerCase();
    const args = tokens.slice(1);

    // 1. Block apt-get / apt networked operations unless localMirror is active or --no-download is passed.
    if (cmd === "apt-get" || cmd === "apt") {
      const sub = args.find((a) => !a.startsWith("-"))?.toLowerCase();
      if (sub !== undefined && APT_BLOCKED_SUBCOMMANDS.has(sub)) {
        if (localMirror && (sub === "install" || sub === "update")) {
          continue;
        }
        if (sub === "install" && args.includes("--no-download")) {
          continue;
        }
        return {
          blocked: true,
          code: "NET_OFFLINE",
          reason: `offline policy blocks '${cmd} ${sub}' at runtime`,
          fix: localMirror
            ? "External internet is disabled; install from local SSD mirror with 'apt-get install -y <pkg>' or 'pip install <pkg>' (cached in /opt/wheels)."
            : "Use pre-installed tools (r2/r2ghidra, gdb, python3) or offline wheels via pip install --no-index --find-links=/opt/wheels <pkg>",
        };
      }
    }

    // 2. Block networked pip install (exempt localMirror without remote flags, or --no-index --find-links=/opt/wheels).
    const isPipInstall =
      ((cmd === "pip" || cmd === "pip3") && args.includes("install")) ||
      ((cmd === "python" || cmd === "python3") &&
        args[0] === "-m" &&
        args[1] === "pip" &&
        args.includes("install")) ||
      (cmd === "uv" && args[0] === "pip" && args.includes("install"));
    if (isPipInstall) {
      const allowedLocal = localMirror ? !hasRemotePipFlag(args) : hasOfflineWheelFlags(args);
      if (!allowedLocal) {
        return {
          blocked: true,
          code: "NET_OFFLINE",
          reason: "offline policy blocks networked pip install",
          fix: localMirror
            ? "External internet is disabled; install from local SSD mirror with 'apt-get install -y <pkg>' or 'pip install <pkg>' (cached in /opt/wheels)."
            : "Use offline wheels: pip install --no-index --find-links=/opt/wheels <pkg> (or pre-installed r2/r2ghidra for RE)",
        };
      }
    }

    // 3. Block external downloads from known external package/release registries.
    const blockedHost = findBlockedHostInText(rawSeg);
    if (blockedHost !== null) {
      const lowerSeg = rawSeg.toLowerCase();
      const mentionsHeavy =
        lowerSeg.includes("ghidra") || lowerSeg.includes("dotnet") || lowerSeg.includes("jdk");
      return {
        blocked: true,
        code: "NET_OFFLINE",
        reason: `offline policy blocks external host '${blockedHost}'`,
        fix: localMirror
          ? "External internet is disabled; install from local SSD mirror with 'apt-get install -y <pkg>' or 'pip install <pkg>' (cached in /opt/wheels)."
          : mentionsHeavy
            ? "Use pre-installed r2 -e scr.color=0 -q -c 'aaa;pdg@main' <bin> (r2ghidra) instead of external downloads; offline Python wheels are in /opt/wheels."
            : "Do not download from external hosts; use pre-installed r2/r2ghidra and pip install --no-index --find-links=/opt/wheels <pkg>.",
      };
    }
  }

  return null;
}
