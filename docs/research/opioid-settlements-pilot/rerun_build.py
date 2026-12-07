"""Append the re-run's decisions (2026-12-03, after the 2026 agenda backfill) to evidence.csv.

  SNAP_DIR=... ESCRIBE_TITLES=... REDACT_FILE=... python3 -I rerun_build.py

The first pass's 246 rows (os-0001..os-0246) pass through byte for byte; this script never
rewrites them. New rows take the next row ids, sorted as build.py sorts (state, government,
date, quote).

Inputs: rerun_triage.csv (the hand-read decisions: kept items, their decision group and class),
rerun_kept_d1.json (D1 facts of the kept items: government, meeting body and link, outcome,
roll-call counts, snapshot id, sha256, source URL and fetch time; no titles), SNAP_DIR (the
stored platform answers, read back through GET /admin/agenda-items/snapshot/:id) and REDACT_FILE
(one private person's name per line, kept outside the repo). The quote is the item title read
from the stored answer, checked word for word in that answer and the answer's sha256 checked
against source_snapshots before names are removed. Fields are pulled with build.py's rules
(copied below, unchanged).
"""
import csv, io, json, os, re, sys
from collections import defaultdict
from pathlib import Path

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE))
from rerun_triage import read_items  # noqa: E402

NAMES = sorted({n.strip() for n in open(os.environ["REDACT_FILE"]) if n.strip()}, key=len, reverse=True)

# --- build.py, unchanged ---------------------------------------------------------------------
DEFENDANTS = ["Albertsons", "Publix", "Kroger", "Walgreens", "CVS", "Walmart", "Purdue", "Sackler",
              "McKesson", "Cardinal Health", "AmerisourceBergen", "Cencora", "Janssen", "Johnson & Johnson",
              "Teva", "Allergan", "Mallinckrodt", "Hikma", "Indivior", "Amneal", "Alvogen", "Apotex",
              "Viatris", "Mylan", "Sun Pharma", "Zydus", "Associated Pharmacies", "Henry Schein",
              "Anda", "H.D. Smith", "J M Smith", "JM Smith", "Morris and Dickson", "Morris & Dickson",
              "Louisiana Wholesale", "North Carolina Mutual", "United Natural Foods", "Remnant"]
MONEY = re.compile(r"\$\s?([0-9][0-9,]*(?:\.[0-9]+)?)\s?(M\b|million\b)?", re.I)
MONEY_SETTLED = re.compile(r"\$\s?([0-9][0-9,]*(?:\.[0-9]+)?)\s?(M\b|million\b)?\s(?:in |from |of )?(?:the )?"
                           r"(?:[A-Za-z]+ ){0,4}(?:opioid|settlement)", re.I)


def money(m):
    v = float(m.group(1).replace(",", "").rstrip("."))
    return f"{v * 1e6 if m.group(2) else v:.2f}"


RECIPIENT = [
    re.compile(r"(?i:contract|agreement|grant contract|purchase order agreement|purchase order|"
               r"memorandum of understanding|subrecipient agreement|sub-recipient agreement)"
               r"(?i: amendment| extension)? (?i:with|between the [A-Za-z ]+? and) (?:the )?([A-Z][A-Za-z0-9.,&'’ -]{2,90}?)"
               r"(?:,? (?:in an amount|in the amount|to provide|to increase|to extend|to operate|to continue|"
               r"to update|for the|for funding|for opioid|for voluntary|d/b/a|dba)\b|\(|$)"),
    re.compile(r"[Ff]unding to (?:the )?([A-Z][A-Za-z0-9.,&'’ -]{2,80}?)(?: \(|$| for )"),
    re.compile(r"Agreement with ([A-Z][A-Za-z0-9.,&'’ -]{2,60}?) for Opioid"),
    re.compile(r"distribute \$[0-9,.]+ in Opioid Settlement Funds to (?:the )?([A-Z][A-Za-z ]{2,60}?)(?:,| to|$)"),
]


def one_line(s):
    return re.sub(r"\s+", " ", s or "").strip()
# ----------------------------------------------------------------------------------------------


