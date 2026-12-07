"""Build evidence.csv from the D1 export, the triage decisions and the two checks.
Usage: python3 -I build.py items.json qc_stored.json qc_live.json live_shas.json stored.json NAMES.csv REDACT.txt
NAMES.csv (agenda_item_id,names ';'-separated) and REDACT.txt (one name per line) list private
individuals to remove from quotes; both stay outside the repository. Writes evidence.csv here."""
import csv, json, re, sys
from pathlib import Path

HERE = Path(__file__).parent
items = json.load(open(sys.argv[1]))[0]["results"]
qc_stored = {x["id"]: x["check"] for x in json.load(open(sys.argv[2]))}
qc_live = {x["id"]: x["check"] for x in json.load(open(sys.argv[3]))}
live_shas = json.load(open(sys.argv[4]))
stored = {x["snapshot_id"]: x for x in json.load(open(sys.argv[5]))}
triage = {r["agenda_item_id"]: r for r in csv.DictReader(open(HERE / "triage.csv"))}
# Names of private individuals (applicants, owners, petitioners, residents) removed from quotes.
row_names = {r["agenda_item_id"]: r["names"] for r in csv.DictReader(open(sys.argv[6]))}
REDACT = [l.strip() for l in open(sys.argv[7]) if l.strip() and not l.startswith("#")]

def redact(s, extra=()):
    for name in sorted([*REDACT, *extra], key=len, reverse=True):
        s = re.sub(re.escape(name), "[name removed]", s, flags=re.I)
    return re.sub(r"\s+", " ", s).strip()

def evidence_url(x):
    if x["platform"] == "legistar" and x["matter_id"]:
        return f"https://{x['tenant']}.legistar.com/gateway.aspx?M=L&ID={x['matter_id']}"
    return x["detail_url"] or x["agenda_url"] or ""

def matter_key(x):
    if x["platform"] == "legistar" and x["matter_id"]:
        return f"legistar:{x['tenant']}:{x['matter_id']}"
    t = re.sub(r"[^a-z0-9]+", " ", x["title"].lower())
    t = re.sub(r"^(continued|holdover|late item)\b", "", t).strip()
    return f"{x['platform']}:{x['tenant']}:{t[:70]}"

rows = []
for x in items:
    tr = triage[str(x["id"])]
    names = [n.strip() for n in row_names.get(str(x["id"]), "").split(";") if n.strip()]
    sid = str(x["snapshot_id"])
    ls = live_shas.get(sid)
    rows.append({
        "state": x["st"], "government": x["gov"], "population": x["pop"], "gov_id": x["gid"],
        "platform": x["platform"], "topic": tr["topic"], "cls": tr["cls"], "direction": tr["direction"],
        "date": x["d"], "body": x["body"] or "", "item_number": x["num"] or "",
        "matter_file": x["matter_file"] or "", "matter_type": x["matter_type"] or "",
        "action": redact(x["action"] or "", names), "outcome": x["outcome"] or "",
        "outcome_raw": x["outcome_raw"] or "", "votes": x["votes"] or "",
        "vote_attribution": x["vattr"] or "", "units": tr["units"], "acres": tr["acres"],
        "from_zone": tr["from_zone"], "to_zone": tr["to_zone"],
        "matter_key": matter_key(x), "evidence": evidence_url(x), "source_file": x["snap_url"],
        "quote": redact(x["title"], names), "agenda_item_id": x["id"], "snapshot_row": sid,
        "snapshot_sha256": x["snap_sha"], "r2_key": x["r2_key"], "fetched_at": x["snap_at"],
        "stored_check": ("sha_match+" if stored[sid]["outcome"] == "sha_match" else "sha_differs+") + qc_stored[x["id"]],
        "live_check": qc_live.get(x["id"], "not_rechecked"),
        "live_sha256": ls[1] if ls else "", "live_same_bytes": ("yes" if ls[0] else "no") if ls else "",
    })
rows.sort(key=lambda r: (r["state"], r["government"], r["date"], int(r["agenda_item_id"])))
for i, r in enumerate(rows, 1):
    r["row_id"] = f"hz-{i:04d}"
cols = ["row_id"] + [k for k in rows[0] if k != "row_id"]
with open(HERE / "evidence.csv", "w", newline="") as f:
    w = csv.DictWriter(f, fieldnames=cols)
    w.writeheader()
    w.writerows(rows)
print(len(rows), "rows")
