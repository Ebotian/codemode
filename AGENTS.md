# Agent Handoff & Engineering Invariants (`codemode`)

Baseline frozen at release **`v0.2.1`** (`cm` V1 deterministic gatekeeper + `cm-pty` v1.2 streaming/2D TUI driver + `OnlineBayesFocus` formal learner).

## 1. Repository Map
- `src/core/`: policy engine, config, Clang-style pragmas, boundary tiers (`boundary.ts`: `gatekeeper`/`ledger`/`contract` via `tddmathcheck scope --json` and `.tddmc/manifest.json`), and Git-backed drift reporter (`audit.ts`: `cm audit`).
- `src/corpus/`: multi-agent trajectory discovery & replay engine (`sources.ts`, `replay.ts`) covering `agy`, `pi` (`bash` + `codemode`), `qwen`, `codex`, `claude`, `opencode`, `rsi-replay`, and `harbor`.
- `src/frontends/`: shell lexer/parser/unwrapper & TypeScript AST analyzer (recursive dual-AST penetration).
- `src/rules/`: deterministic shell (`E1xx`/`E2xx`/`E3xx`) and TS/JS (`E4xx`/`W404`/`W405`) rules.
- `src/pty/`: standalone atomic PTY/TUI driver (`cm-pty`) — socket daemon (`daemon.ts`, `client.ts`), session runner (`session.ts`, `session-helpers.ts`), profiles (`profiles.ts`), 1D sanitizer & debugger diff (`sanitize.ts`, `diff-debugger.ts`), VT100 cell/attribute parser (`vt100.ts`, `vt100-cells.ts`), symbolic keys (`keys.ts`), and 2D->1D Online Bayesian sparse focus (`tui-bayes.ts`, `tui-extract.ts`, `tui-diff.ts`).
- `src/version.ts`: single source of truth reading `package.json` `version`.
- `scripts/`: `check.ts` (`bun run check`), `release.ts` (`bun run release`), and `corpus-replay.ts` (`bun run scripts/corpus-replay.ts`).
- `test/`: 11 Bun test suites (63 cases), including formal invariant proofs (`pty-bayes-formal.test.ts`), contract pairs (`pairs-*.test.ts`), live `tddmathcheck` integration (`tddmathcheck.test.ts`), and live PTY/TUI tests (`pty-daemon.test.ts`, `pty-tui.test.ts`).
- `.tddmc/` & `.github/workflows/`: `tddmathcheck 0.3.2` contract sidecar and CI (`ci.yml`) + multi-platform tag release (`release.yml`).

## 2. Design & Code Invariants (Enforced by `./dist/cm lint --strict`)
- **Output principle**: agent-facing stdout/stderr is 1D, pure ASCII (`0x20-0x7E`, `\t`, `\n`), lossless via progressive disclosure (`cm-pty log` / `screen`), with maximal conditional information gain.
- **Zero native dependencies / zero MCP**: pure TypeScript on Bun (`Bun.Terminal`, `Bun.listen`, `typescript`).
- **Single-source version**: update `package.json` (via `bun run release`), never hardcode version strings.
- **Strict lint gates** (no inline suppressions unless genuine):
  - Max `500` lines per `.ts` file (`W405`) — split cohesive helpers cleanly.
  - Zero `Bun.sleep` / `Bun.sleepSync` (`E101`) and zero numeric `setTimeout`/`setInterval` >= 500ms (`W404`, extract named variables or signal-driven waits).
  - Zero empty `catch {}` (`E401`), zero `as any` (`E402`), zero `@ts-ignore`/`@ts-nocheck` (`E403`), zero `!` non-null assertions or control chars in regex literals (`biome.json`).

## 3. Session Start & Contract Workflow (`tddmathcheck`)
1. Inspect the frozen baseline before editing:
   - `tddmathcheck brief local` (or read `.tddmc/run/brief.txt`)
   - `tddmathcheck scope --json`
2. **Edit only `@RW` subject paths** (`src/` and `scripts/`). Never modify `test/**/*.test.ts`, `package.json`, `tsconfig.json`, or `.tddmc/` policy/inventories without explicit human approval (`E302`).
3. **Never run `tddmathcheck approve`** as an agent (`E303` hard error; pin updates require a human interactive TTY).
4. **Verification & Release**:
   - Full CI-parity check: `bun run check` (`tsc --noEmit`, `biome`, compile `dist/cm` & `dist/cm-pty`, both `--selftest`, `cm lint src test scripts --strict`, `bun test`, version parity, `actionlint`).
   - Empirical multi-agent corpus replay (auto-discovers local `agy`, `pi`, `qwen`, `codex`, `claude`, `opencode`, `rsi-replay`, `harbor` sessions): `bun run scripts/corpus-replay.ts`.
   - Contract-sealed check (when `tddmathcheck` is installed): `tddmathcheck check --strict && tddmathcheck verify local`.
   - Automated release: `bun run release <patch|minor|major|X.Y.Z> [--dry-run] [--no-push]`.

## 4. Platform & Process Gotchas
- **macOS & daemon PGID isolation**: keep `detached: true` in both `spawnDaemonProcess` (`src/pty/client.ts`) and `Bun.spawn(..., { terminal, detached: true })` (`src/pty/session.ts`). Without `detached: true`, macOS `python3` launcher `SIGTERM` leaks to the daemon or caller process group (`exit 143` / socket drop). Keep `PYTHON_BASIC_REPL: "1"` in `profiles.ts`.
- **Cross-platform paths & shells**: always use `os.tmpdir()` (never hardcode `/tmp` or user paths), keep Unix socket filenames short (`< 104`-byte macOS `SUN_LEN`), invoke `bash --norc --noprofile -i` with `BASH_SILENCE_DEPRECATION_WARNING=1` (Ubuntu `/bin/sh` is `dash`), and guard Linux-only flags (`top -d 1`).
- **GDB anti-hang**: keep `-iex "set debuginfod enabled off"` (`-iex`, not `-ex`) plus `set history save off` and `GDBHISTFILE=/dev/null`.
