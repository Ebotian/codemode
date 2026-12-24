"""Recompute all evidence tables from the included text-free per-record counts."""

import csv
import gzip
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

from families import arch, family

folder = Path(sys.argv[1])
out = Path(sys.argv[2])
out.mkdir(exist_ok=True, parents=True)
with gzip.open(folder / "units.jsonl.gz", "rt") as stream:
    rows = list(map(json.loads, stream))
meta = json.loads((folder / "inventory.json").read_text())
units = {x["unit"] for x in rows if "alias" not in x}
assert all(x["alias"] in units for x in rows if "alias" in x)
assert [len(rows) - len(units), sum(x.get("calls", 0) for x in rows)] == meta["aliases"]
tables = {
    k: defaultdict(Counter)
    for k in ["source", "tier", "harness", "model", "cell", "sensitivity"]
}


def plus(m, v):
    m.update(v)
    for k in [
        "top",
        "resultKnown",
        "statusKnown",
        "errors",
        "corrected",
        "oneField",
        "anchor",
        "queries",
        "poll",
        "quiet",
        "waitLike",
        "waitSame",
        "codecWins",
        "lineWin",
        "winPipes",
        "pipes",
        "pathRepeat",
        "editWin",
    ]:
        if v[k]:
            m[k + "Units"] += 1


allc = Counter()
cases = []
for r in rows:
    if r.get("alias"):
        continue
    src, h, t = r["source"], r["harness"], r["tier"]
    m = Counter(r["base"])
    for k, v in r["counts"].items():
        w = Counter(v)
        m.update(w)
        for dim, entry in [("cell", (src, h, k)), ("model", k)]:
            z = tables[dim][entry]
            z["members"] += 1
            plus(z, w)
    if m["top"] == 0:
        m["noTop"] += 1
    if not m["cm"]:
        m["noCm"] += 1
    for dim, k in [("source", src), ("tier", t), ("harness", h)]:
        plus(tables[dim][k], m)
    for label, include in [
        ("all", True),
        ("no_cm", not m["cm"]),
        ("no_pi", h not in ("pi", "pi-eval")),
        ("no_derived", t != "derived"),
        ("no_common", src != "common"),
        ("no_research", src != "harbor-dataset"),
        ("no_omp", h != "omp"),
        ("no_subagents", t != "subagent"),
        ("no_gemini", h != "gemini"),
        ("outside_repo", h not in ("pi", "pi-eval") and not m["cm"] and t != "derived"),
    ]:
        if include:
            plus(tables["sensitivity"][label], m)
    cases.append(m)
    plus(allc, m)
for m in sorted(cases, key=lambda x: x["top"], reverse=True)[
    (len(cases) + 99) // 100 :
]:
    plus(tables["sensitivity"]["trim_1pct_calls"], m)
assert [allc[k] for k in ["records", "top", "nested", "bad", "orphans"]] + [
    len(tables["source"]),
    len(tables["harness"]),
] == meta["inventory"]
assert [
    allc[k] for k in ["top", "argKnown", "args", "resultKnown", "results", "errors"]
] == meta["events"]
assert (
    allc["front"] <= allc["anchor"]
    and allc["split"] + allc["gain"] - allc["loss"] == allc["rule"]
)
keys = sorted(k for k in allc if not k.startswith("cell_"))


def write(file, h, rows):
    with (out / (file + ".csv")).open("w", newline="") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(h)
        w.writerows(rows)


for dim, groups in tables.items():
    header = ["source", "harness", "model"] if dim == "cell" else [dim]
    write(
        dim,
        header + ["members"] + keys,
        [
            [
                *(name if isinstance(name, tuple) else (name,)),
                z["members"],
                *(z[k] for k in keys),
            ]
            for name, z in sorted(groups.items())
        ],
    )
    assert sum(v["top"] for v in groups.values()) == allc["top"] or dim == "sensitivity"
