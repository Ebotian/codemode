"""Rescore every cell of the exploratory contrast without accessing the GPU."""

import json
import sys
from collections import Counter
from pathlib import Path

from score import check, verify
from tasks import build, cases, question

d = Path(sys.argv[1])
rows = list(map(json.loads, (d / "events.jsonl").read_text().splitlines()))
inputs = json.loads((d / "inputs.json").read_text())
labels = ["NEW", "ADD", "omit"]
check(
    Counter((r["case"], r["rep"], r["label"]) for r in rows)
    == Counter((c, i, l) for c in cases for i in range(3) for l in labels),
    "grid",
)
for c, v in inputs.items():
    a, b, z = [v[k] for k in labels]
    check(sum(x != y for x, y in zip(a["ids"], b["ids"], strict=True)) == 1, "token")
    check(a["prompt"].replace(" NEW,", " ADD,") == b["prompt"], "replacement")
    check(
        a["prompt"].replace(question, question.split(" NEW,")[0]) == z["prompt"], "omit"
    )
    check(a["body"] == build(c)[0]["raw"] and a["body"] in a["prompt"], "raw")
for label in labels:
    selected = [r for r in rows if r["label"] == label]
    for r in selected:
        verify(r, len(inputs[r["case"]][label]["ids"]), 0)
    print(
        label,
        sum(
            r["text"].strip() == build(r["case"])[1] and r["stop"] == "eos"
            for r in selected
        ),
        Counter(r["text"].strip().split(" ")[0] for r in selected),
    )
