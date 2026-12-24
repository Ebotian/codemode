"""Build an entirely offline, aggregate-only evidence browser."""

import csv
import json
import sys
from pathlib import Path

base = Path(sys.argv[1])


def table(name):
    with (base / (name + ".csv")).open() as f:
        return list(csv.DictReader(f))


data = {
    k: table(k)
    for k in (
        "cell",
        "source",
        "model",
        "harness",
        "sensitivity",
        "holdout_both",
        "holdout_harness",
        "holdout_model",
    )
}
html = (Path(__file__).parent / "template.html").read_text()
Path(sys.argv[2]).write_text(
    html.replace(
        "__DATA__",
        json.dumps(data, sort_keys=True, separators=(",", ":")).replace("<", r"\u003c"),
    )
)
