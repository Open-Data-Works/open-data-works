"""Re-run after the 2026 backfill (2026-12-03): append the re-run's rows to evidence.csv and
excluded.csv, and write rerun_recheck.csv. The 2,041 first-pass rows of evidence.csv and every
first-pass line of excluded.csv pass through byte for byte (one first-pass privacy fix was made by
hand in the same commit; see README, "Re-run").

    REDACT_FILE=names.txt EXPORT_DIR=dir python3 -I rerun_build.py

Inputs:
  rerun_triage.csv         (this folder) every new hit of candidates.sql: rule / repeat / keep /
                           drop, the route, the reason, and the matter (sheet item) it belongs to.
  rerun_reader_calls.json  (this folder) the hand read of each matter, same fields as
                           reader_calls.json, keyed by agenda_item_id.
  EXPORT_DIR               read-only exports, kept outside the repo because titles can name
                           private people:
                             new_cands.json  candidates.sql columns for every new hit
                             ver.json        verify_snapshots.py on the stored answers (sha256 vs
                                             source_snapshots, item found, title word for word,
                                             the item's record text, Legistar tally)
                             det.json        D1: per snapshot its source_url, fetched_at and the
                                             meeting's detail_url; per item its roll-call yes/no
                             live/fetch.json, live/sample.json   check-fetch.mjs's live re-fetch of
                                             the seeded sample and {url: [row ids]} (optional)
  REDACT_FILE              names of private persons found in the new rows, one per line, kept
                           outside the repo; each is replaced, as a whole word, by "[name removed]".

A row is written only when its stored answer re-hashed to source_snapshots.sha256 and the item was
found in it with its title word for word, the reader kept it, its vendor is not a private
individual, and (change orders) the title's own figures pass build.py's 25% / $50,000 test. Every
copied field (vendor, amount, justification) must be found word for word in the item's record, or
it is blanked. Read-only: no D1 writes, no LLM calls.
"""
import csv, hashlib, html, io, json, os, re, sys
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
if not os.environ.get("REDACT_FILE") or not os.environ.get("EXPORT_DIR"):
    sys.exit("set REDACT_FILE (names list, outside the repo) and EXPORT_DIR")
X = os.environ["EXPORT_DIR"]
NAMES = sorted({l.strip() for l in open(os.environ["REDACT_FILE"]) if l.strip() and not l.startswith("#")},
               key=len, reverse=True)
FIRST_PASS_ROWS = 2041
FIRST_PASS_EXCLUDED_LINES = 3153  # header + 3,152 first-pass lines

# build.py's change-order size test (from classify.py) and text helpers
_src = open(os.path.join(HERE, "classify.py")).read()
_ns = {"re": re}
exec(_src[_src.index("def change_order"):_src.index("def classify")], _ns)
change_order = _ns["change_order"]


def scrub(s):  # build.py
    s = re.sub(r"[\w.+-]+@[\w-]+\.[\w.]+", "[email]", s)
    return re.sub(r"\(?\b\d{3}\)?[-. ]\d{3}[-. ]\d{4}\b", "[phone]", s)


def squash(s):  # build.py
    return re.sub(r"\s+", " ", s or "").strip()


def redact(s):
    for n in NAMES:
        s = re.sub(r"(?<![A-Za-z])" + re.escape(n) + r"(?![A-Za-z])", "[name removed]", s)
    return s


def norm(s):  # recheck.py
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


cands = {int(c["id"]): c for c in json.load(open(os.path.join(X, "new_cands.json")))}
ver = {int(k): v for k, v in json.load(open(os.path.join(X, "ver.json"))).items()}
det = json.load(open(os.path.join(X, "det.json")))
snaps, votes = det["snaps"], det["votes"]
calls = {o["agenda_item_id"]: o for o in json.load(open(os.path.join(HERE, "rerun_reader_calls.json")))}
tri = list(csv.DictReader(open(os.path.join(HERE, "rerun_triage.csv"))))
members = defaultdict(list)
for t in tri:
    if t["matter_item_id"]:
        members[int(t["matter_item_id"])].append(int(t["agenda_item_id"]))


def confirmed(i):
    v = ver.get(i) or {}
    return str(v.get("sha_ok")) == "True" and str(v.get("item_found")) == "True" and v.get("quote_check") == "exact"


def vote(i):
    v = votes.get(str(i))
    if v:
        y, n, t = v.split("-")
        if int(t):
            return f"{y}-{n}"
    t = (ver.get(i) or {}).get("tally")
    return t if t and re.fullmatch(r"\d+-\d+", str(t)) else ""


rows, excluded, stats = [], [], Counter()
for i, o in sorted(calls.items()):
    c = cands[i]
    if not confirmed(i):
        stats["stored_answer_not_confirmed"] += 1
        excluded.append((c, "stored_answer_not_confirmed", o["route"]))
        continue
    if not o["keep"]:
        excluded.append((c, "reader_drop: " + (o["why"] or "dropped").strip().lower()[:60], o["route"]))
        continue
    if (o["vendor"] or "").strip() == "[individual]":
        stats["individual_vendor"] += 1
        excluded.append((c, "private_individual_vendor", o["route"]))
        continue
    co = None
    if o["route"] == "change_order":
        co = change_order(c["title"])
        if not co or co[2] < 0.25 or co[0] < 50000:
            stats["change_order_not_substantial"] += 1
            excluded.append((c, "change_order_under_25pct_or_unstated", "change_order"))
            continue
    rec = squash(ver[i]["record"])
    checks, vals = {}, {}
    for f in ("vendor", "amount", "justification"):
        v = squash(o[f])
        checks[f] = "" if not v else ("exact" if v in rec else "dropped_not_verbatim")
        vals[f] = v if checks[f] == "exact" else ""
    rows.append((c, o, co, checks, vals))

