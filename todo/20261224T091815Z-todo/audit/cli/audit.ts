import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { validateCommitChain } from "../core/chain-validator.ts";
import { verifyTopologyDrift } from "../core/drift.ts";
import { runFvSuite } from "../core/fv-runner.ts";
import { runProposalAudit } from "../core/proposal-audit.ts";

const AUDIT_ROOT = path.resolve(import.meta.dir, "../..");
const ARTIFACTS_DIR = path.join(AUDIT_ROOT, "artifacts");

export type AuditSubcmd =
  "fv-stats" | "fv-ops" | "fv-chain" | "proposal-stats" | "proposal-code" | "chain-and-drift";

/** Parse CLI subcommand strictly. */
export function parseAuditSubcmd(argv: readonly string[]): AuditSubcmd {
  const cmd = argv[0];
  if (
    cmd === "fv-stats" ||
    cmd === "fv-ops" ||
    cmd === "fv-chain" ||
    cmd === "proposal-stats" ||
    cmd === "proposal-code" ||
    cmd === "chain-and-drift"
  ) {
    return cmd;
  }
  throw new Error(
    "Usage: bun audit/cli/audit.ts <fv-stats|fv-ops|fv-chain|proposal-stats|proposal-code|chain-and-drift>",
  );
}

/** Execute subcommand and persist deterministic JSON artifact under artifacts/. */
export function dispatchAudit(subcmd: AuditSubcmd): unknown {
  mkdirSync(ARTIFACTS_DIR, { recursive: true });
  let payload: unknown;
  if (subcmd === "fv-stats" || subcmd === "fv-ops" || subcmd === "fv-chain") {
    payload = runFvSuite(subcmd);
  } else if (subcmd === "proposal-stats" || subcmd === "proposal-code") {
    payload = runProposalAudit(subcmd);
  } else {
    const chain = validateCommitChain();
    const drift = verifyTopologyDrift();
    if (!drift.ok) {
      throw new Error(`Topology drift check failed: ${JSON.stringify(drift)}`);
    }
    payload = { ok: chain.ok && drift.ok, chain, drift };
  }
  const outPath = path.join(ARTIFACTS_DIR, `${subcmd}.json`);
  writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`);
  return { subcmd, artifact: `artifacts/${subcmd}.json`, payload };
}

/** CLI main entrypoint. */
export function mainAudit(): number {
  const subcmd = parseAuditSubcmd(process.argv.slice(2));
  const res = dispatchAudit(subcmd);
  process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
  return 0;
}

if (import.meta.main) {
  process.exit(mainAudit());
}
