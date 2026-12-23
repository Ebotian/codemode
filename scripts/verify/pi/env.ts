import { existsSync, mkdirSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export function resolveTmpBase(): string {
  const cand = process.env.TMPDIR?.trim();
  const base = cand !== undefined && cand.length > 0 ? cand : os.tmpdir();
  if (!existsSync(base)) {
    mkdirSync(base, { recursive: true });
  }
  return base;
}

export interface QuickJsResolution {
  readonly dir: string;
  readonly entry: string;
  readonly wasm: string;
  readonly version: string;
}

export function resolveQuickJsPaths(): QuickJsResolution {
  const candidates: string[] = [];
  const envDir = process.env.CM_QUICKJS_WASI_DIR?.trim();
  if (envDir !== undefined && envDir.length > 0) {
    candidates.push(envDir);
  }
  const repoRoot = path.resolve(import.meta.dir, "../../..");
  candidates.push(path.join(repoRoot, "node_modules/quickjs-wasi"));
  const home = process.env.HOME?.trim() || os.homedir();
  if (home.length > 0) {
    candidates.push(path.join(home, ".pi/agent/npm/node_modules/quickjs-wasi"));
  }
  for (const dir of candidates) {
    const entry = path.join(dir, "dist/index.js");
    const wasm = path.join(dir, "quickjs.wasm");
    if (existsSync(entry) && existsSync(wasm)) {
      let version = "unknown";
      const pkgPath = path.join(dir, "package.json");
      if (existsSync(pkgPath)) {
        try {
          const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: unknown };
          if (typeof pkg.version === "string") version = pkg.version;
        } catch (err) {
          void err;
        }
      }
      return { dir, entry, wasm, version };
    }
  }
  throw new Error("quickjs-wasi not found; install quickjs-wasi@3.6.2 and set CM_QUICKJS_WASI_DIR");
}

export function resolveToolBinary(name: string, envVar: string, fallbackPath?: string): string {
  const fromEnv = process.env[envVar]?.trim();
  if (fromEnv !== undefined && fromEnv.length > 0) return fromEnv;
  const found = Bun.which(name);
  if (found !== null) return found;
  return fallbackPath ?? name;
}
