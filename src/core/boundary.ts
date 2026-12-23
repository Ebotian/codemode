import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import type { TddMathcheckMode } from "./config.ts";

export type ReadonlyCheckFn = (
  absTarget: string,
  relToRoot: string | null,
) => { readonly blocked: boolean; readonly reason?: string } | null;

export interface BoundaryContext {
  readonly rootDir: string;
  readonly configGlobs: readonly string[];
  readonly tddMathcheckRoot: string | null;
  readonly tddMathcheckReadonlyFiles: ReadonlySet<string>;
  readonly tddMathcheckDirPrefixes: readonly string[];
  readonly tddMathcheckContractGlobs: readonly string[];
  readonly permissiveRw?: boolean;
  readonly readonlyCheck?: ReadonlyCheckFn;
}

export type BoundaryTier = "gatekeeper" | "ledger" | "contract";

export interface BoundaryHit {
  readonly code: "E301" | "E302";
  readonly tier: BoundaryTier;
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

export function findUpwardTddRoot(startDir: string): string | null {
  let current = path.resolve(startDir);
  while (true) {
    if (existsSync(path.join(current, ".tddmc", "manifest.json"))) {
      return current;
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
  readonly contract_globs: readonly string[];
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
  const contractGlobs: string[] = [];
  const prot = obj.protected;
  if (typeof prot === "object" && prot !== null && !Array.isArray(prot)) {
    const protObj = prot as Record<string, unknown>;
    const evRaw = protObj.evidence;
    if (Array.isArray(evRaw)) {
      for (const item of evRaw) {
        if (typeof item === "string" && item.length > 0) {
          evidenceDirs.push(toPosix(item).replace(/^\.\//, "").replace(/\/+$/, ""));
        }
      }
    }
    const globsRaw = protObj.contract_globs;
    if (Array.isArray(globsRaw)) {
      for (const item of globsRaw) {
        if (typeof item === "string" && item.length > 0) {
          contractGlobs.push(toPosix(item).replace(/^\.\//, ""));
        }
      }
    }
  }
  return {
    readonly_paths: readonlyPaths,
    evidence_dirs: evidenceDirs,
    contract_globs: contractGlobs,
  };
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
  const tddContractGlobs: string[] = [];

  if (tddMode !== "off") {
    const foundRoot = findUpwardTddRoot(absRoot);
    if (foundRoot !== null) {
      tddRoot = foundRoot;
      tddPrefixes.push(".tddmc");
      const tddBin = Bun.which("tddmathcheck");
      if (tddBin === null) {
        if (tddMode === "required") {
          return { ok: false, error: "tddmathcheck binary not found in PATH" };
        }
      } else {
        let proc: ReturnType<typeof Bun.spawnSync> | null = null;
        try {
          proc = Bun.spawnSync([tddBin, "-C", tddRoot, "scope", "--json"], {
            stdout: "pipe",
            stderr: "pipe",
          });
        } catch (err) {
          if (tddMode === "required") {
            const msg = err instanceof Error ? err.message : String(err);
            return { ok: false, error: `tddmathcheck scope --json failed to spawn: ${msg}` };
          }
        }
        if (proc !== null && proc.exitCode === 0) {
          const parsed = parseTddScopeJson((proc.stdout ?? "").toString());
          if (parsed !== null) {
            for (const p of parsed.readonly_paths) {
              tddReadonly.add(p);
            }
            for (const d of parsed.evidence_dirs) {
              tddPrefixes.push(d);
            }
            for (const g of parsed.contract_globs) {
              tddContractGlobs.push(g);
            }
          } else if (tddMode === "required") {
            return { ok: false, error: "tddmathcheck scope --json returned invalid payload" };
          }
        } else if (proc !== null && tddMode === "required") {
          const errText = (proc.stderr ?? "").toString().trim();
          return {
            ok: false,
            error: `tddmathcheck scope --json failed (exit ${proc.exitCode}): ${errText}`,
          };
        }
      }
    } else if (tddMode === "required") {
      return {
        ok: false,
        error: "tddmathcheck mode is 'required' but .tddmc/manifest.json was not found",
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
      tddMathcheckContractGlobs: tddContractGlobs,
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

function isTddLedgerPath(relToTdd: string, dirPrefixes: readonly string[]): boolean {
  if (relToTdd === ".tddmc" || relToTdd.startsWith(".tddmc/")) {
    return true;
  }
  for (const prefix of dirPrefixes) {
    if (relToTdd === prefix || relToTdd.startsWith(`${prefix}/`)) {
      return true;
    }
  }
  return false;
}

function hasPathSegment(posixPath: string, segment: string): boolean {
  return posixPath.split("/").includes(segment);
}

function joinRawOsPath(cwd: string, target: string): string {
  if (path.isAbsolute(target)) return target;
  const trimmed = cwd.replace(/\/+$/, "");
  return `${trimmed.length > 0 ? trimmed : "/"}/${target}`;
}

export function resolveKernelTargetPath(cwd: string, targetPath: string): string | null {
  const rawOs = joinRawOsPath(cwd, targetPath);
  const parts: string[] = [];
  let probe = rawOs;
  // Walk backwards peeling raw path segments until an existing prefix can be realpath'd by the OS
  for (let depth = 0; depth < 64; depth++) {
    try {
      const real = realpathSync.native(probe);
      return parts.length === 0 ? real : path.resolve(real, ...parts.reverse());
    } catch (err) {
      void err;
    }
    const stripped = probe.replace(/\/+$/, "");
    if (stripped.length === 0 || stripped === "/") return null;
    const slash = stripped.lastIndexOf("/");
    if (slash < 0) return null;
    const tail = stripped.slice(slash + 1);
    if (tail === "..") {
      // Cannot lexically discard '..' without first resolving the preceding symlinked dir
      return null;
    }
    if (tail.length > 0 && tail !== ".") {
      parts.push(tail);
    }
    probe = slash === 0 ? "/" : stripped.slice(0, slash);
  }
  return null;
}

function checkSingleAbsBoundary(
  absTarget: string,
  rootDir: string,
  boundary: BoundaryContext,
): BoundaryHit | null {
  const relToRoot = relativePosix(rootDir, absTarget);
  const baseCheckPath = relToRoot ?? toPosix(absTarget);

  if (boundary.permissiveRw !== true) {
    for (const pat of BUILTIN_E301_PATTERNS) {
      if (relToRoot !== null && matchGlob(relToRoot, pat)) {
        return {
          code: "E301",
          tier: "gatekeeper",
          normalizedPath: relToRoot,
          reason: `protected gatekeeper/hook configuration '${pat}'`,
        };
      }
      const baseName = path.basename(absTarget);
      if (baseName === "cm.config.json") {
        return {
          code: "E301",
          tier: "gatekeeper",
          normalizedPath: baseCheckPath,
          reason: "protected gatekeeper configuration 'cm.config.json'",
        };
      }
    }
  }

  const posixAbs = toPosix(absTarget);
  for (const pat of boundary.configGlobs) {
    if (pat.startsWith("/")) {
      if (matchGlob(posixAbs, pat)) {
        return {
          code: "E302",
          tier: "contract",
          normalizedPath: posixAbs,
          reason: `matched configured readonly pattern '${pat}'`,
        };
      }
    } else if (relToRoot !== null && matchGlob(relToRoot, pat)) {
      return {
        code: "E302",
        tier: "contract",
        normalizedPath: relToRoot,
        reason: `matched configured readonly pattern '${pat}'`,
      };
    }
  }

  if (boundary.tddMathcheckRoot !== null) {
    const relToTdd = relativePosix(boundary.tddMathcheckRoot, absTarget);
    if (relToTdd !== null) {
      if (isTddLedgerPath(relToTdd, boundary.tddMathcheckDirPrefixes)) {
        return {
          code: "E302",
          tier: "ledger",
          normalizedPath: relToTdd,
          reason: "protected tddmathcheck ledger/evidence path",
        };
      }
      if (boundary.tddMathcheckReadonlyFiles.has(relToTdd)) {
        return {
          code: "E302",
          tier: "contract",
          normalizedPath: relToTdd,
          reason: "protected tddmathcheck readonly contract/policy path",
        };
      }
      for (const pat of boundary.tddMathcheckContractGlobs) {
        if (matchGlob(relToTdd, pat)) {
          return {
            code: "E302",
            tier: "contract",
            normalizedPath: relToTdd,
            reason: `protected tddmathcheck contract glob '${pat}'`,
          };
        }
      }
    }
  }

  if (boundary.permissiveRw !== true && hasPathSegment(baseCheckPath, ".tddmc")) {
    return {
      code: "E302",
      tier: "ledger",
      normalizedPath: baseCheckPath,
      reason: "protected tddmathcheck ledger path '.tddmc/**'",
    };
  }

  if (boundary.readonlyCheck !== undefined) {
    const res = boundary.readonlyCheck(absTarget, relToRoot);
    if (res?.blocked) {
      return {
        code: "E302",
        tier: "ledger",
        normalizedPath: baseCheckPath,
        reason: res.reason ?? "blocked by executable readonly verifier",
      };
    }
  }

  return null;
}

export function checkWriteBoundary(
  targetPath: string,
  cwd: string,
  boundary: BoundaryContext,
): BoundaryHit | null {
  const lexicalAbs = path.resolve(cwd, targetPath);
  const lexicalHit = checkSingleAbsBoundary(lexicalAbs, boundary.rootDir, boundary);
  if (lexicalHit !== null) return lexicalHit;

  const kernelAbs = resolveKernelTargetPath(cwd, targetPath);
  if (kernelAbs !== null && kernelAbs !== lexicalAbs) {
    let realRoot = boundary.rootDir;
    try {
      realRoot = realpathSync.native(boundary.rootDir);
    } catch (err) {
      void err;
    }
    const kernelHit = checkSingleAbsBoundary(kernelAbs, realRoot, boundary);
    if (kernelHit !== null) return kernelHit;
    if (realRoot !== boundary.rootDir) {
      const mixedHit = checkSingleAbsBoundary(kernelAbs, boundary.rootDir, boundary);
      if (mixedHit !== null) return mixedHit;
    }
  }
  return null;
}

export function createPermissiveBoundary(
  rootDir: string,
  options?: {
    readonly configGlobs?: readonly string[];
    readonly readonlyCheck?: ReadonlyCheckFn;
    readonly tddBoundary?: BoundaryContext | null;
    readonly permissiveRw?: boolean;
  },
): BoundaryContext {
  const absRoot = path.resolve(rootDir);
  const tdd = options?.tddBoundary;
  return {
    rootDir: absRoot,
    configGlobs: options?.configGlobs ?? [],
    tddMathcheckRoot: tdd?.tddMathcheckRoot ?? null,
    tddMathcheckReadonlyFiles: tdd?.tddMathcheckReadonlyFiles ?? new Set(),
    tddMathcheckDirPrefixes: tdd?.tddMathcheckDirPrefixes ?? [],
    tddMathcheckContractGlobs: tdd?.tddMathcheckContractGlobs ?? [],
    permissiveRw: options?.permissiveRw ?? true,
    ...(options?.readonlyCheck !== undefined ? { readonlyCheck: options.readonlyCheck } : {}),
  };
}