# Train a small decision table while holding out each complete harness label or model label.
# No result text nor query strings enter the learner.
bins = sorted({k[:-1] for k in allc if k.startswith("cell_") and k.endswith("_n")})
assert sum(allc[b + "n"] for b in bins) == allc["anchor"]


def cv(dim):
    stats = []
    for name, v in sorted(tables[dim].items()):
        if not v["anchor"]:
            continue
        trained = 0
        wins = 0
        loss = 0
        changed = 0
        for b in bins:
            train = {k: allc[b + k] - v[b + k] for k in ("front", "split", "rule", "n")}
            action = "split"
            if train["n"] >= 30:
                action = max(["split", "front", "rule"], key=lambda k: train[k])
            trained += v[b + action]
            if action != "split":
                changed += v[b + "n"]
                wins += v[b + action + "Only"]
                loss += v[b + ("dropRule" if action == "rule" else "dropFront")]
        assert trained == v["split"] + wins - loss
        stats.append([name, v["anchor"], v["split"], trained, changed, wins, loss])
    write(
        "holdout_" + dim,
        [dim, "n", "baseline", "learned", "changed", "gain", "loss"],
        stats,
    )
    return [sum(v[i] for v in stats) for i in range(1, 7)] + [
        sum(v[3] > v[2] for v in stats),
        sum(v[3] < v[2] for v in stats),
        len(stats),
    ]


result = {
    "total": {k: allc[k] for k in keys},
    "harnessCV": cv("harness"),
    "modelCV": cv("model"),
    "modelLabels": len(tables["model"]) - int("unknown" in tables["model"]),
    "unknown": tables["model"]["unknown"]["top"],
    "cells": len(tables["cell"]),
}
for dim in ("harness", "model"):
    result[dim + "Coverage"] = {
        k: sum(v[k] > 0 for name, v in tables[dim].items() if name != "unknown")
        for k in [
            "corrected",
            "anchor",
            "quiet",
            "waitSame",
            "lineWin",
            "codecWins",
            "winPipes",
            "pathRepeat",
            "editWin",
        ]
    }
result["maxUnit"] = {
    k: max(v[k] for v in cases)
    for k in (
        "linePotential",
        "anchor",
        "top",
        "winPipes",
        "corrected",
        "pathRepeat",
        "editSaved",
        "quietPairs",
    )
}
(out / "findings.json").write_text(json.dumps(result, indent=2, sort_keys=True) + "\n")
print({k: v for k, v in result.items() if k != "total"})


# Conservative family sensitivity: withhold BOTH familiar architectures and model families.
strata = defaultdict(Counter)
for (s, h, k), v in tables["cell"].items():
    a, f = arch(h), family(k)
    if (
        f != "unknown"
        and s not in ("rsi-replay", "rsi-snapshot", "harbor-qwen-atif")
        and v["anchor"]
    ):
        strata[a, f].update(v)
double = []
for (a, f), test in sorted(strata.items()):
    train = Counter()
    for (u, t), w in strata.items():
        if u != a and t != f:
            train.update(w)
    pick = win = loss = 0
    for b in bins:
        action = (
            max(("split", "front", "rule"), key=lambda x: train[b + x])
            if train[b + "n"] >= 30
            else "split"
        )
        pick += test[b + action]
        if action != "split":
            win += test[b + action + "Only"]
            loss += test[b + ("dropRule" if action == "rule" else "dropFront")]
    assert pick == test["split"] + win - loss
    double.append(
        [a, f, train["anchor"], test["anchor"], test["split"], pick, win, loss]
    )
write(
    "holdout_both",
    ["architecture", "family", "train", "n", "baseline", "learned", "gain", "loss"],
    double,
)
print(
    "joint",
    len(double),
    [sum(v[i] for v in double) for i in range(3, 8)],
    sum(v[4] < v[5] for v in double),
    sum(v[4] > v[5] for v in double),
)
