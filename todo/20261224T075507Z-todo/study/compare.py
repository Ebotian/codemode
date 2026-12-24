"""Mechanism ablations on the archived counts. No LLM, no exposure propensities."""

import csv
import gzip
import json
import sys
from collections import Counter, defaultdict
from itertools import combinations
from pathlib import Path
from statistics import mean

from families import arch, family

base = Path(sys.argv[1])
dest = Path(sys.argv[2])
dest.mkdir(exist_ok=True, parents=True)
with gzip.open(base / "units.jsonl.gz", "rt") as stream:
    rows = list(map(json.loads, stream))
views = ("split", "front", "rule")
pool = defaultdict(list)
for r in rows:
    if r.get("alias") or r["tier"] == "derived":
        continue
    for name, counts in r["counts"].items():
        group = (arch(r["harness"]), family(name))
        if group[1] == "unknown" or not counts.get("anchor"):
            continue
        pool[group].append((r["unit"], Counter(counts)))
bins = sorted(
    {
        k[:-1]
        for entries in pool.values()
        for _, r in entries
        for k in r
        if k.startswith("cell_") and k.endswith("_n")
    }
)


def add(counts):
    t = Counter()
    for x in counts:
        t.update(x)
    return t


def choose(policy, train, b):
    if policy in views:
        return policy
    total = add(train.values())
    if total[b + "n"] < 30:
        return "split"
    if policy == "best":
        return max(views, key=lambda v: total[b + v])
    if policy == "equal_record":
        return max(
            views,
            key=lambda v: mean(
                x[b + v] / x[b + "n"] for x in train.values() if x[b + "n"]
            ),
        )
    # A design comparison only, not a reproduction of a safe policy theorem.
    if policy == "no_train_loss":
        options = ["split"]
        if total[b + "dropRule"] == 0:
            options.append("rule")
        if total[b + "dropFront"] == 0:
            options.append("front")
        return max(options, key=lambda v: total[b + v])
    raise ValueError(policy)


details = []
for (a, f), test in sorted(pool.items()):
    train = defaultdict(Counter)
    ids = {i for i, _ in test}
    for (u, t), units in pool.items():
        if u == a or t == f:
            continue
        for i, r in units:
            if i not in ids:
                train[i].update(r)
    for policy in (*views, "best", "equal_record", "no_train_loss"):
        gain = lost = active = hit = 0
        y = add(x for _, x in test)
        for b in bins:
            v = choose(policy, train, b)
            hit += y[b + v]
            if v != "split":
                active += y[b + "n"]
                gain += y[b + v + "Only"]
                lost += y[b + ("dropRule" if v == "rule" else "dropFront")]
        if hit != y["split"] + gain - lost:
            raise RuntimeError("partition")
        details.append(
            {
                "arch": a,
                "family": f,
                "policy": policy,
                "training_records": len(train),
                "n": y["anchor"],
                "baseline": y["split"],
                "hit": hit,
                "changed": active,
                "gain": gain,
                "lost": lost,
            }
        )
with (dest / "cells.csv").open("w") as out:
    w = csv.DictWriter(out, fieldnames=details[0].keys(), lineterminator="\n")
    w.writeheader()
    w.writerows(details)
summary = []
for p in (*views, "best", "equal_record", "no_train_loss"):
    data = [r for r in details if r["policy"] == p]
    counts = {
        k: sum(r[k] for r in data)
        for k in ("n", "baseline", "hit", "changed", "gain", "lost")
    }
    summary.append(
        dict(
            policy=p,
            **counts,
            positive=sum(r["gain"] > r["lost"] for r in data),
            negative=sum(r["gain"] < r["lost"] for r in data),
            any_loss=sum(r["lost"] > 0 for r in data),
            macro_pp=round(
                100 * mean((r["gain"] - r["lost"]) / r["n"] for r in data), 3
            ),
        )
    )
with (dest / "ablation.csv").open("w") as out:
    w = csv.DictWriter(out, fieldnames=summary[0].keys(), lineterminator="\n")
    w.writeheader()
    w.writerows(summary)

# Necessary structural coverage, not an estimate of model-harness interaction.
# Retain exact model labels and the same source. No alias/family interpolation.

squares = []
with (base / "cell.csv").open() as stream:
    raw = list(csv.DictReader(stream))
for scope in ["top", "anchor"]:
    for cutoff in (1, 10, 30):
        for src in sorted({r["source"] for r in raw}):
            eligible = {
                (r["harness"], r["model"])
                for r in raw
                if r["source"] == src
                and r["model"] != "unknown"
                and int(r[scope + "Units"]) >= cutoff
            }
            if not eligible:
                continue
            touched = set()
            num = 0
            for u, v in combinations(sorted({a for a, _ in eligible}), 2):
                models = sorted(k for h, k in eligible if h == u and (v, k) in eligible)
                for s, t in combinations(models, 2):
                    touched.update(((u, s), (u, t), (v, s), (v, t)))
                    num += 1
            squares.append([scope, cutoff, src, len(eligible), len(touched), num])
with (dest / "squares.csv").open("w") as out:
    w = csv.writer(out, lineterminator="\n")
    w.writerow(["signal", "min_records", "source", "cells", "covered", "squares"])
    w.writerows(squares)
