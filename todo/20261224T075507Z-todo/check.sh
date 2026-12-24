#!/bin/sh
set -eu
cd "$(dirname "$0")"
phase=${1:-pre}
case "$phase" in pre|sync|post) ;; *) exit 2;; esac
typst eval --in main.typ --input phase="$phase" --input strict=true '{
  let r = query(<check-report>).first().value
  if not r.ok { panic((r.errors + r.warnings).join("\n")) }
  r
}' --pretty && typst compile main.typ --input phase="$phase" --input strict=true "report-$phase.pdf"
