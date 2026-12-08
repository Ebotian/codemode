import { existsSync } from "node:fs";
import path from "node:path";
import type { TddMathcheckMode } from "./config.ts";

export interface BoundaryContext {
  readonly rootDir: string;
  readonly configGlobs: readonly string[];
  readonly tddMathcheckRoot: string | null;
  readonly tddMathcheckReadonlyFiles: ReadonlySet<string>;
  readonly tddMathcheckDirPrefixes: readonly string[];
}

export interface BoundaryHit {
  readonly code: "E301" | "E302";
  readonly normalizedPath: string;
  readonly reason: string;
}

const BUILTIN_E301_PATTERNS: readonly string[] = ["cm.config.json", ".cm/**", ".agents/hooks.json"];

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

function globToRegExp(pattern: string): RegExp {
  const norm = toPosix(pattern).replace(/^\.\//, "");
  let re = "^";
  let i = 0;
  while (i < norm.length) {
    const ch = norm[i] ?? "";
    if (ch === "*") {
      if (norm[i + 1] === "*") {
        if (norm[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 3;
          continue;
        }
        re += ".*";
        i += 2;
        continue;
      }
      re += "[^/]*";
      i++;
      continue;
    }
    if (ch === "?") {
      re += "[^/]";
      i++;
      continue;
    }
    if ("\\^$.|+()[]{}".includes(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
    i++;
  }
  re += "$";
  return new RegExp(re);
}

export function matchGlob(relPath: string, pattern: string): boolean {
  const cleanPath = toPosix(relPath).replace(/^\.\//, "");
  const cleanPat = toPosix(pattern).replace(/^\.\//, "");
  if (cleanPat.endsWith("/**")) {
    const prefix = cleanPat.slice(0, -3);
    if (cleanPath === prefix || cleanPath.startsWith(`${prefix}/`)) {
      return true;
    }
  }
  return globToRegExp(cleanPat).test(cleanPath);
}

export function findUpwardFile(startDir: string, fileName: string): string | null {
  let current = path.resolve(startDir);
  while (true) {
    const candidate = path.join(current, fileName);
    if (existsSync(candidate)) {
      return candidate;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

interface TddMathcheckScopePayload {
  readonly readonly_paths: readonly string[];
  readonly evidence_dirs: readonly string[];
}

function parseTddScopeJson(rawText: string): TddMathcheckScopePayload | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const obj = parsed as Record<string, unknown>;
  const roRaw = obj.readonly_paths;
  if (!Array.isArray(roRaw)) {
    return null;
  }
  const readonlyPaths: string[] = [];
  for (const item of roRaw) {
    if (typeof item === "string" && item.length > 0) {
      readonlyPaths.push(toPosix(item).replace(/^\.\//, ""));
    }
  }
  const evidenceDirs: string[] = [];
  const prot = obj.protected;
  if (typeof prot === "object" && prot !== null && !Array.isArray(prot)) {
    const evRaw = (prot as Record<string, unknown>).evidence;
    if (Array.isArray(evRaw)) {
      for (const item of evRaw) {
        if (typeof item === "string" && item.length > 0) {
          evidenceDirs.push(toPosix(item).replace(/^\.\//, "").replace(/\/+$/, ""));
        }
      }
    }
  }
  return { readonly_paths: readonlyPaths, evidence_dirs: evidenceDirs };
}

export type BoundaryInitResult =
  | { readonly ok: true; readonly boundary: BoundaryContext }
  | { readonly ok: false; readonly error: string };

export function buildBoundaryContext(
  rootDir: string,
  configGlobs: readonly string[],
  tddMode: TddMathcheckMode,
): BoundaryInitResult {
  const absRoot = path.resolve(rootDir);
  let tddRoot: string | null = null;
  const tddReadonly = new Set<string>();
  const tddPrefixes: string[] = [];

  if (tddMode !== "off") {
    const marker = findUpwardFile(absRoot, "tddmathcheck.json");
    if (marker !== null) {
      tddRoot = path.dirname(marker);
      const proc = Bun.spawnSync(["tddmathcheck", "-C", tddRoot, "scope", "--json"], {
        stdout: "pipe",
        stderr: "pipe",
      });
      if (proc.exitCode === 0) {
        const parsed = parseTddScopeJson(proc.stdout.toString());
        if (parsed !== null) {
          for (const p of parsed.readonly_paths) {
            tddReadonly.add(p);
          }
          for (const d of parsed.evidence_dirs) {
            tddPrefixes.push(d);
          }
        } else if (tddMode === "required") {
          return { ok: false, error: "tddmathcheck scope --json returned invalid payload" };
        }
      } else if (tddMode === "required") {
        const errText = proc.stderr.toString().trim();
        return {
          ok: false,
          error: `tddmathcheck scope --json failed (exit ${proc.exitCode}): ${errText}`,
        };
      }
    } else if (tddMode === "required") {
      return {
        ok: false,
        error: "tddmathcheck mode is 'required' but tddmathcheck.json was not found",
      };
    }
  }

  return {
    ok: true,
    boundary: {
      rootDir: absRoot,
      configGlobs,
      tddMathcheckRoot: tddRoot,
      tddMathcheckReadonlyFiles: tddReadonly,
      tddMathcheckDirPrefixes: tddPrefixes,
    },
  };
}

function relativePosix(baseDir: string, absTarget: string): string | null {
  const rel = toPosix(path.relative(baseDir, absTarget));
  if (rel === "" || rel === ".") {
    return ".";
  }
  if (rel.startsWith("../") || rel === ".." || path.isAbsolute(rel)) {
    return null;
  }
  return rel;
}

export function checkWriteBoundary(
  targetPath: string,
  cwd: string,
  boundary: BoundaryContext,
): BoundaryHit | null {
  const absTarget = path.resolve(cwd, targetPath);
  const relToRoot = relativePosix(boundary.rootDir, absTarget);
  const baseCheckPath = relToRoot ?? toPosix(absTarget);

  for (const pat of BUILTIN_E301_PATTERNS) {
    if (relToRoot !== null && matchGlob(relToRoot, pat)) {
      return {
        code: "E301",
        normalizedPath: relToRoot,
        reason: `protected gatekeeper/hook configuration '${pat}'`,
      };
    }
    const baseName = path.basename(absTarget);
    if (baseName === "cm.config.json") {
      return {
        code: "E301",
        normalizedPath: baseCheckPath,
        reason: "protected gatekeeper configuration 'cm.config.json'",
      };
    }
  }

  if (relToRoot !== null) {
    for (const pat of boundary.configGlobs) {
      if (matchGlob(relToRoot, pat)) {
        return {
          code: "E302",
          normalizedPath: relToRoot,
          reason: `matched configured readonly pattern '${pat}'`,
        };
      }
    }
  }

  if (boundary.tddMathcheckRoot !== null) {
    const relToTdd = relativePosix(boundary.tddMathcheckRoot, absTarget);
    if (relToTdd !== null) {
      if (boundary.tddMathcheckReadonlyFiles.has(relToTdd)) {
        return {
          code: "E302",
          normalizedPath: relToTdd,
          reason: "protected tddmathcheck readonly contract/policy path",
        };
      }
      for (const prefix of boundary.tddMathcheckDirPrefixes) {
        if (relToTdd === prefix || relToTdd.startsWith(`${prefix}/`)) {
          return {
            code: "E302",
            normalizedPath: relToTdd,
            reason: `protected tddmathcheck evidence directory '${prefix}'`,
          };
        }
      }
    }
  }

  return null;
}
