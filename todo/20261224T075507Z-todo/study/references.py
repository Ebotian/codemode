"""Render the source index and verify its links to the written requirements."""

import csv
import json
import re
from pathlib import Path

base = Path(__file__).resolve().parents[1]
folder = base / "related"
sections = {
    "H": "跨宿主与模型",
    "F": "纠正和故障反馈",
    "Q": "查询、曝光和选择",
    "W": "等待与取消",
    "B": "预览和取回",
    "C": "组合与轨迹复用",
    "G": "双向格式及生成",
    "V": "回退和因果验证",
}
req = {
    line[4:7]: set(re.findall(r'"([A-Z]+[0-9]+)"', line))
    for line in (base / "spec/40-requirements.typ").read_text().splitlines()
    if line.startswith('#r("R')
}
with (folder / "works.psv").open() as f:
    works = list(csv.DictReader(f, delimiter="|"))
for key in ("id", "url"):
    if len({r[key] for r in works}) != len(works):
        raise ValueError(key)
for r in works:
    if not all(r.values()) or r["id"][0] not in sections:
        raise ValueError(r)
    refs = {k for k, ids in req.items() if r["id"] in ids}
    if not refs or refs != set(r["req"].split()):
        raise ValueError((r["id"], refs))
with (folder / "ablation.csv").open() as f:
    cases = {row["policy"]: row for row in csv.DictReader(f)}
for name, pair in {
    "best": (8, 10),
    "equal_record": (36, 48),
    "no_train_loss": (1, 2),
}.items():
    if tuple(int(cases[name][k]) for k in ("gain", "lost")) != pair:
        raise ValueError(name)
with (folder / "squares.csv").open() as f:
    sq = list(csv.DictReader(f))
for signal, expected in {"top": [17, 1, 0], "anchor": [3, 0, 0]}.items():
    rows = [r for r in sq if r["signal"] == signal]
    if [int(r["squares"]) for r in rows if r["source"] == "common"] != expected or any(
        int(r["squares"]) for r in rows if r["source"] != "common"
    ):
        raise ValueError(signal)
rows = json.loads((folder / "preview.json").read_text())
if [(r["name"], r["method"]) for r in rows] != [
    (case, method)
    for case in ("ascii", "cjk", "utf8", "multi", "escaped")
    for method in ("pi_head", "pi_tail", "qwen_both")
]:
    raise ValueError("preview order")
if (
    rows[2]["last"],
    rows[8]["previewB"],
    rows[11]["wrapperB"],
    rows[13]["stringJsonB"],
) != (False, 2410, 1402, 2046):
    raise ValueError("preview controls")
print((folder / "search.md").read_text())
for prefix, name in sections.items():
    print("##", name)
    for r in works:
        if not r["id"].startswith(prefix):
            continue
        print(f"\n### {r['id']} · [{r['name']}]({r['url']})\n")
        print(f"{r['edition']}　·　{r['req']}\n")
        print(r["finding"], r["boundary"])
        print("\n**本方案采用的测试**　" + r["test"] + "\n")
