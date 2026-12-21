# cm (codemode)

A pure-TypeScript, zero-native-dependency deterministic policy and engineering-discipline gatekeeper for coding agents.

`cm` moves software engineering discipline out of fragile prompt reminders and into fast, deterministic compiler-style checks:
- **Pure ASCII diagnostics** (no ANSI color codes, no Markdown, no `^^^` caret alignment): every diagnostic emits exact spans, severity, a concise message, an actionable `fix`, and an exact `repro` command.
- **Prefix-free CLI grammar**: `gate` (`--path`), `lint`, `audit`, `hook`, `explain`, `prime`/`--prime`, `--selftest`, `--version` (with driver SHA-256).
- **Dual-AST recursive penetration**: parses shell commands (pipelines, lists, compounds, heredocs, process substitutions, `cd` tracking, `set -o pipefail`, nested `sh -c`/`bash -c`, inline `bun -e`/`node -e`/`python3 -c`) and TypeScript/JavaScript ASTs (`typescript` compiler API) without native bindings.
- **Clang-style severities & scoped pragmas**: `hard-error` / `error` / `warn` with group/code overrides and reason-required suppressions (`// cm-next[CODE]: <reason>`, `// cm-push` / `// cm-skip[CODE]: <reason>` / `// cm-pop`).
- **Contract boundary protection**: protects `cm.config.json` and `.agents/hooks.json` (`E301`), configured `readonly` globs (`E302`), and auto-discovers `tddmathcheck scope --json` (`.tddmc/manifest.json` sidecar with `contract_globs`) while blocking agent self-approval (`E303`).
- **`cm-pty` v1.2 (standalone stateful streaming + 2D TUI PTY driver)**: atomic, pipeable binary (`./dist/cm-pty`) backed by an on-demand shared Unix-socket daemon (`Bun.Terminal`), delivering 1D delta-only, pure-ASCII output, `@REG_DELTA`/`@STACK_DELTA`/`@BT_DELTA` debugger diffing, and a pure-TS VT100 + Online Bayesian temporal-diff engine (`key`, `screen`, `resize`) with `@SEL`/`@ALERT`/`@KEYS` extraction and `@JITTER_FOLDED` sparse amplification for `htop`/`top`/`ncdu`/`tracexec`/`gdb -tui`/`less`.

## Quick Start

### Prebuilt GitHub Release binaries

Download the archive for your platform (`linux-x64`, `linux-arm64`, `darwin-arm64`, or `darwin-x64`) and verify its checksum from the [GitHub Releases](https://github.com/Ebotian/codemode/releases) page:

```bash
sha256sum -c SHA256SUMS.txt --ignore-missing
tar -xzf codemode-vX.Y.Z-linux-x64.tar.gz -C /usr/local/bin cm cm-pty
```

### Build from source

```bash
bun install
bun run build
./dist/cm --selftest
./dist/cm-pty --selftest
```

### Interactive stateful debugging (`cm-pty`)

```bash
./dist/cm-pty --prime
SESS=$(./dist/cm-pty open --id dbg1 --profile gdb -- /usr/bin/true)
./dist/cm-pty send dbg1 "starti"
./dist/cm-pty send dbg1 "x/3i \$pc" --bare
./dist/cm-pty repro dbg1
./dist/cm-pty close dbg1
```

### Gate a shell command

```bash
./dist/cm gate -- "g++ -O3 main.cpp -o main 2>&1 | head -20 && echo BUILD_OK"
```

Example output:

```text
bash:1:1-38: error[E106]: pipeline masks exit code of 'g++' without pipefail 'g++ ... | head/tail/tee'
  note[E106]: downstream '&&' will execute even if upstream fails because pipefail is off
  fix[E106]: set -o pipefail; g++ -O3 main.cpp -o main 2>&1 | head -20 && echo BUILD_OK
  repro[E106]: cm gate -- 'g++ -O3 main.cpp -o main 2>&1 | head -20 && echo BUILD_OK'
```

### Lint TypeScript/JavaScript files

```bash
./dist/cm lint src test --strict
```

### Audit Git working-tree boundary & contract drift

```bash
./dist/cm audit
```

### Explain diagnostic codes

```bash
./dist/cm explain
./dist/cm explain E106
```

## Diagnostic Families

- `0xx` (`meta`): suppression reason required (`E001`), hard-error suppression attempt (`E002`), malformed/unmatched pragma (`E003`), total-parser shell syntax guard (`E004`), unused suppression (`W001`).
- `1xx` (`shell`): blind `sleep`/`Bun.sleep`/busy-wait (`E101`), `--no-verify`/`--force` (`E102`), destructive `rm -rf`/`git reset --hard`/`git clean` (`E103`), dynamic codemode shell string (`E104`), strict codemode shell escape (`E105`), pipeline exit-code masking without `pipefail` (`E106`).
- `2xx` (`toolchain`): lockfile-aware `pip` -> `uv` (`E201`) and `npm`/`npx`/`yarn`/`pnpm` -> `bun`/`bunx` (`E202`) AST rewrites; dynamic host-probing tool priority for general CLIs (`grep`/`find`/`sed` -> `rg`/`fd`/`sd`, `W203`) and AST/structured files (`ast-grep`/`jq`/`yq`/`duckdb`/`mlr`, `W204`) with silent fallback when absent, plus default AGY soft-gating (`# cm-allow[W203|W204]: <reason>`, configurable via `toolPriority.hookGate`).
- `3xx` (`boundary`, non-suppressible hard errors): gatekeeper/hook config protection (`E301`), read-only contract/evidence path protection (`E302`), blocking `tddmathcheck approve` (`E303`).
- `4xx` (`code`): empty `catch` (`E401`), `as any` (`E402`), `@ts-ignore`/`@ts-nocheck` (`E403`), numeric `setTimeout`/`setInterval` delay (`W404`), oversized source file (`W405`).

## Exit Codes

- `0`: pass (warnings allowed unless `--strict` / `werror`)
- `2`: policy block (`error` emitted)
- `3`: usage or configuration error
- `1`: unexpected internal error

## Antigravity (AGY) Plugin

A ready-to-install Antigravity plugin bundle lives in [integrations/agy/codemode](integrations/agy/codemode/plugin.json) (`hooks.json` running `cm hook agy` on `run_command|write_file|edit_file`, compact `AGENTS.md` rule, and on-demand `cm-pty` skill):

```bash
agy plugin validate integrations/agy/codemode --strict
cp -R integrations/agy/codemode ~/.gemini/config/plugins/codemode
chmod +x ~/.gemini/config/plugins/codemode/hooks/run-cm-hook.sh
```

## Development Verification & Release Automation

Run the full deterministic verification suite (typecheck, Biome, binary compilation, both `--selftest` binaries, `./dist/cm lint src test scripts --strict`, `bun test`, version parity, and `actionlint`):

```bash
bun run check
```

To replay all auto-discovered local agent trajectories (`agy`, `pi` `bash` + `codemode`, `qwen`, `codex`, `claude`, `opencode`, `rsi-replay`, and `harbor` via `CM_CORPUS_*` or default paths):

```bash
bun run scripts/corpus-replay.ts
```

To bump the single-source version (`package.json`), re-verify binaries and tests, create commit + annotated tag `vX.Y.Z`, and push to `origin` (which triggers `.github/workflows/release.yml` to build all 4 targets and publish the GitHub Release):

```bash
bun run release <patch|minor|major|X.Y.Z> [--dry-run] [--no-push]
```

## License

GNU Lesser General Public License v3.0 or later (`LGPL-3.0-or-later`). See [LICENSE](LICENSE) and [COPYING](COPYING).
