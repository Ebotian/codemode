# `codemode` Policy & PTY Guardrails

`cm` (`cm --prime`) and `cm-pty` (`cm-pty --prime`) are available globally and enforced via the `codemode-gate` `PreToolUse` hook on `run_command`, `write_file`, and `edit_file`:

- **On a hook denial**: blocked calls do not run; apply the reported `fix[CODE]` (or inspect `cm explain CODE`) instead of retrying unfixed or working around it.
- **No blind sleep/polling (`E101`)**: never run `sleep`, `Bun.sleep`, `time.sleep`, or shell busy-wait loops; use `schedule`, wait for reactive task completion notifications, or run explicit readiness checks.
- **Fail-loud pipelines (`E106`)**: prefix fallible producers (`bun test`, `bun build`, `cargo`, `g++`, `make`, `pytest`) piped into `head`/`tail`/`tee` with `set -o pipefail;`.
- **Tool priority & exemption (`W203`/`W204`)**: `cm` probes installed host tools (`ast-grep > rg > grep`, `jq`/`yq`/`duckdb`/`mlr`, `fd > find`, `sd > sed`) with silent fallback when absent. PreToolUse blocks calls before execution: apply `fix[...]`, use `rg -F` for literal/comment search, or self-exempt with `# cm-allow[W203,W204]: <reason>` when self-exemption is enabled.
- **Contract boundaries (`E301`/`E302`/`E303`)**: gatekeeper/sidecar ledger (`.tddmc/**`, `cm.config.json`, `tddmathcheck approve`) and shell writes to `@RO` are hard-blocked; contract edits via `write_file`/`edit_file` are audited via `cm audit` (`git diff` + `tddmathcheck` pin drift) and require human `tddmathcheck approve`.
- **Interactive CLI & 2D TUI (`cm-pty`)**: for `gdb`/`lldb`/`pdb`/REPLs or 2D TUIs (`top`, `htop`, `btop`, `glances`, `ncdu`, `tracexec`), load the `cm-pty` skill or run `cm-pty --prime` rather than hanging `run_command` or writing ad-hoc `pty` + `sleep` scripts.
