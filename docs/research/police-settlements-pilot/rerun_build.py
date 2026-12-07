"""Append the re-run's decisions (2026-12-03, after the 2026 agenda backfill) to evidence.csv.

  SNAP_DIR=... REDACT_FILE=... python3 -I rerun_build.py

The first pass's 34 rows (ps-0001..ps-0034) pass through byte for byte; this script never
rewrites them (their old names list is not kept). New rows take the next row ids.

Inputs: rerun_triage.csv (the hand decisions: kept items and their decision group),
rerun_kept_d1.json (D1 facts of the kept items: government, meeting, action, outcome, votes,
snapshot id and sha256; no titles), SNAP_DIR (the stored platform answers, read back through
GET /admin/agenda-items/snapshot/:id) and REDACT_FILE (one private person's name per line, kept
outside the repo). The quote is the item title read from the stored answer (HTML tags removed, as
D1 stores it; its length is checked against D1's), checked word for word in that answer and against
the snapshot's sha256 before names are removed. Fields are pulled with build.py's rules; the
department and where it is stated are hand-read (GROUPS).
"""
import csv, hashlib, html, io, json, os, re, sys
from collections import defaultdict
from pathlib import Path

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE))
from captions import redact_captions  # noqa: E402

SNAP = os.environ["SNAP_DIR"]
NAMES = sorted({n.strip() for n in open(os.environ["REDACT_FILE"]) if n.strip()}, key=len, reverse=True)

# group -> (department as stated, where it is stated, decision_stated override or None)
GROUPS = {
    "galveston-1": ("Galveston County Sheriff's Office", "title", None),
    "yonkers-2": ("Yonkers Police Department", "title", None),
    "yonkers-3": ("Yonkers Police Department", "title", None),
    "larimer-1": ("Larimer County Sheriff (a named party)", "title", None),
    "lakecharles-1": ("not named; the item says a police unit was in the accident",
                      "item description (same item)", None),
    "parker-1": ("not named; the ordinance cites the peace-officer indemnification statute, "
                 "C.R.S. 13-21-131", "item description (same item)", "judgment indemnified by ordinance"),
}

CLAIM_TYPES = [("excessive force", r"excessive force"), ("wrongful death", r"wrongful death"),
               ("false arrest", r"false arrest|wrongful arrest"), ("civil rights", r"civil rights|1983"),
               ("malicious prosecution", r"malicious prosecution")]
MONEY = re.compile(r"\$\s?([0-9][0-9,]*(?:\.[0-9]+)?)")
CASE_NO = re.compile(r"\b((?:CIV|CV)-\d{2,4}-\d+(?:-[A-Z]+)?|\d{1,2}-cv-[0-9A-Z-]*\d|"
                     r"(?:20)?\d{2}CV0?\d{4,6})", re.I)


def one_line(s):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", s or ""))).strip()


def norm(s):  # verify_snapshots.py
    s = html.unescape(s or "")
    s = re.sub(r"<[^>]+>", " ", s)
    return re.sub(r"[^a-z0-9$.]+", " ", s.lower()).strip()


def walk(o):
    if isinstance(o, dict):
        yield o
        for v in o.values():
            yield from walk(v)
    elif isinstance(o, list):
        for v in o:
            yield from walk(v)


def redact(s):
    # the listed names first, so a caption rule cannot swallow a case number next to a name
    for n in NAMES:
        s = re.sub(r"(?<![\w])" + re.escape(n) + r"(?![\w])", "[name removed]", s, flags=re.I)
    return redact_captions(s)


def vote_tally(votes):  # build.py
    if not votes:
        return ""
    vs = votes.split(",")
    yes, no = vs.count("yes"), vs.count("no")
    return f"{yes}-{no}" + (f" ({len(vs) - yes - no} absent or other)" if len(vs) - yes - no else "")


def agency_kind(dept):  # build.py
    if re.search(r"jail|criminal justice authority", dept, re.I):
        return "jail"
    if re.search(r"sheriff", dept, re.I):
        return "sheriff"
    return "police"


