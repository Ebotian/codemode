import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const ROOT_DIR = path.resolve(import.meta.dir, "..");
const PKG_PATH = path.join(ROOT_DIR, "package.json");
const REPO_URL = "https://github.com/Ebotian/codemode";
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/;

interface ParsedReleaseArgs {
  readonly target: string;
  readonly dryRun: boolean;
  readonly noGit: boolean;
  readonly noPush: boolean;
  readonly allowDirty: boolean;
  readonly allowBranch: boolean;
  readonly skipCheck: boolean;
  readonly help: boolean;
}

function printHelp(): void {
  process.stdout.write(
    [
      "Usage: bun run release <patch|minor|major|X.Y.Z> [options]",
      "",
      "Options:",
      "  --dry-run        Verify checks and print planned changes without modifying files",
      "  --no-git         Bump package.json and re-verify without commit, tag, or push",
      "  --no-push        Commit and tag locally without pushing to origin",
      "  --allow-dirty    Allow uncommitted working tree changes before release",
      "  --allow-branch   Allow releasing from a branch other than main",
      "  --skip-check     Skip the pre-bump bun run check gate",
      "  -h, --help       Show this help text",
      "",
    ].join("\n"),
  );
}

function parseReleaseArgs(argv: readonly string[]): ParsedReleaseArgs {
  let target = "";
  let dryRun = false;
  let noGit = false;
  let noPush = false;
  let allowDirty = false;
  let allowBranch = false;
  let skipCheck = false;
  let help = false;

  for (const arg of argv) {
    if (arg === "-h" || arg === "--help") {
      help = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--no-git") {
      noGit = true;
    } else if (arg === "--no-push") {
      noPush = true;
    } else if (arg === "--allow-dirty") {
      allowDirty = true;
    } else if (arg === "--allow-branch") {
      allowBranch = true;
    } else if (arg === "--skip-check") {
      skipCheck = true;
    } else if (arg.startsWith("-")) {
      throw new Error(`unknown option: ${arg}`);
    } else if (target.length === 0) {
      target = arg;
    } else {
      throw new Error(`unexpected extra argument: ${arg}`);
    }
  }

  return { target, dryRun, noGit, noPush, allowDirty, allowBranch, skipCheck, help };
}

function computeNextVersion(current: string, target: string): string {
  const m = SEMVER_RE.exec(current);
  if (m === null) {
    throw new Error(`current package.json version is not valid SemVer: ${current}`);
  }
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3]);

  if (target === "patch") return `${major}.${minor}.${patch + 1}`;
  if (target === "minor") return `${major}.${minor + 1}.0`;
  if (target === "major") return `${major + 1}.0.0`;
  if (!SEMVER_RE.test(target)) {
    throw new Error(`invalid target version '${target}' (use patch, minor, major, or X.Y.Z)`);
  }
  return target;
}

function runInherit(label: string, argv: readonly string[]): void {
  process.stdout.write(`[release] ${label}\n`);
  const res = Bun.spawnSync([...argv], {
    cwd: ROOT_DIR,
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
  });
  if (res.exitCode !== 0) {
    throw new Error(`${label} failed with exit code ${res.exitCode}`);
  }
}