# live re-fetch of the seeded sample (optional input)
live = {}
lf = os.path.join(X, "live", "fetch.json")
if os.path.exists(lf):
    for f in json.load(open(lf)):
        live[f["url"]] = f

rows.sort(key=lambda t: (t[0]["state"], t[0]["gov"], t[0]["d"] or "", int(t[0]["id"])))
fields = ["row_id", "state", "government", "population", "gov_id", "platform", "route",
          "vendor", "amount_stated", "justification_stated", "subject", "date", "body", "outcome",
          "vote", "co_increase", "co_prior", "co_share", "meeting_dates", "evidence",
          "source_file", "quote", "snapshot_row", "snapshot_sha256", "snapshot_fetched_at",
          "quote_check", "field_check", "agenda_item_ids"]
ev_path = os.path.join(HERE, "evidence.csv")
old = open(ev_path, newline="").read().split("\r\n")
# keep the header and the first-pass rows exactly; any earlier run's appended rows are rebuilt
first = []
for line in old:
    first.append(line)
    if line.startswith(f"nb-{FIRST_PASS_ROWS:04d},"):
        break
assert first[0].startswith("row_id,") and len(first) >= FIRST_PASS_ROWS + 1, "first-pass rows not found"
buf = io.StringIO()
w = csv.DictWriter(buf, fieldnames=fields)
by_src = defaultdict(list)
for n, (c, o, co, checks, vals) in enumerate(rows, FIRST_PASS_ROWS + 1):
    i = int(c["id"])
    ids = members.get(i) or [i]
    s = snaps[str(c["snapshot_id"])]
    rid = f"nb-{n:04d}"
    by_src[s["source_url"]].append((rid, c["title"], c["snap_sha"]))
    w.writerow({
        "row_id": rid, "state": c["state"], "government": c["gov"],
        "population": c["pop"], "gov_id": c["gid"], "platform": c["platform"],
        "route": o["route"], "vendor": redact(vals["vendor"]), "amount_stated": vals["amount"],
        "justification_stated": redact(scrub(vals["justification"])),
        "subject": squash(o["subject"]), "date": c["d"], "body": c["body"],
        "outcome": c["outcome"] or "", "vote": vote(i),
        "co_increase": f"{co[0]:.2f}" if co else "", "co_prior": f"{co[1]:.2f}" if co else "",
        "co_share": f"{co[2]:.2f}" if co else "",
        "meeting_dates": " ".join(sorted({cands[j]["d"] for j in ids if cands[j]["d"]})),
        "evidence": s["detail_url"], "source_file": s["source_url"],
        "quote": redact(scrub(squash(c["title"])))[:600],
        "snapshot_row": c["snapshot_id"], "snapshot_sha256": c["snap_sha"],
        "snapshot_fetched_at": s["fetched_at"], "quote_check": ver[i]["quote_check"],
        "field_check": " ".join(f"{k}:{v}" for k, v in checks.items() if v),
        "agenda_item_ids": " ".join(str(j) for j in sorted(ids)),
    })
with open(ev_path, "w", newline="") as f:
    f.write("\r\n".join(first) + "\r\n")
    f.write(buf.getvalue())

# excluded.csv: first-pass lines unchanged, then the re-run's matters set aside
ex_path = os.path.join(HERE, "excluded.csv")
ex_old = open(ex_path, newline="").read().split("\r\n")[:FIRST_PASS_EXCLUDED_LINES]
buf = io.StringIO()
ew = csv.writer(buf)
for c, why, route in sorted(excluded, key=lambda t: int(t[0]["id"])):
    ew.writerow([c["state"], c["gov"], c["d"], c["platform"], route or "", why, c["id"]])
for t in tri:  # rule set-asides, one line per matter (its last item), as build.py writes them
    if t["decision"] == "rule" and t["matter_item_id"] == t["agenda_item_id"]:
        c = cands[int(t["agenda_item_id"])]
        ew.writerow([c["state"], c["gov"], c["d"], c["platform"], "", "rule: " + t["reason"], c["id"]])
with open(ex_path, "w", newline="") as f:
    f.write("\r\n".join(ex_old) + "\r\n" + buf.getvalue())

# rerun_recheck.csv: the seeded live sample against the unredacted titles
rc = []
for url, rs in sorted(by_src.items()):
    f = live.get(url)
    if not f:
        continue
    rec = {"source_file": url, "outcome": f["outcome"], "fetched_at": f.get("fetchedAt", ""),
           "rows": " ".join(r[0] for r in rs), "stored_sha256": rs[0][2], "live_sha256": "", "result": ""}
    if f["outcome"] == "fetched":
        body = open(os.path.join(X, "live", os.path.basename(f["file"])), "rb").read()
        rec["live_sha256"] = hashlib.sha256(body).hexdigest()
        if rec["live_sha256"] == rs[0][2]:
            rec["result"] = "same_bytes"
        else:
            text = body.decode("utf-8", "replace")
            try:
                text = " ".join(strings(json.loads(text)))
            except ValueError:
                pass
            t = norm(text)
            rec["result"] = "quote_found" if all(norm(q) in t for _, q, _ in rs) else "quote_missing"
    else:
        rec["result"] = f["outcome"]
    rc.append(rec)
if rc:
    with open(os.path.join(HERE, "rerun_recheck.csv"), "w", newline="") as fh:
        cw = csv.DictWriter(fh, fieldnames=list(rc[0]))
        cw.writeheader()
        cw.writerows(rc)
print(len(rows), "new rows;", dict(stats), "; live:", dict(Counter(r["result"] for r in rc)))
