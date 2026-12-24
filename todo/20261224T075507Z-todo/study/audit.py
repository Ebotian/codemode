"""Fail closed on coverage drift and evaluate the offline query proxy veto."""

import csv
import json
import sys
from collections import Counter
from pathlib import Path

p = Path(sys.argv[1])


def read(name):
    with (p / (name + ".csv")).open() as f:
        return list(csv.DictReader(f))


def require(x):
    if not x:
        raise ValueError("audit mismatch")


t = json.loads((p / "findings.json").read_text())["total"]
for dim in ["harness", "tier", "model", "source", "cell"]:
    g = read(dim)
    for k in [
        "top",
        "nested",
        "errors",
        "corrected",
        "anchor",
        "gain",
        "loss",
        "queries",
        "poll",
        "linePotential",
        "codecDelta",
        "winPipes",
        "pathRepeat",
        "editSaved",
        "args",
        "results",
    ]:
        require(sum(int(x[k]) for x in g) == t[k])
for name in ["harness", "model", "both"]:
    cells = read("holdout_" + name)
    for row in cells:
        require(
            int(row["baseline"]) + int(row["gain"]) - int(row["loss"])
            == int(row["learned"])
        )
    c = Counter()
    for row in cells:
        c.update({k: int(row[k]) for k in ("baseline", "learned", "n", "gain", "loss")})
    require(c["loss"] > 0)
    print(name, dict(c), "REJECT: lost at least one previously visible anchor")
require(t["noTop"] + t["topUnits"] == t["records"])
print("OK: accounting only. No live deployment authorized.")
