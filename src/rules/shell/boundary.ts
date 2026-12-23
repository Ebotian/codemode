import { type BoundaryContext, checkWriteBoundary } from "../../core/boundary.ts";
import { type Diagnostic, formatShellRepro } from "../../core/diagnostics/diagnostic.ts";
import type { Redirect } from "../../frontends/shell/ast.ts";
import type { InspectedCommand } from "../../frontends/shell/unwrap.ts";

function isOutputRedirect(r: Redirect): boolean {
  if (
    r.op === ">" ||
    r.op === ">>" ||
    r.op === ">|" ||
    r.op === "<>" ||
    r.op === "&>" ||
    r.op === "&>>"
  ) {
    return true;
  }
  if (r.op === ">&") {
    const t = r.target.value;
    if (t === "-" || /^\d+$/.test(t)) return false;
    return true;
  }
  return false;
}

function isTddMathcheckApprove(cmd: InspectedCommand): boolean {
  if (cmd.commandName !== "tddmathcheck" && cmd.commandName !== "mathcheck") {
    return false;
  }
  const args = cmd.args.map((w) => w.value);
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "-C" || a === "--directory") {
      i++;
      continue;
    }
    if (a.startsWith("-")) continue;
    return a === "approve";
  }
  return false;
}

function extractMutatedFileTargets(cmd: InspectedCommand): readonly string[] {
  const args = cmd.args.map((w) => w.value);
  const name = cmd.commandName;

  if (name === "rm" || name === "rmdir" || name === "unlink" || name === "touch") {
    return args.filter((a) => !a.startsWith("-"));
  }

  if (name === "tee") {
    return args.filter((a) => !a.startsWith("-"));
  }

  if (name === "truncate") {
    const out: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i] ?? "";
      if (a === "-s" || a === "--size" || a === "-r" || a === "--reference") {
        i++;
        continue;
      }
      if (!a.startsWith("-")) out.push(a);
    }
    return out;
  }

  if (name === "chmod" || name === "chown") {
    const pos = args.filter((a) => !a.startsWith("-"));
    // First positional is mode/owner; remaining are paths
    return pos.slice(1);
  }

  if (name === "mv") {
    const pos = args.filter((a) => !a.startsWith("-"));
    return pos;
  }

  if (name === "cp") {
    const out: string[] = [];
    const pos: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i] ?? "";
      if (a === "-t" || a === "--target-directory") {
        const dir = args[i + 1];
        if (dir !== undefined) out.push(dir);
        i++;
        continue;
      }
      if (!a.startsWith("-")) pos.push(a);
    }
    const last = pos[pos.length - 1];
    if (pos.length >= 2 && last !== undefined) {
      out.push(last);
    }
    return out;
  }

  if (name === "sed") {
    let hasInPlace = false;
    let usedExplicitExpr = false;
    let seenDoubleDash = false;
    const pos: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i] ?? "";
      if (seenDoubleDash) {
        pos.push(a);
        continue;
      }
      if (a === "--") {
        seenDoubleDash = true;
        continue;
      }
      if (a === "--help" || a === "--version") return [];
      if (a === "--expression" || a === "--file") {
        usedExplicitExpr = true;
        i++;
        continue;
      }
      if (a.startsWith("--expression=") || a.startsWith("--file=")) {
        usedExplicitExpr = true;
        continue;
      }
      if (a === "--line-length") {
        i++;
        continue;
      }
      if (a === "--in-place" || a.startsWith("--in-place=")) {
        hasInPlace = true;
        continue;
      }
      if (a.startsWith("--")) continue;
      if (a.startsWith("-") && a.length > 1) {
        for (let j = 1; j < a.length; j++) {
          const ch = a[j];
          if (ch === "i") {
            hasInPlace = true;
            break;
          }
          if (ch === "e" || ch === "f") {
            usedExplicitExpr = true;
            if (j + 1 === a.length) i++;
            break;
          }
          if (ch === "l") {
            if (j + 1 === a.length) i++;
            break;
          }
        }
        continue;
      }
      pos.push(a);
    }
    if (!hasInPlace) return [];
    // If neither -e nor -f was given, the first positional argument is the sed script.
    return usedExplicitExpr ? pos : pos.slice(1);
  }

  if (name === "sd") {
    const pos: string[] = [];
    let seenDoubleDash = false;
    let isReadOnly = false;
    for (let i = 0; i < args.length; i++) {
      const a = args[i] ?? "";
      if (seenDoubleDash) {
        pos.push(a);
        continue;
      }
      if (a === "--") {
        seenDoubleDash = true;
        continue;
      }
      if (a === "--preview" || a === "--help" || a === "--version") {
        isReadOnly = true;
        continue;
      }
      if (a === "--flags" || a === "--max-replacements") {
        i++;
        continue;
      }
      if (a.startsWith("--flags=") || a.startsWith("--max-replacements=")) {
        continue;
      }
      if (a.startsWith("--")) continue;
      if (a.startsWith("-") && a.length > 1) {
        for (let j = 1; j < a.length; j++) {
          const ch = a[j];
          if (ch === "p" || ch === "h" || ch === "V") {
            isReadOnly = true;
          } else if (ch === "f" || ch === "n") {
            if (j + 1 === a.length) i++;
            break;
          }
        }
        continue;
      }
      pos.push(a);
    }
    // First two positionals are <find> and <replace>; remaining positionals are in-place target files
    return isReadOnly || pos.length < 3 ? [] : pos.slice(2);
  }

  return [];
}

export function evaluateShellBoundary(
  commands: readonly InspectedCommand[],
  boundary: BoundaryContext,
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
    // E303: tddmathcheck / mathcheck approve
    if (isTddMathcheckApprove(cmd)) {
      diagnostics.push({
        code: "E303",
        severity: "error",
        span: cmd.span,
        message: "agent execution of contract approval is forbidden",
        snippet: `${cmd.commandName} ${cmd.args.map((w) => w.value).join(" ")}`.trim(),
        notes: ["policy pin updates require explicit human review in an interactive terminal"],
        fix: "leave contract pins untouched and request human review",
        repro: getRepro(),
      });
    }

    // E301 / E302: output redirects
    for (const redir of cmd.redirects) {
      if (!isOutputRedirect(redir)) continue;
      const target = redir.target.value;
      if (target.length === 0 || target === "/dev/null") continue;
      const hit = checkWriteBoundary(target, cmd.cwd, boundary);
      if (hit !== null) {
        diagnostics.push({
          code: hit.code,
          severity: "error",
          span: redir.span,
          message: `redirect modifies protected path '${hit.normalizedPath}'`,
          snippet: `${redir.op} ${target}`,
          notes: [hit.reason],
          fix: "write only to allowed subject or scratch paths",
          repro: getRepro(),
        });
      }
    }

    // E301 / E302: mutating file commands
    const mutated = extractMutatedFileTargets(cmd);
    for (const target of mutated) {
      if (target.length === 0 || target === "/dev/null") continue;
      const hit = checkWriteBoundary(target, cmd.cwd, boundary);
      if (hit !== null) {
        diagnostics.push({
          code: hit.code,
          severity: "error",
          span: cmd.span,
          message: `command '${cmd.commandName}' mutates protected path '${hit.normalizedPath}'`,
          snippet: `${cmd.commandName} ... ${target}`,
          notes: [hit.reason],
          fix: "modify only permitted subject paths",
          repro: getRepro(),
        });
      }
    }
  }

  return diagnostics;
}
