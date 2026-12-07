"""Build evidence.csv from the D1 export, the triage decisions, the two checks and ICE's 287(g) file.
Usage: python3 -I build.py items.json qc_stored.json qc_live.json live_shas.json stored.json ICE.xlsx
Writes evidence.csv next to this file."""
import csv, json, os, re, sys
from pathlib import Path
import openpyxl

HERE = Path(__file__).parent
items = json.load(open(sys.argv[1]))[0]["results"]
qc_stored = {x["id"]: x["check"] for x in json.load(open(sys.argv[2]))}
qc_live = {x["id"]: x["check"] for x in json.load(open(sys.argv[3]))}
live_shas = json.load(open(sys.argv[4]))
stored = {x["snapshot_id"]: x for x in json.load(open(sys.argv[5]))}
ice = list(openpyxl.load_workbook(sys.argv[6], read_only=True).worksheets[0].iter_rows(values_only=True))[1:]
triage = {r["agenda_item_id"]: r for r in csv.DictReader(open(HERE / "triage.csv"))}
parties = list(csv.DictReader(open(HERE / "counterparties.csv")))
agencies = {r["agenda_item_id"]: r for r in csv.DictReader(open(HERE / "agreement_agencies.csv"))}
# The list of names to remove lives outside the repository (committing it would republish the
# names); see redact.txt. Refuse to build without it rather than publish unredacted quotes.
_names = os.environ.get("REDACT_FILE")
if not _names:
    sys.exit("set REDACT_FILE to the names list kept outside the repository (see redact.txt)")
REDACT = [l.strip() for l in open(_names) if l.strip() and not l.startswith("#")]

def key(s):
    return re.sub(r"[^a-z0-9]+", " ", (s or "").lower().replace("’", "'").replace("'", "")).strip()

def redact(s):
    for name in REDACT:
        s = s.replace(name, "[name removed]")
    return re.sub(r"\s+", " ", s).strip()

def amount(t):
    m = re.findall(r"\$\s?\d[\d,]*(?:\.\d{2})?", t)
    return "; ".join(dict.fromkeys(x.replace(" ", "").rstrip(",") for x in m))

DATE = r"(?:\d{1,2}/\d{1,2}/\d{2,4}|(?:January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2},? \d{4})"
def term(t):
    m = re.search(rf"({DATE})\s*(?:-|–|to|through)\s*({DATE})", t)
    return f"{m.group(1)} to {m.group(2)}" if m else ""

def counterparty(t):
    tl = t.lower()
    return "; ".join(p["counterparty"] for p in parties if re.search(p["pattern"], tl))

def ice_match(item_id):
    a = agencies.get(str(item_id))
    if not a:
        return ""
    hits = [r for r in ice if (r[0] or "").strip() == a["state"] and key(r[1]) == key(a["agency_named_in_item"])]
    if not hits:
        return f"not listed: {a['agency_named_in_item']}"
    return "; ".join(f"{(r[1] or '').strip()} | {(r[4] or '').strip()} | signed {r[5].date().isoformat() if hasattr(r[5], 'date') else r[5]}" for r in hits)

def evidence_url(x):
    if x["platform"] == "legistar" and x["matter_id"]:
        return f"https://{x['tenant']}.legistar.com/gateway.aspx?M=L&ID={x['matter_id']}"
    return x["detail_url"] or x["agenda_url"] or ""

def matter_key(x):
    if x["platform"] == "legistar" and x["matter_id"]:
        return f"legistar:{x['tenant']}:{x['matter_id']}"
    t = re.sub(r"[^a-z0-9]+", " ", x["title"].lower()).strip()
    return f"{x['platform']}:{x['tenant']}:{t[:70]}"

rows = []
for x in items:
    tr = triage[str(x["id"])]
    sid = str(x["snapshot_id"])
    ls = live_shas.get(sid)
    rows.append({
        "state": x["st"], "government": x["gov"], "population": x["pop"], "gov_id": x["gid"],
        "platform": x["platform"], "cls": tr["cls"],
        "date": x["d"], "body": x["body"] or "", "item_number": x["num"] or "",
        "matter_file": x["matter_file"] or "", "matter_type": x["matter_type"] or "",
        "action": redact(x["action"] or ""), "outcome": x["outcome"] or "",
        "outcome_raw": x["outcome_raw"] or "", "votes": x["votes"] or "",
        "vote_attribution": x["vattr"] or "", "counterparty": counterparty(x["title"]),
        "amount": amount(x["title"]), "term": term(x["title"]), "ice_287g_list": ice_match(x["id"]),
        "matter_key": matter_key(x), "evidence": evidence_url(x), "source_file": x["snap_url"],
        "quote": redact(x["title"]), "agenda_item_id": x["id"], "snapshot_row": sid,
        "snapshot_sha256": x["snap_sha"], "r2_key": x["r2_key"], "fetched_at": x["snap_at"],
        "stored_check": ("sha_match+" if stored[sid]["outcome"] == "sha_match" else "sha_differs+") + qc_stored[x["id"]],
        "live_check": qc_live.get(x["id"], "not_rechecked"),
        "live_sha256": ls[1] if ls else "", "live_same_bytes": ("yes" if ls[0] else "no") if ls else "",
    })
rows.sort(key=lambda r: (r["state"], r["government"], r["date"], int(r["agenda_item_id"])))
for i, r in enumerate(rows, 1):
    r["row_id"] = f"ie-{i:04d}"
cols = ["row_id"] + [k for k in rows[0] if k != "row_id"]
with open(HERE / "evidence.csv", "w", newline="") as f:
    w = csv.DictWriter(f, fieldnames=cols)
    w.writeheader()
    w.writerows(rows)
print(len(rows), "rows")