function runCapture(argv: readonly string[]): {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
} {
  const res = Bun.spawnSync([...argv], {
    cwd: ROOT_DIR,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    status: res.exitCode,
    stdout: res.stdout.toString().trim(),
    stderr: res.stderr.toString().trim(),
  };
}

function checkGitPreconditions(nextVersion: string, opts: ParsedReleaseArgs): void {
  const branch = runCapture(["git", "rev-parse", "--abbrev-ref", "HEAD"]);
  if (branch.status !== 0) {
    throw new Error(`unable to inspect git branch: ${branch.stderr}`);
  }
  if (!opts.allowBranch && branch.stdout !== "main") {
    throw new Error(
      `must release from 'main' branch (current: ${branch.stdout}); use --allow-branch to override`,
    );
  }

  if (!opts.allowDirty && !opts.dryRun) {
    const dirty = runCapture(["git", "status", "--porcelain"]);
    if (dirty.status !== 0) {
      throw new Error(`unable to check git status: ${dirty.stderr}`);
    }
    if (dirty.stdout.length > 0) {
      throw new Error("working tree is not clean; commit/stash changes or pass --allow-dirty");
    }
  }

  const tagCheck = runCapture(["git", "rev-parse", "-q", "--verify", `refs/tags/v${nextVersion}`]);
  if (tagCheck.status === 0) {
    throw new Error(`tag v${nextVersion} already exists`);
  }
}

function main(): number {
  const opts = parseReleaseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return 0;
  }
  if (opts.target.length === 0) {
    printHelp();
    throw new Error("missing version target (patch|minor|major|X.Y.Z)");
  }

  const originalPkgText = readFileSync(PKG_PATH, "utf8");
  const pkgParsed: unknown = JSON.parse(originalPkgText);
  if (typeof pkgParsed !== "object" || pkgParsed === null) {
    throw new Error("package.json must be a JSON object");
  }
  const pkgObj = pkgParsed as Record<string, unknown>;
  if (typeof pkgObj.version !== "string") {
    throw new Error("package.json missing string version");
  }

  const currentVersion = pkgObj.version;
  const nextVersion = computeNextVersion(currentVersion, opts.target);
  if (nextVersion === currentVersion) {
    throw new Error(`next version equals current version (${currentVersion})`);
  }

  if (!opts.noGit) {
    checkGitPreconditions(nextVersion, opts);
  }

  if (!opts.skipCheck) {
    runInherit("pre-bump verification", ["bun", "run", "scripts/check.ts"]);
  }

  if (opts.dryRun) {
    process.stdout.write(
      `${[
        "release: dry-run summary",
        `  version: ${currentVersion} -> ${nextVersion}`,
        `  commit:  release: v${nextVersion}`,
        `  tag:     v${nextVersion}`,
        `  push:    origin main, origin v${nextVersion}`,
      ].join("\n")}\n`,
    );
    return 0;
  }

  const updatedPkg = { ...pkgObj, version: nextVersion };
  writeFileSync(PKG_PATH, `${JSON.stringify(updatedPkg, null, 2)}\n`, "utf8");
  try {
    runInherit("post-bump verification & binary build", ["bun", "run", "scripts/check.ts"]);
  } catch (err) {
    writeFileSync(PKG_PATH, originalPkgText, "utf8");
    throw err;
  }

  if (opts.noGit) {
    process.stdout.write(
      `release: bumped to ${nextVersion} (--no-git; ready to commit and tag v${nextVersion})\n`,
    );
    return 0;
  }

  runInherit("git add package.json", ["git", "add", "package.json"]);
  if (Bun.which("gitleaks") !== null) {
    runInherit("gitleaks protect --staged --no-banner", [
      "gitleaks",
      "protect",
      "--staged",
      "--no-banner",
    ]);
  }
  runInherit(`git commit release v${nextVersion}`, [
    "git",
    "commit",
    "-m",
    `release: v${nextVersion}`,
  ]);
  runInherit(`git tag v${nextVersion}`, [
    "git",
    "tag",
    "-a",
    `v${nextVersion}`,
    "-m",
    `Release v${nextVersion}`,
  ]);

  if (!opts.noPush) {
    runInherit("git push origin main", ["git", "push", "origin", "main"]);
    runInherit(`git push origin v${nextVersion}`, ["git", "push", "origin", `v${nextVersion}`]);
    process.stdout.write(`release: tagged & pushed ${REPO_URL}/releases/tag/v${nextVersion}\n`);
  } else {
    process.stdout.write(`release: created local commit and tag v${nextVersion} (--no-push)\n`);
  }
  return 0;
}

try {
  process.exit(main());
} catch (err) {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`release: error: ${msg}\n`);
  process.exit(1);
}
