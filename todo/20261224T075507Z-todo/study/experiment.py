"""Offline counterfactuals. All literal data is process local."""

import itertools
import re

EXIT = re.compile(
    rb"\A(?:Chunk ID: [^\n]{1,120}\n)?(?:Wall time: [^\n]{1,100}\n)?(?:Process exited with code |Exit code: )(-?\d{1,6})(?:\r?\n|$)"
)
ATTN = re.compile(
    rb"(?i)\b(?:error|failed|failure|warning|exception|traceback|fatal|exit code|expected|actual|panic)\b|:\d+:\d+"
)
# Conservative unambiguous literal query fragment, never run it.
SEARCH = re.compile(
    r"""(?:^|[\s;|])(?:rg|grep)\s+(?:-[a-zA-Z]+\s+){0,4}["']?([a-zA-Z_][a-zA-Z0-9_-]{3,63})["']?(?:\s|$)"""
)
LIT = re.compile(r"[a-zA-Z_][a-zA-Z0-9_-]{3,63}")


def query(tool, d, cmd):
    if tool in (
        "grep",
        "grep_search",
        "search_file_content",
        "search_files",
        "ripgrep",
    ):
        s = d.get("pattern") or d.get("query") or ""
        if isinstance(s, str) and LIT.fullmatch(s):
            return s.encode()
    m = SEARCH.search(cmd)
    if m:
        return m[1].encode()


def guided(b):
    # 1024 B exact payload: 256 front + up to 384 error lines + remainder from tail
    middle = b[256:-384]
    chunks = []
    left = 384
    for line in middle.split(b"\n"):
        if line and ATTN.search(line):
            take = line[: left - 1] + b"\n"
            chunks.append(take)
            left -= len(take)
            if left <= 1:
                break
    return [b[:256], *chunks, b[-(384 + left) :]]


def followup(m, b, needle, control, origin):
    if not needle or not b or len(b) <= 1024:
        return
    m["queries"] += 1
    protected, freed = guard(b)
    assert freed >= 0
    if freed:
        m["guardShorter"] += 1
        m["guardBytes"] += freed
    covered = any(needle in x for x in protected)
    if (needle in b[:512] or needle in b[-512:]) and not covered:
        raise ValueError("lost literal")
    # Never count a marker collision as a hit. New coverage only in the extra raw slice.
    if (
        needle not in b[:512]
        and needle not in b[-512:]
        and needle in b[512 : 512 + freed]
    ):
        m["guardExtra"] += 1
    if control and len(control) > 1024:
        m["controls"] += 1
        m["controlHits"] += needle in control
        m["realHits"] += needle in b
    if needle not in b:
        return
    m["anchor"] += 1
    front = needle in b[:1024]
    split = needle in b[:512] or needle in b[-512:]
    g = guided(b)
    assert sum(map(len, g)) == 1024
    rule = any(needle in part for part in g)
    # Only input from the current observation can be used by a training policy.
    bin_key = (
        "cell_" + origin + str(int(len(b) >= 8192)) + str(int(bool(ATTN.search(b))))
    )
    for col, val in zip(
        (
            "n",
            "front",
            "split",
            "rule",
            "frontOnly",
            "splitOnly",
            "ruleOnly",
            "dropRule",
            "dropFront",
        ),
        (
            1,
            front,
            split,
            rule,
            front and not split,
            split and not front,
            rule and not split,
            split and not rule,
            split and not front,
        ),
        strict=True,
    ):
        m[bin_key + "_" + col] += int(val)
    m["front"] += front
    m["split"] += split
    m["rule"] += rule
    m["gain"] += rule and not split
    m["loss"] += split and not rule
    m["miss"] += not (front or rule or split)


def runs(m, b):
    # One byte mode, decimal repeat count, colon, length, colon, literal bytes per run.
    # Force a literal fallback. A proposed text codec only, not a UI.
    if not b or len(b) < 128 or b.count(b"\n") < 1:
        return
    m["lineN"] += 1
    m["lineB"] += len(b)
    saved = 0
    for x, xs in itertools.groupby(b.split(b"\n")):
        k = sum(1 for _ in xs)
        size = 1 + len(str(k)) + 1 + len(str(len(x))) + 1 + len(x)
        if k > 1 and size < k * (len(x) + 1):
            saved += k * (len(x) + 1) - size
    if saved > 1:
        m["lineWin"] += 1
        m["linePotential"] += saved - 1


def delta(a, b, edges):
    p, t = edges(a, b)
    tail = a[len(a) - t :]
    data = b[p : len(b) - t]
    if a[:p] + data + tail != b:
        raise RuntimeError("input delta")
    return len(b) - len(data) - len(f"@edit {p} {t} {len(data)}\n")


def guard(b):
    # Collapse only full consecutive identical LF-terminated lines within each
    # original half. Keep one literal copy. One single-line query remains searchable.
    # This is only a query-visibility test, not byte-equivalence of the task.
    parts = []
    for raw in (b[:512], b[-512:]):
        lines = raw.split(b"\n")
        if len(lines) < 3:
            parts.append(raw)
            continue
        out = [lines[0] + b"\n"]
        for line, it in itertools.groupby(lines[1:-1]):
            k = sum(1 for _ in it)
            literal = line + b"\n"
            marker = f"@repeat {k - 1}\n".encode()
            out.append(
                literal
                + (
                    marker
                    if len(marker) < len(literal) * (k - 1)
                    else literal * (k - 1)
                )
            )
        out.append(lines[-1])
        parts.append(b"".join(out))
    freed = 1024 - sum(map(len, parts))
    return parts, freed
