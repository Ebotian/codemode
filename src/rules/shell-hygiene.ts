import { type Diagnostic, formatShellRepro } from "../core/diagnostic.ts";
import type { InlineScript, InspectedCommand } from "../frontends/shell/unwrap.ts";

const FALLIBLE_PIPE_PRODUCERS = new Set([
  "g++",
  "gcc",
  "clang",
  "clang++",
  "cc",
  "c++",
  "python",
  "python3",
  "pytest",
  "bun",
  "node",
  "cargo",
  "go",
  "make",
  "cmake",
  "lake",
  "Rscript",
  "julia",
  "tsc",
  "rustc",
]);

const INFO_QUERY_FLAGS = new Set([
  "--version",
  "-V",
  "-v",
  "--help",
  "-h",
  "-dumpversion",
  "--dumpversion",
]);

const SAFE_ABSOLUTE_PRODUCERS = new Set([
  "ls",
  "cat",
  "echo",
  "printf",
  "head",
  "tail",
  "sort",
  "uniq",
  "wc",
  "cut",
  "tr",
  "rg",
  "fd",
  "grep",
  "find",
  "sed",
  "awk",
  "jq",
  "yq",
  "eza",
  "pwd",
  "env",
  "id",
  "uname",
  "date",
  "which",
  "ps",
  "strings",
  "readelf",
  "objdump",
  "nm",
  "file",
  "xxd",
  "hexdump",
  "ldd",
  "stat",
  "readlink",
  "basename",
  "dirname",
  "sha256sum",
  "md5sum",
  "true",
]);

function isFallibleProducer(cmd: InspectedCommand): boolean {
  if (cmd.args.length > 0 && cmd.args.every((w) => INFO_QUERY_FLAGS.has(w.value))) {
    return false;
  }
  if (/\.so(?:\.\d+)*$/.test(cmd.commandName)) {
    return false;
  }
  if (FALLIBLE_PIPE_PRODUCERS.has(cmd.commandName)) {
    return true;
  }
  const rawHead = cmd.allWords[0]?.value ?? "";
  return (
    (rawHead.startsWith("./") || rawHead.startsWith("/")) &&
    !SAFE_ABSOLUTE_PRODUCERS.has(cmd.commandName)
  );
}

function splitShortFlags(args: readonly string[]): Set<string> {
  const flags = new Set<string>();
  for (const a of args) {
    if (a === "--") break;
    if (a.startsWith("--")) {
      flags.add(a);
    } else if (a.startsWith("-") && a.length > 1) {
      for (let i = 1; i < a.length; i++) {
        flags.add(`-${a[i] ?? ""}`);
      }
    }
  }
  return flags;
}

function getGitSubcommand(args: readonly string[]): {
  readonly sub: string | null;
  readonly subArgs: readonly string[];
} {
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "-C" || a === "-c" || a === "--git-dir" || a === "--work-tree") {
      i++;
      continue;
    }
    if (a.startsWith("-")) continue;
    return { sub: a, subArgs: args.slice(i + 1) };
  }
  return { sub: null, subArgs: [] };
}

function isDangerousRmTarget(target: string): boolean {
  const clean = target.trim().replace(/\/+$/, "") || "/";
  return (
    clean === "/" ||
    clean === "~" ||
    clean === "." ||
    clean === ".." ||
    clean === "*" ||
    clean === "$HOME" ||
    clean === "${HOME}" ||
    target === "/*" ||
    target === "~/*"
  );
}

function isShortSocketPacingSleep(
  lines: readonly string[],
  lineIdx: number,
  fullCode: string,
  activeLine: string,
): boolean {
  const sleepMatch = /\b(?:time|asyncio)\.sleep\s*\(\s*([0-9]*\.?[0-9]+)\s*\)/.exec(activeLine);
  if (sleepMatch === null) return false;
  const val = Number(sleepMatch[1]);
  if (!Number.isFinite(val) || val <= 0 || val > 0.5) return false;
  if (!/\b(?:socket|pwn|remote|process|sendall|sendline|send|recv)\b/.test(fullCode)) {
    return false;
  }
  if (/\b(?:while|for)\b/.test(activeLine)) return false;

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
        return false;
      }
      if (minIndent === 0) break;
    }
  }
  return true;
}

