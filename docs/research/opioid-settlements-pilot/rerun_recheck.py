"""Live re-check of the re-run's new evidence rows (check-fetch.mjs output), recheck.py's logic.

  python3 -I rerun_recheck.py sample                      -> prints the URLs to fetch
  FETCH_DIR=... python3 -I rerun_recheck.py               -> rerun_recheck.csv

The sample: the source files of the new rows (os-0247 on), one list per platform group, each
shuffled with random.seed(20261203), taken in that order while the GETs, each new host's
robots.txt included, stay within the caps: 10 to webapi.legistar.com (shared with a running
roll-call pass) and 30 to CivicClerk and eScribe hosts together. They are fetched
with projects/gap-map/scripts/check-fetch.mjs --min-delay-ms 5000 (robots.txt read first, walls
recorded). A file is `same_bytes` when the live answer hashes to the stored sha256,
`quote_found` when the bytes differ (CivicClerk answers carry the request time) but every new
row's quote taken from that file is in the live text, else `quote_missing`. Quotes with a name
removed are compared up to the first removal.
"""
import csv, hashlib, html, json, os, random, re, sys
from collections import Counter, defaultdict
from pathlib import Path

HERE = Path(__file__).parent
LEGISTAR_CAP, OTHER_CAP = 10, 30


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


rows = [r for r in csv.DictReader(open(HERE / "evidence.csv")) if int(r["row_id"][3:]) >= 247]
by_src = defaultdict(list)
for r in rows:
    by_src[r["source_file"]].append(r)


def sample():
    leg = sorted({r["source_file"] for r in rows if r["platform"] == "legistar"})
    other = sorted({r["source_file"] for r in rows if r["platform"] != "legistar"})
    rnd = random.Random(20261203)
    rnd.shuffle(leg)
    rnd.shuffle(other)
    return take(leg, LEGISTAR_CAP), take(other, OTHER_CAP), len(leg), len(other)


def take(urls, cap):
    """URLs in order while data GETs + one robots.txt per new host stay within cap."""
    got, hosts = [], set()
    for u in urls:
        h = u.split("/")[2]
        if len(got) + 1 + len(hosts | {h}) > cap:
            break
        got.append(u)
        hosts.add(h)
    return got


if len(sys.argv) > 1 and sys.argv[1] == "sample":
    leg, other, nl, no = sample()
    sys.stderr.write(f"legistar {len(leg)} of {nl}; civicclerk/escribe {len(other)} of {no}\n")
    print("\n".join(leg + other))
    sys.exit(0)

D = os.environ["FETCH_DIR"]
out = []
for f in json.load(open(f"{D}/fetch.json")):
    rs = by_src.get(f["url"], [])
    rec = {"source_file": f["url"], "outcome": f["outcome"], "fetched_at": f.get("fetchedAt", ""),
           "live_sha256": "", "stored_sha256": rs[0]["snapshot_sha256"] if rs else "",
           "rows": " ".join(r["row_id"] for r in rs), "check": f["outcome"]}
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
        elif rs and all(norm(r["quote"].split("[name removed]")[0]) in nt for r in rs):
            rec["check"] = "quote_found"
        else:
            rec["check"] = "quote_missing"
    out.append(rec)
with open(HERE / "rerun_recheck.csv", "w", newline="") as fh:
    w = csv.DictWriter(fh, fieldnames=list(out[0]))
    w.writeheader()
    w.writerows(out)
print(Counter((r["source_file"].split("/")[2].split(".")[-3] if "legistar" in r["source_file"] else "other",
               r["check"]) for r in out))
