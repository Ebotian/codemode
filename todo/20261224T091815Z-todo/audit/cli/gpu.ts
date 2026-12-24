import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runExpG3LongRollout } from "../live/exp-core.ts";
import { runExpG5CrossModel } from "../live/exp-routes.ts";

const AUDIT_ROOT = path.resolve(import.meta.dir, "../..");
const ARTIFACTS_DIR = path.join(AUDIT_ROOT, "artifacts");

export type GpuSubcmd = "g1-g2" | "g3" | "g4-g5";

/** Parse GPU CLI subcommand strictly. */
export function parseGpuSubcmd(argv: readonly string[]): GpuSubcmd {
  const cmd = argv[0];
  if (cmd === "g1-g2" || cmd === "g3" || cmd === "g4-g5") {
    return cmd;
  }
  throw new Error("Usage: bun audit/cli/gpu.ts <g1-g2|g3|g4-g5>");
}

/** Dispatch requested GPU experiment group and archive raw + summary JSON under artifacts/. */
export async function dispatchGpu(subcmd: GpuSubcmd): Promise<unknown> {
  const outDir = path.join(ARTIFACTS_DIR, `gpu-${subcmd}`);
  mkdirSync(outDir, { recursive: true });

  const payload =
    subcmd === "g1-g2"
      ? await runExpG3LongRollout("g1-g2")
      : subcmd === "g3"
        ? await runExpG3LongRollout("g3")
        : await runExpG5CrossModel(undefined, undefined, true);

  const outFile = path.join(outDir, "summary.json");
  writeFileSync(outFile, `${JSON.stringify(payload, null, 2)}\n`);
  return { subcmd, artifact: `artifacts/gpu-${subcmd}/summary.json` };
}

/** CLI main entrypoint. */
export async function mainGpu(): Promise<number> {
  const subcmd = parseGpuSubcmd(process.argv.slice(2));
  const res = await dispatchGpu(subcmd);
  process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
  return 0;
}

if (import.meta.main) {
  process.exit(await mainGpu());
}
