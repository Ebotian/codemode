---
name: cm-pty
description: >-
  Use this skill when driving stateful interactive CLI tools, breakpoint debuggers
  (gdb, lldb, pwndbg, gef, pdb, r2), REPLs (python3, sqlite3), or 2D terminal UIs
  (top, htop, btop, glances, ncdu, less, tracexec, gdb -tui) via cm-pty.
---

# `cm-pty` Stateful Streaming & 2D TUI Driver

Run `cm-pty --prime` for the compact 1-screen protocol card. Never wrap `gdb`/`top`/REPLs in ad-hoc `pty` + `sleep` scripts.

## Streaming Debuggers & REPLs (`gdb` / `lldb` / `python`)

Stream profiles auto-detect prompts cleanly (**omit `--expect`** on `gdb`/`lldb`/`python`; internal `-iex` anti-hang & `PYTHON_BASIC_REPL=1` are applied automatically):

```bash
cm-pty open --id dbg --profile gdb -- ./a.out
cm-pty send dbg "b main"
cm-pty send dbg "run"
cm-pty send dbg "bt" --bare
cm-pty log dbg --tail 30
cm-pty close dbg
```

Batch multiple commands via stdin (`cm-pty send dbg <<'EOF'`) instead of one call per step. Use `cm-pty interrupt dbg` to send Ctrl-C (`SIGINT`) to a running target, `cm-pty read dbg` to drain delayed output, and `cm-pty status dbg` / `cm-pty list` to inspect live sessions.

## 2D Terminal UIs (`--profile tui`)

2D screens extract structured anchors (`@SEL`, `@ALERT`, `@KEYS`, `@PANE`) and fold high-frequency jitter with Online Bayesian focus (`@TUI_DELTA`, `@JITTER_FOLDED`):

```bash
cm-pty open --id mon --profile tui -- htop
cm-pty key mon Down Enter
cm-pty screen mon --full
cm-pty key mon q
cm-pty close mon
```

Use `screen <id> --pane N` to focus a split pane, `--raw-grid` only when lossless grid inspection is required, and `repro <id>` to replay the exact command sequence.

## Cleanup

Always run `cm-pty close <id>` (or `cm-pty close --all`) when finished so background PTY sessions and Unix sockets are reclaimed cleanly.
