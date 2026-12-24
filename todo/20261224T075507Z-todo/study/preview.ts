// Compare local preview operators on fixed, harmless text. No model calls.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { createHash } from "node:crypto";
import ts from "typescript";
const home = homedir();
function checked(path: string, expected: string) {
  const contents = readFileSync(path, "utf8");
  if (createHash("sha256").update(contents).digest("hex") !== expected)
    throw Error("version drift");
  return contents;
}
const glob = new Bun.Glob(
  "*/node_modules/.pnpm/@earendil-works+pi-coding-agent@1.10.0_*/node_modules/@earendil-works/pi-coding-agent/dist/core/tools/truncate.js",
);
const lib = join(home, ".local/share/pnpm/global/v11");
const piFile = [...glob.scanSync({ cwd: lib, absolute: true })].sort()[0];
if (!piFile) throw Error("missing Pi 1.10.0");
checked(piFile, "544b9c46a87e0bc2751919ce6ef37a47038cdbee5655b3723e7c24fe7a4db5ae");
const pi = await import(piFile);
const q = checked(
  join(home, "qwen-code/packages/core/src/tools/truncation.ts"),
  "929811f19e47336339daf5fefd3dc23d4f25ebb13f8b5a9d515ab7934bf9eb4c",
);
const f = ts.createSourceFile("local.ts", q, ts.ScriptTarget.Latest, true);
const selected = f.statements.filter(
  (n) =>
    (ts.isFunctionDeclaration(n) && n.name?.text === "truncateAndSaveToFile") ||
    (ts.isVariableStatement(n) &&
      n.declarationList.declarations.some(
        (d) => d.name.getText(f) === "TOOL_OUTPUT_TRUNCATED_PREFIX",
      )),
);
if (selected.length !== 2) throw Error("AST select");
const sandbox = mkdtempSync(join(tmpdir(), "pr-"));
try {
  const file = join(sandbox, "helper.ts");
  const preamble =
    "import * as fs from 'node:fs/promises';import * as path from 'node:path';const ReadFileTool={Name:'read_file'},debugLogger={warn(){throw Error('write failed')}};";
  writeFileSync(file, preamble + selected.map((n) => n.getText(f)).join("\n"));
  const helper = await import(file);
  const cap = 1024;
  const rows = [];
  const cases = {
    ascii: "BEGIN " + "x".repeat(5000) + " END",
    cjk: "BEGIN " + "文".repeat(5000) + " END",
    utf8: "BEGIN " + "文".repeat(800) + " END",
    multi: Array.from({ length: 350 }, (_, i) =>
      i === 0 ? "BEGIN" : i === 349 ? "END" : "record " + i + " test value text",
    ).join("\n"),
    escaped: "BEGIN " + String.fromCharCode(92, 34).repeat(2500) + " END",
  };
  for (const [name, raw] of Object.entries(cases)) {
    const opts = { maxLines: 2000, maxBytes: cap };
    const qv = await helper.truncateAndSaveToFile(raw, name, sandbox, cap, 2000, "both", cap);
    const head = pi.truncateHead(raw, opts);
    if (name !== "multi" && !head.firstLineExceedsLimit) throw Error("missing Pi flag");
    if (Boolean(qv.outputFile) !== (name !== "utf8")) throw Error("spill drift");
    let preview = qv.content;
    if (qv.outputFile) {
      if (readFileSync(qv.outputFile, "utf8") !== raw) throw Error("spill mismatch");
      const marker = "Truncated part of the output:\n";
      if (!preview.includes(marker)) throw Error("new envelope");
      preview = preview.split(marker)[1];
    }
    for (const [method, payload, frame] of [
      ["pi_head", head.content, null],
      ["pi_tail", pi.truncateTail(raw, opts).content, null],
      ["qwen_both", preview, qv.content],
    ] as const) {
      rows.push({
        name,
        method,
        rawB: Buffer.byteLength(raw),
        previewB: Buffer.byteLength(payload),
        stringJsonB: Buffer.byteLength(JSON.stringify(payload)),
        wrapperB: frame === null ? null : Buffer.byteLength(frame),
        first: payload.includes("BEGIN"),
        last: payload.includes("END"),
      });
    }
  }
  console.log(JSON.stringify(rows, null, 2));
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}
