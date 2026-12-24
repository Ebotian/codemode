"""Redact locations and bind measured rows to a private snapshot by digest."""

import gzip
import hashlib
import json
import sqlite3
import sys
from pathlib import Path

tmp = Path(sys.argv[1])
target = Path(sys.argv[2])


def digest(s):
    return hashlib.sha256(s.encode()).hexdigest()


db = sqlite3.connect(f"file:{tmp}/index.db?mode=ro", uri=True)


def sql(q):
    return db.execute(q).fetchall()


rows = sorted(map(json.loads, (tmp / "features").open()), key=lambda x: x["key"])
expected = {
    i: (s, h, alias)
    for i, s, h, alias in sql("select id,source,content_hash,alias_of from traces")
}
assert len(rows) == len(expected) == len({x["key"] for x in rows})
assert sql("pragma integrity_check") == [("ok",)] and not sql(
    "pragma foreign_key_check"
)
data = {
    i: (runs or 0, tool or 0, flags or 0, steps)
    for i, runs, tool, flags, steps in sql(
        """select trace_id,atif_calls,otel_calls,masked_steps,(select count(*) from harbor_qwen_steps w where w.trace_id=r.trace_id) from harbor_qwen_runs r where run_idx is not null"""
    )
}
for x in rows:
    k = x.pop("key")
    s, h, a = expected[k]
    assert (x.pop("hash"), x.get("alias")) == (h, a)
    x["unit"] = digest(k)
    if a:
        x["alias"] = digest(a)
        continue
    assert x["source"] == s
    if k in data:
        calls, otel, flags, steps = data[k]
        x["base"].update(
            atifRuns=1, atifCalls=calls, otelCalls=otel, masked=flags, atifSteps=steps
        )
    x["counts"] = {
        name: {k: v for k, v in m.items() if v} for name, m in x["counts"].items()
    }


def line(x):
    return json.dumps(x, sort_keys=True, separators=(",", ":")) + "\n"


target.mkdir(parents=True, exist_ok=True)
with (
    (target / "units.jsonl.gz").open("wb") as f,
    gzip.GzipFile(filename="", mode="wb", fileobj=f, mtime=0) as z,
):
    for x in rows:
        z.write(line(x).encode())
meta = {
    "catalog": digest(line(sorted(expected.items()))),
    "inventory": sql(
        "select count(*),sum(top_calls),sum(nested_calls),sum(bad_rows),sum(unpaired),count(distinct source),count(distinct harness) from sessions"
    )[0],
    "events": sql(
        'select count(*),count(arg_bytes),sum(arg_bytes),count(result_bytes),sum(result_bytes),sum(state="error") from events where parent is null'
    )[0],
    "aux": sql(
        """select count(*),count(trial),count(run_idx),sum(evidence='hooks') from harbor_qwen_incident left join harbor_qwen_runs using(job,trial)"""
    )[0],
    "otel": sql(
        "select scope,name,count(*),sum(n),sum(errors) from harbor_qwen_tools group by 1,2 order by 1,2"
    ),
    "sides": sql(
        "select actor,model,count(*),sum(tool='run_shell_command') from events join harbor_qwen_steps using(trace_id,loc) join harbor_qwen_runs using(trace_id) where mode='dual' group by 1,2 order by 1"
    ),
    "aliases": sql(
        "select count(*),sum((select count(*) from calls where trace_id=id)) from traces where alias_of is not null"
    )[0],
    "parsers": {
        name: hashlib.sha256(
            (Path.home() / "Documents/traces/local" / name).read_bytes()
        ).hexdigest()
        for name in ("catalog.py", "harbor_qwen.py")
    },
}
(target / "inventory.json").write_text(json.dumps(meta, indent=2) + "\n")
