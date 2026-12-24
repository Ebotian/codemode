#import "../lib/schema.typ": cicd

= CI/CD Delivery & Release Verification Pipeline

#cicd(
  id: "CICD-001",
  goals: ("GOAL-001",),
  provider: "github-actions",
  configs: (".github/workflows/ci.yml", ".github/workflows/release.yml"),
  triggers: ("push", "pull_request", "tag"),
  ci-steps: (
    "actionlint .github/workflows/ci.yml .github/workflows/release.yml",
    "bun run typecheck && bunx biome check src test scripts tests integrations/pi/codemode",
    "bun run build && ./dist/cm --selftest && ./dist/cm-pty --selftest",
    "./dist/cm lint src test scripts tests integrations/pi/codemode --strict",
    "bun run scripts/verify/pi/fv-z3.ts scripts/verify/interaction/fv/*.smt2",
    "bun scripts/verify/interaction/oracle.ts --self-verify && bun scripts/verify/interaction/drift-check.ts",
    "bun test && bun run scripts/verify/declarations/run.ts",
    "gitleaks protect --staged --no-banner && tddmathcheck check --strict && tddmathcheck verify local",
  ),
  cd-mode: "release",
  cd-steps: (
    "bun run release <version> (multi-platform binary matrix via .github/workflows/release.yml)",
    "typst eval --in main.typ --input phase=post --input strict=true && typst compile main.typ --input phase=post --input strict=true report-post.pdf",
    "verify signed ActivationCertificate + instant 0 B canary bypass fallback",
  ),
  rollback: "Revoke ActivationCertificate immediately to force L3 0 B byte-identical bypass and revert release commit via git revert.",
  probe: "actionlint .github/workflows/ci.yml .github/workflows/release.yml && bun run scripts/check.ts --staged && tddmathcheck check --strict && tddmathcheck verify local",
  probe-rev: 1,
)
