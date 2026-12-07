"""Live re-check of the re-run's kept items (check-fetch.mjs output), recheck.py's logic.

  FETCH_DIR=... SNAP_DIR=... python3 -I rerun_recheck.py   -> rerun_recheck.csv

The URLs are every source file of the new evidence rows (5 webapi.legistar.com answers, the
<= 10 the chief allowed while a roll-call pass shares that host; 5 CivicClerk answers, <= 30), in
a random.seed(20261203) order, fetched at >= 5 s per host with robots.txt read first. A file is
`same_bytes` when the live answer hashes to the stored sha256, `quote_found` when the bytes differ
but every kept item's title (read from the stored answer) is in the live text, else `quote_missing`.
"""
import csv, hashlib, html, json, os, re
from collections import Counter, defaultdict
from pathlib import Path

HERE = Path(__file__).parent
D, SNAP = os.environ["FETCH_DIR"], os.environ["SNAP_DIR"]


def norm(s):
    s = html.unescape(s or "")
    s = re.sub(r"<[^>]+>", " ", s)
    return re.sub(r"[^a-z0-9$.]+", " ", s.lower()).strip()


def strings(o):
    if isinstance(o, dict):
        for v in o.values():
            yield from strings(v)
    elif isinstance(o, list):
        for v in o:
            yield from strings(v)
    elif isinstance(o, str):
        yield o


def walk(o):
    if isinstance(o, dict):
        yield o
        for v in o.values():
            yield from walk(v)
    elif isinstance(o, list):
        for v in o:
            yield from walk(v)


by_src = defaultdict(list)
for c in json.load(open(HERE / "rerun_kept_d1.json")):
    parsed = json.loads(open(f"{SNAP}/{c['snapshot_id']}.body", encoding="utf-8").read())
    if c["platform"] == "legistar":
        title = next(x for x in parsed if str(x.get("EventItemId")) == c["vi"])["EventItemTitle"]
    else:
        title = next(x for x in walk(parsed) if str(x.get("id")) == c["vi"] and "agendaObjectItemName" in x)[
            "agendaObjectItemName"]
    by_src[c["snap_url"]].append((c["id"], title, c["snap_sha"]))
out = []
for f in json.load(open(f"{D}/fetch.json")):
    rows = by_src.get(f["url"], [])
    rec = {"source_file": f["url"], "outcome": f["outcome"], "fetched_at": f.get("fetchedAt", ""),
           "live_sha256": "", "stored_sha256": rows[0][2] if rows else "",
           "agenda_item_ids": " ".join(str(r[0]) for r in rows), "check": f["outcome"]}
    if f["outcome"] == "fetched":
        raw = open(f"{D}/{f['file']}", "rb").read()
        rec["live_sha256"] = hashlib.sha256(raw).hexdigest()
        text = raw.decode("utf-8", "replace")
        try:
            text = " ".join(strings(json.loads(text)))
        except ValueError:
            pass
        nt = norm(text)
        if rec["live_sha256"] == rec["stored_sha256"]:
            rec["check"] = "same_bytes"
        elif rows and all(norm(r[1]) in nt for r in rows):
            rec["check"] = "quote_found"
        else:
            rec["check"] = "quote_missing"
    out.append(rec)
with open(HERE / "rerun_recheck.csv", "w", newline="") as fh:
    w = csv.DictWriter(fh, fieldnames=list(out[0]))
    w.writeheader()
    w.writerows(out)
print(Counter(r["check"] for r in out))