export function evaluateShellHygiene(
  commands: readonly InspectedCommand[],
  inlineScripts: readonly InlineScript[],
  fullCommand: string,
): readonly Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  let cachedRepro: string | undefined;
  const getRepro = (): string => {
    if (cachedRepro === undefined) {
      cachedRepro = formatShellRepro(fullCommand);
    }
    return cachedRepro;
  };

  for (const cmd of commands) {
    const argVals = cmd.args.map((w) => w.value);
    const flags = splitShortFlags(argVals);

    // E101: sleep command
    if (cmd.commandName === "sleep") {
      diagnostics.push({
        code: "E101",
        severity: "error",
        span: cmd.span,
        message: "blind sleep command is forbidden",
        snippet: `sleep ${argVals.join(" ")}`.trim(),
        fix: "replace sleep with an event/readiness condition check",
        repro: getRepro(),
      });
    }

    // E102 & E103: git safety bypass and destructive resets
    if (cmd.commandName === "git") {
      const { sub, subArgs } = getGitSubcommand(argVals);
      const subFlags = splitShortFlags(subArgs);

      if (
        (sub === "commit" ||
          sub === "push" ||
          sub === "merge" ||
          sub === "am" ||
          sub === "cherry-pick" ||
          sub === "rebase") &&
        (subFlags.has("--no-verify") || subFlags.has("-n"))
      ) {
        diagnostics.push({
          code: "E102",
          severity: "error",
          span: cmd.span,
          message: `git ${sub} bypasses hooks with '--no-verify'`,
          snippet: `git ${sub} ${subArgs.join(" ")}`.trim(),
          fix: `remove '--no-verify' / '-n' and fix hook checks`,
          repro: getRepro(),
        });
      }

      if (
        sub === "push" &&
        (subFlags.has("--force") || subFlags.has("-f")) &&
        !subFlags.has("--force-with-lease")
      ) {
        diagnostics.push({
          code: "E102",
          severity: "error",
          span: cmd.span,
          message: "git push '--force' overwrites remote history without lease check",
          snippet: `git push ${subArgs.join(" ")}`.trim(),
          fix: "use 'git push --force-with-lease' instead of '--force'",
          repro: getRepro(),
        });
      }

      if (sub === "reset" && subFlags.has("--hard")) {
        diagnostics.push({
          code: "E103",
          severity: "error",
          span: cmd.span,
          message: "destructive 'git reset --hard' discards uncommitted work",
          snippet: `git reset ${subArgs.join(" ")}`.trim(),
          fix: "stash or inspect changes before resetting",
          repro: getRepro(),
        });
      }

      if (
        sub === "clean" &&
        (subFlags.has("-f") || subFlags.has("--force")) &&
        (subFlags.has("-d") || subFlags.has("-x"))
      ) {
        diagnostics.push({
          code: "E103",
          severity: "error",
          span: cmd.span,
          message: "destructive 'git clean' deletes untracked files permanently",
          snippet: `git clean ${subArgs.join(" ")}`.trim(),
          fix: "preview with 'git clean -n' or remove specific paths",
          repro: getRepro(),
        });
      }
    }

    // E103: rm -rf targeting /, ~, ., .., *
    if (cmd.commandName === "rm") {
      const recursive = flags.has("-r") || flags.has("-R") || flags.has("--recursive");
      const force = flags.has("-f") || flags.has("--force");
      if (recursive && force) {
        const targets = argVals.filter((a) => !a.startsWith("-"));
        for (const target of targets) {
          if (isDangerousRmTarget(target)) {
            diagnostics.push({
              code: "E103",
              severity: "error",
              span: cmd.span,
              message: `destructive recursive deletion targeting '${target}'`,
              snippet: `rm ${argVals.join(" ")}`.trim(),
              fix: "target an explicit subdirectory or disposable file path",
              repro: getRepro(),
            });
            break;
          }
        }
      }
    }

    // E106: pipefail masking on fallible producer piped into head/tail/tee
    if (cmd.inPipelineWithTrailingPager && !cmd.pipefailEnabled && isFallibleProducer(cmd)) {
      const notes = cmd.followedByAnd
        ? ["downstream '&&' will execute even if upstream fails because pipefail is off"]
        : ["pipeline exit code reflects the downstream pager, masking upstream failures"];
      diagnostics.push({
        code: "E106",
        severity: "error",
        span: cmd.span,
        message: `pipeline masks exit code of '${cmd.commandName}' without pipefail`,
        snippet: `${cmd.commandName} ... | head/tail/tee`,
        notes,
        fix: `set -o pipefail; ${fullCommand.trim()}`,
        repro: getRepro(),
      });
    }
  }

  // E101: Inline Python scripts calling time.sleep(...) or asyncio.sleep(...)
  for (const script of inlineScripts) {
    if (script.lang !== "python") continue;
    const lines = script.code.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const lineText = lines[i] ?? "";
      const commentIdx = lineText.indexOf("#");
      const active = commentIdx >= 0 ? lineText.slice(0, commentIdx) : lineText;
      const match = /\b(time|asyncio)\.sleep\s*\(/.exec(active);
      if (match !== null && !isShortSocketPacingSleep(lines, i, script.code, active)) {
        diagnostics.push({
          code: "E101",
          severity: "error",
          span: script.span,
          message: `blind sleep '${match[1]}.sleep(...)' inside inline python script`,
          snippet: active.trim(),
          fix: "wait for explicit readiness condition instead of sleeping",
          repro: getRepro(),
        });
      }
    }
  }

  return diagnostics;
}
