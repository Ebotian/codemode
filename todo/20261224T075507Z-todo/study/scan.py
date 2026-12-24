"""Parse every catalog record, emitting counts only. No shell evaluation, no retained text."""

import collections
import hashlib
import json
import multiprocessing
import os
import re
import sqlite3
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path.home() / "Documents/traces/local"))
import catalog as c
import experiment as ex

root = Path(sys.argv[1])


def dump(x):
    return json.dumps(x, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def byte(x):
    return x.encode("utf8", "replace")


def sha(x):
    return hashlib.sha256(x).hexdigest()


def text(x):
    return x if isinstance(x, str) else dump(x)


def unpack(x):
    if isinstance(x, dict):
        return x
    if isinstance(x, str) and x.startswith("{"):
        return c.obj(c.decode(x))
    return {}


def model(x):
    return (
        (x or "unknown")
        if str(x).lower()
        not in (
            "none",
            "unknown",
            "mixed",
            "null",
            "unspecified",
            "default",
            "auto",
            "other",
        )
        else "unknown"
    )


def dbopen():
    return sqlite3.connect(f"file:{root}/index.db?mode=ro", uri=True)


class Probe(c.Trace):
    def __init__(self, s):
        super().__init__(s)
        self.inputs = []
        self.outputs = {}
        self.actors = []
        self.m = None
        self.orphans = 0
        self.orphan_bytes = 0

    def line_event(self, e):
        if self.s.fmt == "common":
            self.m = c.token(c.obj(e.get("message")).get("model"))
        elif self.s.fmt == "agy":
            self.m = c.token(e.get("model"))
        elif self.s.fmt == "pi":
            self.m = c.token(c.obj(e.get("message")).get("model"))
        elif self.s.fmt == "kimi" and e.get("type") == "llm.request":
            self.m = c.token(e.get("model"))
        elif self.s.fmt == "codex" and e.get("type") == "turn_context":
            self.m = c.token(c.obj(e.get("payload")).get("model"))
        super().line_event(e)

    def call(self, k, n, a=None, **kw):
        self.inputs.append(a)
        self.actors.append(self.m)
        return super().call(k, n, a, **kw)

    def result(self, k, text=None, *a, **kw):
        row = super().result(k, text, *a, **kw)
        if row:
            self.outputs[row[0]] = text
        else:
            self.orphans += 1
            self.orphan_bytes += c.length(text) or 0
        return row


def init():
    global db
    db = dbopen()


def replay(r):
    (
        key,
        source,
        fmt,
        path,
        tier,
        selector,
        harness,
        mid,
        n,
        sha0,
        expected,
        children,
        bad,
        unpaired,
        steps,
        alias,
        success,
    ) = r
    file = c.HOME / path
    original = file
    if (root / key).exists():
        file = root / key
    if file.stat().st_size != n or sha0 != hashfile(file):
        with file.open("rb") as f:
            prefix = f.read(n)
        if sha(prefix) != sha0:
            raise RuntimeError("changed primary " + key)
        file = root / ("part-" + key)
        file.write_bytes(prefix)
    s = c.Spec(source, fmt, file, tier, selector, harness, mid, summary_steps=steps)
    if fmt == "hooks":
        s.files = [
            (c.HOME / p, t)
            for p, t in db.execute(
                "select path,role from artifacts where trace_id=? and position>1 order by position",
                (key,),
            )
        ]
    a = Probe(s)
    a.parse()
    if file != original and file.name.startswith("part-"):
        file.unlink()
    if (len(a.calls), a.bad, a.unmatched) != (expected + children, bad, unpaired):
        raise RuntimeError("parse mismatch " + key)
    if alias:
        return {"key": key, "alias": alias, "hash": sha0, "calls": len(a.calls)}
    turns = (
        dict(
            db.execute(
                'select loc,model from harbor_qwen_steps where trace_id=? and actor in ("a","b")',
                (key,),
            )
        )
        if fmt == "replay"
        else {}
    )
    base = Counter(
        top=expected,
        nested=children,
        bad=bad,
        orphans=unpaired,
        orphanB=a.orphan_bytes,
        records=1,
    )
    counts = collections.defaultdict(Counter)
    last = None
    older = None
    last_paths = {}
    for row, arg, actor in zip(a.calls, a.inputs, a.actors, strict=True):
        (
            seq,
            loc,
            _step,
            _slot,
            parent,
            name,
            kind,
            action,
            _handle,
            ab,
            rl,
            rb,
            st,
            _ms,
            _stop,
            _diag,
            _ref,
        ) = row
        label = model(turns.get(loc) or actor or mid)
        m = counts[label]
        if parent:
            m["nested"] += 1
            m["nestedError"] += int(st == "error")
            continue
        m["top"] += 1
        tool = name.lower()
        if kind == "codemode":
            m["cmArgB"] += ab or 0
            m["cmResultB"] += rb or 0
        m["cm"] += int(kind == "codemode")
        m["argKnown"] += int(ab != None)
        m["args"] += ab or 0
        m["resultKnown"] += int(rb != None)
        m["results"] += rb or 0
        m["statusKnown"] += int(st in ("error", "ok"))
        m["errors"] += int(st == "error")
        if rb != None and rb >= 8192:
            m["large"] += 1
            m["largeB"] += rb
        d = unpack(arg)
        out = a.outputs.get(seq)
        ob = byte(text(out)) if out is not None else None
        if ob is not None:
            if len(ob) != rb:
                raise RuntimeError("output bytes")
            m["body"] += 1
            m["bodyB"] += rb
        cmd = next(
            (
                d[k]
                for k in (
                    "command",
                    "cmd",
                    "CommandLine",
                    "command_line",
                    "commandLine",
                    "script",
                )
                if isinstance(d.get(k), str)
            ),
            arg if kind == "shell" and isinstance(arg, str) and not d else "",
        )
        if kind != "shell" and tool not in ("command_execution", "terminal_command"):
            cmd = ""
        if cmd:
            m["shellText"] += 1
        if success and cmd:
            m["winShell"] += 1
        if cmd and st == "ok":
            m["okShell"] += 1
        # Count only explicit pipe stages, not arbitrary keywords in prose.
        ops = set(STAGES.findall(cmd))
        if ops:
            m["pipes"] += 1
            m["winPipes"] += success
            m["okPipes"] += st == "ok"
            for g in {GROUPS[op] for op in ops}:
                m["op_" + g] += 1
                m["good_" + g] += success
        if cmd and "{" not in cmd and "\n" not in cmd and cmd.count("|") == 1 and ops:
            m["simplePipe"] += 1
            m["simpleWin"] += success
        if tool == "write_stdin":
            m["stdin"] += 1
            if action == "poll":
                m["poll"] += 1
                if ob is not None and STILL.search(ob):
                    m["quiet"] += 1
        if tool in (
            "wait",
            "poll",
            "waitfor",
            "wait_agent",
            "taskoutput",
            "swarm_wait",
            "read_background_output",
            "agent_output",
            "get_process_output",
            "bash_output",
            "job_output",
        ):
            m["waitLike"] += 1
            if (
                last is not None
                and last["tool"] == tool
                and last["rl"] is not None
                and last["rl"] < loc
                and label == last["label"]
            ):
                m["waitNext"] += 1
                if ob and ob == last["ob"]:
                    m["waitSame"] += 1
        if tool in (
            "read",
            "read_file",
            "readfile",
            "grep",
            "grep_search",
            "search_files",
            "glob",
            "list_directory",
            "ls",
            "list_files",
            "search_file_content",
        ):
            m["readLike"] += 1
            if (
                last
                and last["tool"] == tool
                and loc == last["loc"]
                and label == last["label"]
            ):
                m["coReads"] += 1
        keys = {
            k: v
            for k, v in d.items()
            if k.lower() in PATHKEYS and isinstance(v, str) and len(v) >= 12
        }
        if keys:
            m["pathInput"] += 1
        for k, v in keys.items():
            cost = len(byte(dump(v)))
            m["pathFields"] += 1
            m["pathBytes"] += cost
            if (
                last
                and last["rl"] is not None
                and last["rl"] < loc
                and last["label"] == label
                and tool == last["tool"]
                and last["keys"].get(k) == v
            ):
                m["adjPath"] += 1
                m["adjPathBytes"] += max(0, cost - 4)
            if last_paths.get((tool, k)) == v:
                m["pathRepeat"] += 1
                m["pathPotential"] += max(0, cost - 4)
            last_paths[tool, k] = v
        if ob:
            ex.runs(m, ob)
        header = ex.EXIT.match(ob) if ob and st == "returned" else None
        if header:
            m["exitKnown"] += 1
        verdict = st if not header else ("error" if int(header[1]) else "ok")
        same = last and last["tool"] == tool
        canon = dump(d) if d else text(arg) if arg is not None else None
        if same and canon is not None and last["canon"] is not None:
            m["sameToolPair"] += 1
            if canon == last["canon"]:
                m["argRepeat"] += 1
                m["argRepeatBytes"] += ab or 0
        if (
            last
            and last["rl"] is not None
            and last["rl"] < loc
            and last["label"] == label
        ):
            m["ordered"] += 1
            if (
                same
                and header
                and last["header"]
                and last["verdict"] == "error"
                and canon
                and last["canon"]
                and canon != last["canon"]
            ):
                m["exitChanged"] += 1
                m["exitRecovered"] += verdict == "ok"
            if (
                same
                and ab
                and canon
                and last["canon"]
                and canon != last["canon"]
                and ab >= 128
            ):
                old = byte(text(last["arg"]))
                new = byte(text(arg))
                saved = ex.delta(old, new, edges)
                m["editN"] += 1
                m["editB"] += len(new)
                m["editWin"] += saved > 0
                m["editSaved"] += max(0, saved)
            if last["ob"] and len(last["ob"]) > 1024:
                ex.followup(
                    m,
                    last["ob"],
                    ex.query(tool, d, cmd),
                    older["ob"]
                    if older
                    and older["label"] == label
                    and older["tool"] == last["tool"]
                    else None,
                    last["origin"],
                )
            if (
                same
                and st in ("ok", "error")
                and last["state"] == "error"
                and canon
                and last["canon"]
                and canon != last["canon"]
            ):
                m["changedAfterError"] += 1
                if st == "ok":
                    m["corrected"] += 1
                    if cmd and last["cmd"]:
                        old_words = last["cmd"].split()
                        new_words = cmd.split()
                        if (
                            old_words
                            and new_words
                            and old_words[0] == new_words[0]
                            and old_words != new_words
                        ):
                            pre, suf = edges(old_words, new_words)
                            if max(len(old_words), len(new_words)) - pre - suf <= 1:
                                m["oneWord"] += 1
                                if any(
                                    z.startswith("-")
                                    for z in [
                                        *old_words[pre : len(old_words) - suf],
                                        *new_words[pre : len(new_words) - suf],
                                    ]
                                ):
                                    m["oneFlag"] += 1
                    old = last["d"]
                    fields = set(old) | set(d)
                    diff = [
                        k
                        for k in fields
                        if k not in old or k not in d or old[k] != d[k]
                    ]
                    if len(diff) == 1:
                        m["oneField"] += 1
                        f = diff[0].lower()
                        m[
                            "fix_"
                            + (
                                "command"
                                if f in ("command", "cmd", "commandline")
                                else "path"
                                if f in PATHKEYS
                                else "code"
                                if f in ("code", "script")
                                else "other"
                            )
                        ] += 1
                        if len(fields) > 1 and any(
                            k not in diff and d[k] not in ("", None, False) for k in d
                        ):
                            m["shared"] += 1
                    if (
                        last["cmd"]
                        and cmd
                        and cmd != last["cmd"]
                        and cmd.split()
                        and last["cmd"].split()
                        and cmd.split()[0] == last["cmd"].split()[0]
                    ):
                        m["sameBin"] += 1
            if last["rb"] is not None:
                large = last["rb"] >= 8192
                pre = "big" if large else "small"
                m[pre + "Next"] += 1
                if set(keys.values()) & set(last["keys"].values()):
                    m[pre + "PathAgain"] += 1
                filter_action = (
                    tool
                    in (
                        "grep",
                        "grep_search",
                        "search_file_content",
                        "search_files",
                        "ripgrep",
                    )
                    or bool(FILTER.search(cmd))
                    or (
                        tool in ("read", "read_file", "readfile")
                        and any(
                            k in d
                            for k in (
                                "limit",
                                "offset",
                                "start_line",
                                "end_line",
                                "startLine",
                                "endLine",
                            )
                        )
                    )
                )
                if filter_action:
                    m[pre + "Filter"] += 1
                    if set(keys.values()) & set(last["keys"].values()):
                        m[pre + "SamePath"] += 1
                    if (
                        cmd
                        and last["cmd"]
                        and cmd.startswith(last["cmd"].rstrip() + " |")
                        and len(last["cmd"].strip()) >= 4
                    ):
                        m[pre + "PipeExtension"] += 1
                if same and ob is not None and last["ob"] is not None:
                    m["nearResults"] += 1
                    b = last["ob"]
                    if ob == b and len(b) >= 128:
                        m["exactOutput"] += 1
                        m["exactBytes"] += len(b)
                    if len(ob) >= 128:
                        # Reversible prefix/suffix delta, charge exact ASCII header and payload.
                        m["codecN"] += 1
                        m["codecBytes"] += len(ob)
                        p, t = edges(b, ob)
                        data = ob[p : len(ob) - t]
                        header = f"@d {p} {t} {len(data)}\n".encode()
                        if len(header) + len(data) < len(ob):
                            if b[:p] + data + b[len(b) - t :] != ob:
                                raise RuntimeError("delta")
                            m["codecWins"] += 1
                            m["codecDelta"] += len(ob) - len(data) - len(header)
            if (
                action == "poll"
                and last["action"] == "poll"
                and d.get("session_id") is not None
                and d.get("session_id") == last["d"].get("session_id")
            ):
                m["pollPairs"] += 1
                if last["ob"] and ob and STILL.search(ob) and STILL.search(last["ob"]):
                    m["quietPairs"] += 1
        older = last
        last = {
            "origin": "S"
            if kind == "shell"
            else "R"
            if tool in ("read", "read_file", "readfile")
            else "X",
            "loc": loc,
            "arg": arg,
            "header": bool(header),
            "verdict": verdict,
            "tool": tool,
            "rl": rl,
            "rb": rb,
            "state": st,
            "d": d,
            "canon": canon,
            "cmd": cmd,
            "action": action,
            "ob": ob,
            "label": label,
            "keys": keys,
        }
    if sum(m["top"] for m in counts.values()) != expected:
        raise RuntimeError("top")
    base["steps"] = steps
    base.pop("top")
    base.pop("nested")
    return {
        "key": key,
        "source": source,
        "fmt": fmt,
        "tier": tier,
        "harness": harness,
        "model": model(mid),
        "hash": sha0,
        "success": success,
        "base": base,
        "counts": counts,
    }


def hashfile(p):
    with p.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def edges(a, b):
    if a == b:
        return len(b), 0
    l = min(len(a), len(b))
    lo, hi = 0, l
    while lo < hi:
        j = (lo + hi + 1) // 2
        if a[:j] == b[:j]:
            lo = j
        else:
            hi = j - 1
    p = lo
    lo, hi = 0, l - p
    while lo < hi:
        j = (lo + hi + 1) // 2
        if a[-j:] == b[-j:]:
            lo = j
        else:
            hi = j - 1
    return p, lo


GROUPS = {
    k: g
    for g, words in {
        "filter": "grep rg awk sed cut",
        "slice": "head tail",
        "reduce": "sort uniq wc",
        "struct": "jq yq",
        "diff": "diff comm",
        "record": "tee",
    }.items()
    for k in words.split()
}
STAGES = re.compile(r"(?<!\|)\|\s*(" + "|".join(GROUPS) + r")(?=\s|$)")
FILTER = re.compile(r"(?:^|[\s;|&])(?:rg|grep|head|tail|sed|cut|awk|jq)(?=\s|$)")
STILL = re.compile(
    rb"Process running with session ID [^\n]+\n(?:Original token count: [^\n]*\n)?Output:\s*$",
    re.IGNORECASE,
)
PATHKEYS = {
    "file_path",
    "file",
    "path",
    "filepath",
    "absolutepath",
    "cwd",
    "workdir",
    "working_directory",
    "directory",
    "targetfile",
}


def main():
    os.umask(0o077)
    with dbopen() as db0:
        rows = db0.execute("""select id,source,format,path,tier,selector,harness,model,bytes,content_hash,
  (select count(*) from calls where trace_id=t.id and parent is null),(select count(*) from calls where trace_id=t.id and parent is not null),bad_rows,unpaired,n_steps,alias_of,
  case when outcome='worked' or (tier='trial' and reward=1) then 1 else 0 end from traces t order by bytes desc,id""").fetchall()
    with (
        multiprocessing.get_context("fork").Pool(4, initializer=init) as pool,
        (root / "features.tmp").open("w") as f,
    ):
        for i, x in enumerate(pool.imap_unordered(replay, rows, chunksize=3), 1):
            print(dump(x), file=f)
            if i % 1000 == 0:
                print(i, flush=True)
    (root / "features.tmp").replace(root / "features")


if __name__ == "__main__":
    main()