def decision_kind(text):  # build.py
    kinds = []
    if re.search(r"adverse judgment", text, re.I):
        kinds.append("judgment (appeal waived)")
    if re.search(r"settle", text, re.I):
        kinds.append("settlement")
    if re.search(r"stipulated judgment", text, re.I):
        kinds.append("stipulated judgment")
    if re.search(r"purchase of the judgment", text, re.I):
        kinds.append("judgment purchased by county treasurer")
    return "; ".join(kinds) or "payment in full satisfaction of claims"


meta = {r["id"]: r for r in json.load(open(HERE / "rerun_kept_d1.json"))}
groups = defaultdict(list)
for t in csv.DictReader(open(HERE / "rerun_triage.csv")):
    if t["decision"] == "keep":
        groups[t["category"]].append(int(t["agenda_item_id"]))

checks = {}
for i, c in meta.items():
    body = open(f"{SNAP}/{c['snapshot_id']}.body", "rb").read()
    parsed = json.loads(body)
    if c["platform"] == "legistar":
        it = next(x for x in parsed if str(x.get("EventItemId")) == c["vi"])
        title = it["EventItemTitle"]
    else:
        it = next(x for x in walk(parsed) if str(x.get("id")) == c["vi"] and "agendaObjectItemName" in x)
        title = one_line(it["agendaObjectItemName"])
    text = " ".join(str(v) for o in walk(parsed) for v in o.values() if isinstance(v, str))
    c["title"] = title
    sha_ok = hashlib.sha256(body).hexdigest() == c["snap_sha"]
    checks[i] = ("exact" if norm(title) in norm(text) and len(title) == c["title_len"] else "missing") \
        if sha_ok else "sha_mismatch"

old_text = open(HERE / "evidence.csv", newline="").read()
old_rows = list(csv.DictReader(io.StringIO(old_text)))
cols = list(old_rows[0])
start = max(int(r["row_id"].split("-")[1]) for r in old_rows)
rows = []
for key, ids in groups.items():
    items = sorted((meta[i] for i in ids), key=lambda c: (c["d"], c["id"]))
    passed = [c for c in items if c["outcome"] == "passed"]
    c = (passed or items)[-1]
    dept, src, dec = GROUPS[key]
    amount = ""
    for it in items:
        m = MONEY.search(one_line(it["title"]))
        if m:
            amount = m.group(1).replace(",", "")
    titles = " ".join(one_line(t["title"]) for t in items)
    case_m = next((m for t in items for m in [CASE_NO.search(one_line(t["title"]))] if m), None)
    rows.append({
        "state": c["state"], "government": c["gov"], "population": c["pop"], "gov_id": c["gid"],
        "platform": c["platform"], "date": c["d"], "body": c["body"], "outcome": c["outcome"] or "",
        "action": c["action"] or "", "vote": vote_tally(c["votes"]),
        "amount_stated": f"{float(amount):.2f}" if amount else "",
        "agency_kind": agency_kind(dept), "decision_stated": dec or decision_kind(titles),
        "department_stated": dept, "department_source": src,
        "claim_type_stated": "; ".join(n for n, p in CLAIM_TYPES if re.search(p, titles, re.I)) or "not stated",
        "case_number": case_m.group(1) if case_m else "",
        "meeting_dates": " ".join(sorted({t["d"] for t in items})),
        "evidence": c["detail_url"] or c["agenda_url"] or "", "source_file": c["snap_url"],
        "quote": redact(one_line(c["title"])[:600]),
        "snapshot_row": c["snapshot_id"], "snapshot_sha256": c["snap_sha"], "snapshot_fetched_at": c["snap_at"],
        "quote_check": "exact" if all(checks[t["id"]] == "exact" for t in items) else "missing",
        "agenda_item_ids": " ".join(str(t["id"]) for t in items),
    })
rows.sort(key=lambda r: (r["state"], r["government"], r["date"], r["quote"]))
for n, r in enumerate(rows, start + 1):
    r["row_id"] = f"ps-{n:04d}"
buf = io.StringIO()
w = csv.DictWriter(buf, fieldnames=cols)
w.writerows(rows)
with open(HERE / "evidence.csv", "w", newline="") as f:
    f.write(old_text + buf.getvalue())
print(len(rows), "new rows;", sum(v == "exact" for v in checks.values()), "/", len(checks), "items exact")
for r in rows:
    print(r["row_id"], r["government"], r["amount_stated"], r["agency_kind"], r["quote_check"], "|", r["quote"][:200])
