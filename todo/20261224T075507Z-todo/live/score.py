"""Validate GPU measurements independently of whether the candidate won."""

import json
import math
import sys
from pathlib import Path
from statistics import median

from tasks import arms, build, cases, design


def check(value, label):
    if not value:
        raise ValueError(label)


def verify(r, size, hit):
    t = r["timings"]
    events = r["events"]
    check(r["compute_ns"] > 0, "no device work")
    check(
        t["cache_n"] == hit and size == r["evaluated"] == t["prompt_n"] + hit, "cache"
    )
    check(t["prompt_n"] > 0 and t["prompt_ms"] > 0 and t["predicted_ms"] > 0, "times")
    check(r["stop"] in ("limit", "eos") and len(events) == t["predicted_n"], "count")
    check("".join(e[2] for e in events) == r["text"], "missing text")
    last = 0
    for at, tokens, _, dt in events:
        check(
            last <= at <= r["total_ms"] and len(tokens) == 1 and math.isfinite(dt),
            "event",
        )
        last = at


def score(batch):
    def read(name):
        return json.loads((batch / (name + ".json")).read_text())

    meta = read("meta")
    inputs = read("inputs")
    check("W6800" in meta["device"] and meta["pci"] == "0000:03:00.0", "device")
    n = meta["prefix"]
    first = inputs[cases[0]]["raw"]["ids"][:n]
    check(n > 0, "prefix")
    rows = list(map(json.loads, (batch / "events.jsonl").read_text().splitlines()))
    scored = []
    keys = ("rep", "case", "mode", "arm")
    for expected, r in zip(design(), rows, strict=True):
        check(tuple(r[k] for k in keys) == expected, "run order")
        _, c, m, a = expected
        v = inputs[c][a]
        bodies, target = build(c)
        check(
            v["ids"][:n] == first
            and v["body"] == bodies[a]
            and v["prompt"].count(v["body"]) == 1,
            "fixture",
        )
        if m == "warm":
            verify(r["prime"], n, 0)
            check(r["prime"]["timings"]["predicted_n"] == 1, "prime")
        else:
            check(r["prime"] is None, "cold")
        verify(r, len(v["ids"]), n if m == "warm" else 0)
        t = r["timings"]
        text = r["text"].strip()
        valid = r["stop"] == "eos" and text == target
        located = target.removeprefix("OPEN ") in text
        s = {k: r[k] for k in keys}
        s.update(
            target=target,
            actual=text,
            correct=valid,
            contains=located,
            capped=r["stop"] == "limit",
            read=text == "READ",
            inB=len(v["prompt"].encode()),
            outB=len(r["text"].encode()),
            pre=t["prompt_n"],
            gen=t["predicted_n"],
            pp=t["prompt_ms"],
            first=r["events"][0][0],
            decode=t["predicted_ms"],
            wall=r["total_ms"],
        )
        scored.append(s)
    summary = []
    for m in ("cold", "warm"):
        for a in arms:
            group = [x for x in scored if x["mode"] == m and x["arm"] == a]
            stats = {"mode": m, "arm": a, "N": len(group)}
            for k in ("correct", "contains", "read", "capped"):
                stats[k] = sum(x[k] for x in group)
            stats["all3"] = sum(
                all(x["correct"] for x in group if x["case"] == c) for c in cases
            )
            for k in ("inB", "outB", "pre", "gen", "pp", "first", "decode", "wall"):
                stats[k] = round(median(x[k] for x in group), 2)
            summary.append(stats)
    return scored, summary


if __name__ == "__main__":
    folder = Path(sys.argv[1])
    data, summary = score(folder)
    for name, rows in (("scored", data), ("summary", summary)):
        target = folder / (name + ".json")
        rendered = json.dumps(rows, ensure_ascii=False, indent=2) + "\n"
        if "--write" in sys.argv:
            with target.open("x") as f:
                f.write(rendered)
        else:
            check(target.read_text() == rendered, "archive mismatch")
    for r in summary:
        print(*r.values())
