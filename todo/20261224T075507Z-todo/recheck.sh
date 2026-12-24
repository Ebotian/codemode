#!/bin/sh
set -eu
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
python -B study/report.py evidence "$work" >/dev/null
for table in evidence/*.csv evidence/findings.json; do cmp "$table" "$work/${table##*/}"; done
python -B study/audit.py "$work"
python -B study/compare.py evidence "$work/related"
for table in ablation.csv cells.csv squares.csv; do cmp "related/$table" "$work/related/$table"; done
python -B study/references.py >"$work/sources.md"
cmp related/README.md "$work/sources.md"
echo "Related-work references, four-cell coverage and held-out comparisons matched."
z3 evidence/dominance.smt2 >"$work/fv"
cmp "$work/fv" evidence/dominance.out
echo 'Z3 controls and accounting tables matched.'
python -B live/score.py live/runs/20261224T084649Z
python -B live/audit_cue.py live/cue/20261224T084812Z
