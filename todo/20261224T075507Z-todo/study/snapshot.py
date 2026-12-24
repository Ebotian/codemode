"""Private short-lived snapshot. Does not modify the shared catalog."""

import os
import sqlite3
import sys
from pathlib import Path

os.umask(0o077)
sys.path.insert(0, str(Path.home() / "Documents/traces/local"))
import catalog as cat

folder = Path(sys.argv[1])
folder.mkdir(mode=0o700, exist_ok=False)
with cat.sqlread(cat.DB) as src, sqlite3.connect(folder / "index.db") as dst:
    src.backup(dst)
cat.DB = folder / "index.db"
cat.refresh = lambda: None
cat.update()
with cat.sqlread(cat.DB) as db:
    for i, p, f, n, h in db.execute(
        "select id,path,format,bytes,content_hash from traces where source in ('codex','harbor-pi','agy','pi','kimi')"
    ):
        # Prefix growth is handled by the scanner. Only volatile rewrites need copying.
        if f == "agy":
            x = (cat.HOME / p).open("rb").read(n)
            if cat.hashlib.sha256(x).hexdigest() == h:
                (folder / i).write_bytes(x)
    print(
        db.execute(
            "select count(*),sum(top_calls),sum(nested_calls),count(distinct model),count(distinct harness) from sessions"
        ).fetchone()
    )
