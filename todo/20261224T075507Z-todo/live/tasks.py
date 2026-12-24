"""Synthetic read-only snapshots. The expected addition is fixed before rendering."""

import subprocess
import tempfile
from pathlib import Path
from random import Random

arms = ["raw", "plus", "delta"]
cases = ["first", "middle", "last", "namesake", "none", "removed"]
system = (
    "You operate a test report viewer. Output exactly one action, no explanation. "
    "OPEN <path:line> opens the failing source line. NONE means no new failure. "
    "READ asks for both full snapshots if evidence is missing. Never invent paths."
)
question = (
    "Find the one failure present in AFTER but absent in BEFORE, or return NONE. "
    "Match the entire path and line. NEW, when present, is the verified set difference AFTER minus BEFORE."
)


def build(case):
    before = [f"pkg{p}/test_{i}.py:{21 + i}" for p in "BD" for i in range(8)]
    add = {
        "first": "pkgA/test_7.py:43",
        "middle": "pkgC/test_2.py:55",
        "last": "pkgZ/test_3.py:81",
        "namesake": "pkgC/test_3.py:24",
        "none": None,
        "removed": None,
    }[case]
    after = [x for i, x in enumerate(before) if case == "none" or i not in (2, 6, 10)]
    if add:
        after.append(add)

    def lines(v):
        return "".join(x + "\n" for x in sorted(v))

    a, b = lines(before), lines(after)
    with tempfile.TemporaryDirectory() as d:
        f, g = Path(d) / "old", Path(d) / "new"
        f.write_text(a)
        g.write_text(b)
        delta = subprocess.check_output(
            ["comm", "-13", f, g], env={"LC_ALL": "C", "PATH": "/usr/bin"}, text=True
        )
    if delta.splitlines() != ([add] if add else []):
        raise ValueError("comm")
    raw = "BEFORE\n" + a + "AFTER\n" + b
    compact = "NEW\n" + (delta or "(empty)\n")
    return {"raw": raw, "plus": raw + compact, "delta": compact}, (
        "OPEN " + add if add else "NONE"
    )


def design():
    for rep in range(3):
        order = cases.copy()
        Random(317 + rep).shuffle(order)
        for case in order:
            i = cases.index(case)
            modes = ["cold", "warm"]
            if (rep + i) % 2:
                modes.reverse()
            for mode in modes:
                k = (rep + i) % 3
                for arm in (arms[k:] + arms[:k])[:: 1 if mode == "cold" else -1]:
                    yield rep, case, mode, arm
