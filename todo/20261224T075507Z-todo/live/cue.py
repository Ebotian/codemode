"""Exploratory contrast on raw snapshots, cache hits fixed at zero."""

import json

from gpu import meta, out, rendered, run
from score import check, verify
from tasks import build, cases, question

labels = ["NEW", "ADD", "omit"]
tasks = [question, question.replace(" NEW,", " ADD,"), question.split(" NEW,")[0]]
out.mkdir(parents=True)
inputs = {}
for c in cases:
    body = build(c)[0]["raw"]
    vs = [rendered(body, q) for q in tasks]
    a, b = [x["ids"] for x in vs[:2]]
    check(sum(i != j for i, j in zip(a, b, strict=True)) == 1, "single token")
    inputs[c] = dict(zip(labels, vs))
(out / "inputs.json").write_text(json.dumps(inputs, indent=1))
(out / "meta.json").write_text(json.dumps(meta, indent=1))
with (out / "events.jsonl").open("x") as f:
    for rep in range(3):
        for i, c in enumerate(cases):
            k = (rep + i) % 3
            for label in labels[k:] + labels[:k]:
                ids = inputs[c][label]["ids"]
                r = run(ids, False, 32)
                print(
                    json.dumps({"case": c, "rep": rep, "label": label, **r}),
                    file=f,
                    flush=True,
                )
                verify(r, len(ids), 0)
