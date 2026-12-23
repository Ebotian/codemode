import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_CONFIG } from "../../../src/core/config.ts";
import { evaluateCommand } from "../../../src/core/engine.ts";

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    throw new Error(`verify-w203: ${msg}`);
  }
}

function runShell(cmd: string, cwd: string): { readonly code: number; readonly out: string } {
  const proc = Bun.spawnSync(["bash", "-ec", cmd], {
    cwd,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: proc.exitCode,
    out: proc.stdout.toString(),
  };
}

function extractVerbatimFix(
  legacyCmd: string,
  cwd: string,
  availableTools: readonly string[],
): string {
  const verdict = evaluateCommand(
    {
      command: legacyCmd,
      cwd,
      availableTools: new Set(availableTools),
    },
    DEFAULT_CONFIG,
  );
  const prio = verdict.diagnostics.find((d) => d.code === "W203" || d.code === "W204");
  if (prio === undefined || prio.fix === undefined) {
    throw new Error(
      `Expected W203/W204 diagnostic with fix for: ${legacyCmd} (got ${JSON.stringify(verdict.diagnostics)})`,
    );
  }
  return prio.fix;
}

function createFixtureTree(baseDir: string): void {
  const srcDir = path.join(baseDir, "src");
  Bun.spawnSync(["mkdir", "-p", srcDir]);
  writeFileSync(
    path.join(srcDir, "app.ts"),
    "export function run(): number {\n  // TODO: refine\n  const val = foo(1);\n  return val;\n}\n",
    "utf8",
  );
  writeFileSync(path.join(baseDir, "notes.txt"), "alpha\nbeta\nalpha\n", "utf8");
  writeFileSync(path.join(baseDir, "app.log"), "INFO boot\nERROR crash\nINFO ready\n", "utf8");
  writeFileSync(path.join(baseDir, "bundle.zip"), "PK\x03\x04dummy", "utf8");
  writeFileSync(path.join(baseDir, "config.json"), '{"foo":"bar","port":8080}\n', "utf8");
  writeFileSync(
    path.join(baseDir, "events.jsonl"),
    '{"id":1,"ev":"login"}\n{"id":2,"ev":"logout"}\n',
    "utf8",
  );
  writeFileSync(path.join(baseDir, "app.yaml"), "server:\n  port: 8080\n", "utf8");
  writeFileSync(path.join(baseDir, "Cargo.toml"), '[package]\nname = "demo"\nversion = "0.1.0"\n');
  writeFileSync(path.join(baseDir, "feed.xml"), "<feed><item>hello</item></feed>\n", "utf8");
  writeFileSync(path.join(baseDir, "users.csv"), "name,role\nalice,admin\nbob,user\n", "utf8");

  if (Bun.which("duckdb") !== null) {
    const pqPath = path.join(baseDir, "events.parquet").replace(/'/g, "''");
    const csvPath = path.join(baseDir, "users.csv").replace(/'/g, "''");
    const res = runShell(
      `duckdb -c "COPY (SELECT * FROM read_csv_auto('${csvPath}')) TO '${pqPath}' (FORMAT PARQUET)"`,
      baseDir,
    );
    assert(res.code === 0, `Failed generating parquet fixture via duckdb: ${res.out}`);
  }
}

function normalizePathSet(raw: string): string[] {
  return raw
    .split("\n")
    .map((l) => l.trim().replace(/^\.\//, "").replace(/\/$/, ""))
    .filter((l) => l.length > 0)
    .sort();
}

export function verifyW203AndW204FixesLive(): number {
  const fullTools = [
    "ast-grep",
    "rg",
    "grep",
    "egrep",
    "fgrep",
    "fd",
    "fdfind",
    "find",
    "sd",
    "sed",
    "jq",
    "yq",
    "duckdb",
    "mlr",
    "xmllint",
    "awk",
    "cut",
  ].filter((t) => Bun.which(t) !== null);

  const tmpBase = process.env.TMPDIR ?? os.tmpdir();
  const root = mkdtempSync(path.join(tmpBase, "cm-verif-w203-"));
  let verifiedCount = 0;

  try {
    const master = path.join(root, "master");
    Bun.spawnSync(["mkdir", "-p", master]);
    createFixtureTree(master);

    const freshPair = (tag: string): { readonly dirA: string; readonly dirB: string } => {
      const dirA = path.join(root, `${tag}-legacy`);
      const dirB = path.join(root, `${tag}-modern`);
      cpSync(master, dirA, { recursive: true });
      cpSync(master, dirB, { recursive: true });
      return { dirA, dirB };
    };

    // 1. grep -F -> rg -n -F (0 character edits on fix)
    {
      const { dirA, dirB } = freshPair("grep-F");
      const legacy = "grep -n -F 'TODO' src/app.ts";
      const fix = extractVerbatimFix("grep -F 'TODO' src/app.ts", dirB, fullTools);
      const rLegacy = runShell(legacy, dirA);
      const rFix = runShell(fix, dirB);
      assert(rLegacy.code === 0 && rFix.code === 0, `grep -F / ${fix} failed`);
      assert(rLegacy.out === rFix.out, `grep -F output mismatch: ${rLegacy.out} vs ${rFix.out}`);
      verifiedCount++;
    }

    // 2. pipeline grep -v -> rg -v (0 character edits on fix; must NOT inject -n line numbers!)
    {
      const { dirA, dirB } = freshPair("grep-v");
      const fix = extractVerbatimFix("ls -A | grep -v zip", dirB, fullTools);
      const rLegacy = runShell("ls -A | grep -v zip", dirA);
      const rFix = runShell(`ls -A | ${fix}`, dirB);
      assert(rLegacy.code === 0 && rFix.code === 0, `grep -v / ${fix} failed`);
      assert(
        rLegacy.out === rFix.out,
        `grep -v pipeline semantic mismatch:\nlegacy=${JSON.stringify(rLegacy.out)}\nfix=${JSON.stringify(rFix.out)}`,
      );
      verifiedCount++;
    }

    // 3. grep -nv -> rg -n -v (0 character edits on fix)
    {
      const { dirA, dirB } = freshPair("grep-nv");
      const legacy = "grep -nv ERROR app.log";
      const fix = extractVerbatimFix(legacy, dirB, fullTools);
      const rLegacy = runShell(legacy, dirA);
      const rFix = runShell(fix, dirB);
      assert(rLegacy.code === 0 && rFix.code === 0, `grep -nv / ${fix} failed`);
      assert(rLegacy.out === rFix.out, `grep -nv mismatch: ${rLegacy.out} vs ${rFix.out}`);
      verifiedCount++;
    }

    // 3b. grep -A1 -> rg -n -A 1 (0 character edits on fix)
    {
      const { dirA, dirB } = freshPair("grep-A1");
      const legacy = "grep -n -A1 ERROR app.log";
      const fix = extractVerbatimFix("grep -A1 ERROR app.log", dirB, fullTools);
      assert(fix.includes("-A 1"), `expected -A 1 preserved in fix, got: ${fix}`);
      const rLegacy = runShell(legacy, dirA);
      const rFix = runShell(fix, dirB);
      assert(rLegacy.code === 0 && rFix.code === 0, `grep -A1 / ${fix} failed`);
      const norm = (s: string) => s.replace(/^(\d+)-/gm, "$1:");
      assert(
        norm(rLegacy.out) === norm(rFix.out),
        `grep -A1 output mismatch:\nlegacy=${JSON.stringify(rLegacy.out)}\nfix=${JSON.stringify(rFix.out)}`,
      );
      verifiedCount++;
    }

    // 4. find positive -name -> fd -g (0 character edits on fix, exact path-set parity)
    {
      const { dirA, dirB } = freshPair("find-pos");
      const legacy = "find src -name '*.ts'";
      const fix = extractVerbatimFix(legacy, dirB, fullTools);
      const rLegacy = runShell(legacy, dirA);
      const rFix = runShell(fix, dirB);
      assert(rLegacy.code === 0 && rFix.code === 0, `find -name / ${fix} failed`);
      assert(
        JSON.stringify(normalizePathSet(rLegacy.out)) ===
          JSON.stringify(normalizePathSet(rFix.out)),
        `find -name path set mismatch: ${rLegacy.out} vs ${rFix.out}`,
      );
      verifiedCount++;
    }

    // 5. find -not -name -> fd -g '*' -E ... (0 character edits on fix, exact path-set parity!)
    {
      const { dirA, dirB } = freshPair("find-not");
      const legacy = "find . -type f -not -name '*.zip'";
      const fix = extractVerbatimFix(legacy, dirB, fullTools);
      const rLegacy = runShell(legacy, dirA);
      const rFix = runShell(fix, dirB);
      assert(rLegacy.code === 0 && rFix.code === 0, `find -not / ${fix} failed`);
      assert(
        JSON.stringify(normalizePathSet(rLegacy.out)) ===
          JSON.stringify(normalizePathSet(rFix.out)),
        `find -not path set mismatch:\nlegacy=${normalizePathSet(rLegacy.out).join(",")}\nfix=${normalizePathSet(rFix.out).join(",")}`,
      );
      verifiedCount++;
    }

    // 6. find -maxdepth + ! -name -> fd -g '*' -E ... -d ... (0 character edits on fix)
    {
      const { dirA, dirB } = freshPair("find-depth");
      const legacy = "find . -maxdepth 1 -type f ! -name '*.log'";
      const fix = extractVerbatimFix(legacy, dirB, fullTools);
      const rLegacy = runShell(legacy, dirA);
      const rFix = runShell(fix, dirB);
      assert(rLegacy.code === 0 && rFix.code === 0, `find -maxdepth / ${fix} failed`);
      assert(
        JSON.stringify(normalizePathSet(rLegacy.out)) ===
          JSON.stringify(normalizePathSet(rFix.out)),
        `find -maxdepth path set mismatch: ${rLegacy.out} vs ${rFix.out}`,
      );
      verifiedCount++;
    }

    // 7. sed -i on plain text -> sd (0 character edits on fix, exact file mutation parity!)
    {
      const { dirA, dirB } = freshPair("sed-sd");
      const legacy = "sed -i 's/alpha/omega/g' notes.txt";
      const fix = extractVerbatimFix(legacy, dirB, fullTools);
      assert(runShell(legacy, dirA).code === 0, "legacy sed failed");
      assert(runShell(fix, dirB).code === 0, `sd fix failed: ${fix}`);
      assert(
        readFileSync(path.join(dirA, "notes.txt"), "utf8") ===
          readFileSync(path.join(dirB, "notes.txt"), "utf8"),
        "sed vs sd file content mismatch",
      );
      verifiedCount++;
    }

    // 8. ast-grep search & replace on AST code (0 character edits on fix!)
    if (Bun.which("ast-grep") !== null) {
      const { dirA, dirB } = freshPair("ast-grep");
      const searchFix = extractVerbatimFix("grep -rn 'foo(1)' src/app.ts", dirA, fullTools);
      const rSearch = runShell(searchFix, dirA);
      assert(
        rSearch.code === 0 && rSearch.out.includes("foo(1)"),
        `ast-grep search failed: ${searchFix}`,
      );
      verifiedCount++;

      const repLegacy = "sed -i 's/foo(1)/bar(2)/g' src/app.ts";
      const repFix = extractVerbatimFix(repLegacy, dirB, fullTools);
      assert(runShell(repLegacy, dirA).code === 0, "legacy sed on ts failed");
      assert(runShell(repFix, dirB).code === 0, `ast-grep replace failed: ${repFix}`);
      assert(
        readFileSync(path.join(dirA, "src/app.ts"), "utf8") ===
          readFileSync(path.join(dirB, "src/app.ts"), "utf8"),
        "sed vs ast-grep -U file content mismatch",
      );
      verifiedCount++;
    }

    // 9. Structured data tools: duckdb (CSV + Parquet), mlr (CSV + JSONL), jq, yq (YAML + TOML), xmllint
    const structuredCases: ReadonlyArray<{
      readonly tag: string;
      readonly tool: string;
      readonly legacy: string;
      readonly avail: readonly string[];
      readonly bindPlaceholder?: readonly [string, string];
      readonly expectSubstr: string;
    }> = [
      {
        tag: "duckdb-csv",
        tool: "duckdb",
        legacy: "cut -d, -f1 users.csv",
        avail: ["duckdb", "cut"],
        expectSubstr: "alice",
      },
      {
        tag: "duckdb-parquet",
        tool: "duckdb",
        legacy: "grep alice events.parquet",
        avail: ["duckdb", "grep"],
        expectSubstr: "alice",
      },
      {
        tag: "mlr-csv",
        tool: "mlr",
        legacy: "cut -d, -f1 users.csv",
        avail: ["mlr", "cut"],
        expectSubstr: "alice",
      },
      {
        tag: "mlr-jsonl",
        tool: "mlr",
        legacy: "grep login events.jsonl",
        avail: ["mlr", "grep"],
        expectSubstr: "login",
      },
      {
        tag: "jq-json",
        tool: "jq",
        legacy: "grep foo config.json",
        avail: ["jq", "grep"],
        bindPlaceholder: ["<query>", ".foo"],
        expectSubstr: "bar",
      },
      {
        tag: "yq-yaml",
        tool: "yq",
        legacy: "grep port app.yaml",
        avail: ["yq", "grep"],
        bindPlaceholder: ["<query>", ".server.port"],
        expectSubstr: "8080",
      },
      {
        tag: "yq-toml",
        tool: "yq",
        legacy: "awk -F= '{print $2}' Cargo.toml",
        avail: ["yq", "awk"],
        bindPlaceholder: ["<query>", ".package.name"],
        expectSubstr: "demo",
      },
      {
        tag: "xmllint-xml",
        tool: "xmllint",
        legacy: "grep item feed.xml",
        avail: ["xmllint", "grep"],
        bindPlaceholder: ["<xpath>", "//item/text()"],
        expectSubstr: "hello",
      },
    ];

    for (const sc of structuredCases) {
      if (Bun.which(sc.tool) === null) continue;
      const { dirB } = freshPair(sc.tag);
      const rawFix = extractVerbatimFix(sc.legacy, dirB, sc.avail);
      const boundFix =
        sc.bindPlaceholder !== undefined
          ? rawFix.replace(sc.bindPlaceholder[0], sc.bindPlaceholder[1])
          : rawFix;
      const res = runShell(boundFix, dirB);
      assert(
        res.code === 0 && res.out.includes(sc.expectSubstr),
        `${sc.tag} fix failed: cmd=${boundFix} code=${res.code} out=${res.out}`,
      );
      verifiedCount++;
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }

  return verifiedCount;
}
