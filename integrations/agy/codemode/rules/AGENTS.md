# `codemode` Policy & PTY Guardrails

`cm` (`cm --prime`) and `cm-pty` (`cm-pty --prime`) are available globally and enforced via the `codemode-gate` `PreToolUse` hook on `run_command`, `write_file`, and `edit_file`:

- **On a hook denial**: apply the reported `fix[CODE]` (or inspect `cm explain CODE`) instead of retrying unfixed or working around it.
- **No blind sleep/polling (`E101`)**: never run `sleep`, `Bun.sleep`, `time.sleep`, or shell busy-wait loops; use `schedule`, wait for reactive task completion notifications, or run explicit readiness checks.
- **Fail-loud pipelines (`E106`)**: prefix fallible producers (`bun test`, `bun build`, `cargo`, `g++`, `make`, `pytest`) piped into `head`/`tail`/`tee` with `set -o pipefail;`.
- **Tool priority & autonomous exemption (`W203`/`W204`)**: `cm` dynamically probes installed host tools (`ast-grep > rg > grep` for AST files, `jq`/`yq`/`duckdb`/`mlr` for structured data, `fd > find`, `sd > sed`) with silent fallback when absent. AGY `PreToolUse` soft-gates `W203`/`W204` by default: apply the reported `fix[...]`, use `rg -F` for literal/comment search, or self-exempt with reason via `# cm-allow[W203|W204]: <reason>` (unless human config sets `toolPriority.hookGate: "strict"` or `"off"`).
- **Contract boundaries (`E301`/`E302`/`E303`)**: gatekeeper/sidecar ledger (`.tddmc/**`, `cm.config.json`, `tddmathcheck approve`) and shell writes to `@RO` are hard-blocked; contract edits via `write_file`/`edit_file` are audited via `cm audit` (`git diff` + `tddmathcheck` pin drift) and require human `tddmathcheck approve`.
- **Interactive CLI & 2D TUI (`cm-pty`)**: for `gdb`/`lldb`/`pdb`/REPLs or 2D TUIs (`top`, `htop`, `btop`, `glances`, `ncdu`, `tracexec`), load the `cm-pty` skill or run `cm-pty --prime` rather than hanging `run_command` or writing ad-hoc `pty` + `sleep` scripts.
