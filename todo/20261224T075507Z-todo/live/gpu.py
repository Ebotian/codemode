"""Use only the existing local worker. Never load, unload or restart a model."""

import hashlib
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from tasks import arms, build, cases, design, question, system

out = Path(sys.argv[1])
alias = "Qwen4-35B-A3B-Heretic-v3:Q4_K_XL"


def locate():
    for p in Path("/proc").glob("[0-9]*"):
        try:
            if (
                p.stat().st_uid != os.getuid()
                or (p / "comm").read_text().strip() != "llama-server"
            ):
                continue
            args = (p / "cmdline").read_bytes().decode().split("\0")
        except OSError:
            continue
        if alias not in args or "--device" not in args:
            continue

        def val(k, args=args):
            return args[args.index(k) + 1]

        if val("--host") != "127.0.0.1":
            continue
        device = val("--device")
        exe = (p / "exe").resolve()
        line = next(
            l
            for l in subprocess.check_output(
                [exe, "--list-devices"], stderr=subprocess.STDOUT, text=True
            ).splitlines()
            if l.strip().startswith(device + ":")
        )
        if "W6800" not in line or int(val("--n-gpu-layers")) <= 0:
            continue
        return (
            p,
            int(val("--port")),
            {
                "device": line.strip(),
                "exe": str(exe),
                "options": {
                    k: val(k)
                    for k in [
                        "--n-gpu-layers",
                        "--override-tensor",
                        "--spec-type",
                        "--spec-draft-n-max",
                        "--cache-type-k",
                        "--cache-type-v",
                    ]
                },
            },
        )
    raise RuntimeError("No running W6800 Qwen4 worker")


proc, port, meta = locate()


class Local(HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise ValueError("redirect")


client = build_opener(ProxyHandler({}), Local())


def api(path, **data):
    return client.open(
        Request(
            f"http://127.0.0.1:{port}/" + path,
            data=json.dumps(data).encode() if data else None,
            headers={"Content-Type": "application/json"},
        ),
        timeout=90,
    )


def get(path, **data):
    with api(path, **data) as r:
        return json.load(r)


def compute():
    for f in (proc / "fdinfo").iterdir():
        try:
            s = f.read_text()
        except FileNotFoundError:
            continue
        if re.search(r"drm-pdev:\s+0000:03:00.0\s", s) and "drm-engine-compute:" in s:
            return int(re.search(r"drm-engine-compute:\s+(\d+) ns", s)[1])
    raise ValueError("missing W6800 compute counter")


def run(ids, cache, cap):
    for _ in range(120):
        if not get("slots")[0]["is_processing"]:
            break
        time.sleep(1)
    else:
        raise RuntimeError("busy")
    start = compute()
    t = time.perf_counter_ns()

    def ms():
        return round((time.perf_counter_ns() - t) / 1e6, 3)

    events = []
    final = None
    with api(
        "completion",
        prompt=ids,
        cache_prompt=cache,
        stream=True,
        return_tokens=True,
        timings_per_token=True,
        n_predict=cap,
        temperature=0,
        seed=317,
    ) as r:
        for line in r:
            if not line.startswith(b"data: {"):
                continue
            at = ms()
            x = json.loads(line[6:])
            if x.get("stop"):
                final = x
                break
            events.append([at, x["tokens"], x["content"], x["timings"]["predicted_ms"]])
    if not final:
        raise RuntimeError("incomplete")
    return {
        "total_ms": ms(),
        "compute_ns": compute() - start,
        "events": events,
        "stop": final["stop_type"],
        "timings": final["timings"],
        "evaluated": final["tokens_evaluated"],
        "text": "".join(x[2] for x in events) + final.get("content", ""),
    }


props = get("props")
if props["model_alias"] != alias or props["total_slots"] != 1:
    raise ValueError("unexpected worker")
meta.update(
    {k: props[k] for k in ("build_info", "model_alias", "model_path", "total_slots")}
)
meta.update(
    pid=int(proc.name),
    pci="0000:03:00.0",
    template_sha256=hashlib.sha256(props["chat_template"].encode()).hexdigest(),
    files={
        f.name: hashlib.sha256(f.read_bytes()).hexdigest()
        for f in Path(".").glob("*.py")
    },
)


def rendered(body, task=question):
    messages = [
        {"role": r, "content": c}
        for r, c in zip(
            ("system", "user", "assistant", "tool"),
            (system, task, "List failures.", body),
        )
    ]
    prompt = get(
        "apply-template",
        messages=messages,
        chat_template_kwargs={"enable_thinking": False},
    )["prompt"]
    ids = get("tokenize", content=prompt, add_special=True, parse_special=True)[
        "tokens"
    ]
    return {"body": body, "prompt": prompt, "ids": ids}


if __name__ == "__main__":
    inputs = {c: {a: rendered(b) for a, b in build(c)[0].items()} for c in cases}
    cols = zip(*(v[a]["ids"] for v in inputs.values() for a in arms))
    n = next(i for i, z in enumerate(cols) if len(set(z)) > 1)
    meta["prefix"] = n
    for name, v in (("meta", meta), ("inputs", inputs)):
        (out / (name + ".json")).write_text(json.dumps(v, ensure_ascii=False, indent=1))
    print(meta["device"], alias, "prefix", n, flush=True)
    with (out / "events.jsonl").open("x") as f:
        for idx, (rep, c, mode, a) in enumerate(design()):
            ids = inputs[c][a]["ids"]
            prime = run(ids[:n], False, 1) if mode == "warm" else None
            r = run(ids, mode == "warm", 32)
            row = dict(rep=rep, case=c, mode=mode, arm=a, prime=prime, **r)
            print(json.dumps(row, ensure_ascii=False), file=f, flush=True)
            if idx % 12 == 0:
                print(
                    idx, c, a, mode, r["timings"]["cache_n"], r["text"][:60], flush=True
                )
