"""Compare live re-fetches (check-fetch.mjs output) with the evidence rows.

  python3 recheck.py CANDS_JSON FETCH_DIR [FETCH_DIR ...]   -> recheck.csv
A source file is `same_bytes` when the live answer hashes to the stored snapshot's sha256,
`quote_found` when the bytes differ (CivicClerk answers carry fresh signed links and counters) but
every evidence quote taken from that file is still in the live text word for word, and
`quote_missing` otherwise. Only source files of evidence rows are reported.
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

cands = {c["id"]: c for c in json.load(open(sys.argv[1]))}
fetched = {}
for d in sys.argv[2:]:
    for f in json.load(open(f"{d}/fetch.json")):
        f["dir"] = d
        fetched[f["url"]] = f
by_src = defaultdict(list)
for r in csv.DictReader(open("evidence.csv")):
    by_src[r["source_file"]].append((r["row_id"], r["quote"], r["snapshot_sha256"]))
out = []
for url, rows in sorted(by_src.items()):
    f = fetched.get(url)
    if not f:
        continue
    rec = {"source_file": url, "outcome": f["outcome"], "fetched_at": f.get("fetchedAt", ""),
           "rows": " ".join(r[0] for r in rows), "stored_sha256": rows[0][2], "live_sha256": "",
           "result": ""}
    if f["outcome"] == "fetched":
        body = open(f"{f['dir']}/{f['file']}", "rb").read()
        rec["live_sha256"] = hashlib.sha256(body).hexdigest()
        if rec["live_sha256"] == rows[0][2]:
            rec["result"] = "same_bytes"
        else:
            text = body.decode("utf-8", "replace")
            try:
                text = " ".join(strings(json.loads(text)))
            except ValueError:
                pass
            t = norm(text)
            rec["result"] = "quote_found" if all(norm(q) in t for _, q, _ in rows) else "quote_missing"
    else:
        rec["result"] = f["outcome"]
    out.append(rec)
with open("recheck.csv", "w", newline="") as fh:
    w = csv.DictWriter(fh, fieldnames=list(out[0]))
    w.writeheader()
    w.writerows(out)
print(Counter(r["result"] for r in out), "files", len(out),
      "rows", sum(len(r["rows"].split()) for r in out))