def vote_tally(y, n, total):  # build.py's format, from the roll-call counts
    if not total:
        return ""
    return f"{y}-{n}" + (f" ({total - y - n} other)" if total - y - n else "")


def redact(s):
    for n in NAMES:
        s = re.sub(r"(?<![\w])" + re.escape(n) + r"(?![\w])", "[name removed]", s, flags=re.I)
    return s


items = {c["id"]: c for c in read_items()}
meta = {r["id"]: r for r in json.load(open(HERE / "rerun_kept_d1.json"))}
groups, cls = defaultdict(list), {}
for t in csv.DictReader(open(HERE / "rerun_triage.csv")):
    if t["decision"] == "keep":
        g = int(t["decision_group"])
        groups[g].append(int(t["agenda_item_id"]))
        cls[g] = t["category"]

old_text = open(HERE / "evidence.csv", newline="").read()
old_rows = list(csv.DictReader(io.StringIO(old_text)))
assert len(old_rows) == 246 and old_rows[-1]["row_id"] == "os-0246", "first-pass rows changed"
cols = list(old_rows[0])
rows, checks = [], {}
for g, ids in groups.items():
    its = sorted((meta[i] for i in ids), key=lambda c: (c["d"], c["id"]))
    passed = [c for c in its if c["outcome"] == "passed"]
    main = (passed or its)[-1]
    it = items[main["id"]]
    title = one_line(it["title"])
    ctx = " ".join([it["extra"]] + it["att"])
    for c in its:
        checks[c["id"]] = items[c["id"]]["quote_check"] if items[c["id"]]["sha"] == c["snap_sha"] else "sha_mismatch"
    m = MONEY_SETTLED.search(title) or MONEY.search(title)
    share = re.search(r"(\d{1,3}(?:\.\d+)?)\s?% (?:National )?Opioid Settlement", title, re.I)
    recipient = ""
    if cls[g] in ("allocation", "funds_in", "plan", "other"):
        for pat in RECIPIENT:
            rm = pat.search(title)
            if rm:
                recipient = re.sub(r"\s+for opioid.*$", "", rm.group(1), flags=re.I).strip(" ,.-")
                break
    defs = sorted({d for d in DEFENDANTS if re.search(r"\b" + re.escape(d), title + " " + ctx, re.I)})
    rows.append({
        "state": main["state"], "government": main["gov"], "population": main["pop"],
        "gov_id": main["gid"], "platform": main["platform"], "cls": cls[g],
        "date": main["d"], "body": one_line(main["body"]),
        "outcome": main["outcome"] or "", "action": one_line(it["action"]),
        "vote": vote_tally(main["votes_yes"], main["votes_no"], main["votes_total"]),
        "amount_stated": money(m) if m else "",
        "settlement_share_stated": share.group(1) if share else "",
        "recipient_stated": redact(recipient), "settlement_named": "; ".join(defs),
        "meeting_dates": " ".join(sorted({c["d"] for c in its})),
        "evidence": main["detail_url"], "source_file": main["snap_url"],
        "quote": redact(title)[:600],
        "snapshot_row": main["snapshot_id"], "snapshot_sha256": main["snap_sha"],
        "snapshot_fetched_at": main["snap_at"],
        "quote_check": "exact" if all(checks[c["id"]] == "exact" for c in its) else "missing",
        "agenda_item_ids": " ".join(str(c["id"]) for c in its),
    })
rows.sort(key=lambda r: (r["state"], r["government"], r["date"], r["quote"]))
for n, r in enumerate(rows, 247):
    r["row_id"] = f"os-{n:04d}"
buf = io.StringIO()
csv.DictWriter(buf, fieldnames=cols).writerows(rows)
with open(HERE / "evidence.csv", "w", newline="") as f:
    f.write(old_text + buf.getvalue())
from collections import Counter  # noqa: E402
print(len(rows), "new rows;", sum(v == "exact" for v in checks.values()), "/", len(checks), "items exact;",
      Counter(r["quote_check"] for r in rows), Counter(r["cls"] for r in rows))
print("redacted rows:", [r["row_id"] for r in rows if "[name removed]" in r["quote"] + r["recipient_stated"]])
