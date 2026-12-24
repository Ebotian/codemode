import type { ShellNode } from "../../../src/frontends/shell/ast.ts";
import { parseShell } from "../../../src/frontends/shell/parser.ts";

export interface ExtractedPipeline {
  readonly stageHeads: readonly string[];
  readonly stageCount: number;
}

function walkPipelines(node: ShellNode | null, out: ExtractedPipeline[]): void {
  if (node === null) return;
  switch (node.kind) {
    case "pipeline": {
      if (node.commands.length >= 2) {
        const heads = node.commands.map((c) =>
          c.kind === "simple" ? (c.words[0]?.value ?? "") : `<${c.kind}>`,
        );
        out.push({ stageHeads: heads, stageCount: node.commands.length });
      }
      for (const cmd of node.commands) walkPipelines(cmd, out);
      break;
    }
    case "list":
      for (const item of node.items) walkPipelines(item.node, out);
      break;
    case "compound":
      for (const sub of node.body) walkPipelines(sub, out);
      break;
    case "simple":
      break;
  }
}

/** Extract genuine shell AST pipeline stages, ignoring '|' inside strings or heredocs. */
export function extractAstPipelines(command: string): readonly ExtractedPipeline[] {
  const parsed = parseShell(command, "shell-ast-audit.sh");
  const out: ExtractedPipeline[] = [];
  walkPipelines(parsed.root, out);
  return out;
}

/** Verify genuine pipeline extraction vs quoted-string & heredoc pipe false positives. */
export function auditShellPipelineCorpus(): {
  readonly ok: boolean;
  readonly positiveDetected: number;
  readonly quotedHeredocFalsePositives: number;
  readonly details: readonly { readonly cmd: string; readonly count: number }[];
} {
  const positives = ["g++ a.cpp | head -5", "set -o pipefail; pytest -q | tail -n 20"];
  const negatives = [
    'echo "status: ok | grep error"',
    "cat <<'EOF'\nalpha | sort\nEOF",
    "rg 'foo|bar' src/index.ts",
  ];

  const details: { readonly cmd: string; readonly count: number }[] = [];
  let positiveDetected = 0;
  let quotedHeredocFalsePositives = 0;

  for (const cmd of positives) {
    const count = extractAstPipelines(cmd).length;
    if (count > 0) positiveDetected++;
    details.push({ cmd, count });
  }
  for (const cmd of negatives) {
    const count = extractAstPipelines(cmd).length;
    if (count > 0) quotedHeredocFalsePositives++;
    details.push({ cmd, count });
  }

  return {
    ok: positiveDetected === positives.length && quotedHeredocFalsePositives === 0,
    positiveDetected,
    quotedHeredocFalsePositives,
    details,
  };
}

if (import.meta.main) {
  const res = auditShellPipelineCorpus();
  process.stdout.write(`${JSON.stringify(res)}\n`);
  process.exit(res.ok ? 0 : 1);
}
