#!/bin/sh
set -eu
umask 077
cd "$(dirname "$0")"
batch=runs/$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p runs
mkdir "$batch"
mkdir "$batch/source"
cp ./*.py run.sh "$batch/source/"
echo "$batch"
python -B gpu.py "$batch"
python -B score.py "$batch" --write
