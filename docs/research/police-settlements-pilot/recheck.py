"""Compare live re-fetches (check-fetch.mjs output) with the evidence rows.

  python3 recheck.py FETCH_DIR CANDS_JSON  -> recheck.csv (one row per re-fetched source_file)
Every agenda item of every evidence row is checked, including the extra items of a grouped
decision (an Oklahoma County case taken up at two meetings), whose source file is not the row's.
Every live answer comes from webapi.legistar.com (24 requests at >= 5 s, the cap the chief set
while a backfill uses that host). A row is `same_bytes` when the live answer hashes to the stored snapshot's sha256, `quote_found`
when the bytes differ but every quote taken
from that file is still in the live text, and `quote_missing` otherwise.
"""
import csv, hashlib, html, json, re, sys
from collections import Counter, defaultdict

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

d = sys.argv[1]
fetched = {f["url"]: f for f in json.load(open(f"{d}/fetch.json"))}
cands = {c["id"]: c for c in json.load(open(sys.argv[2]))}
by_src = defaultdict(list)   # source file -> [(row_id, item title, stored sha256)]
for r in csv.DictReader(open("evidence.csv")):
    for i in r["agenda_item_ids"].split():
        c = cands[int(i)]
        by_src[c["snap_url"]].append((f"{r['row_id']}:{i}", c["title"], c["snap_sha"]))
out = []
for url, f in sorted(fetched.items()):
    rows = by_src.get(url, [])
    rec = {"source_file": url, "outcome": f["outcome"], "fetched_at": f.get("fetchedAt", ""),
           "live_sha256": "", "stored_sha256": rows[0][2] if rows else "",
           "items": " ".join(r[0] for r in rows), "check": f["outcome"]}
    if f["outcome"] == "fetched":
        raw = open(f"{d}/{f['file']}", "rb").read()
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
with open("recheck.csv", "w", newline="") as fh:
    w = csv.DictWriter(fh, fieldnames=list(out[0]))
    w.writeheader()
    w.writerows(out)
print(Counter(r["check"] for r in out))
for r in out:
    if r["check"] == "quote_missing":
        print(r["items"], r["source_file"])
