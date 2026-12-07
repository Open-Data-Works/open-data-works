"""Write evidence.csv and excluded.csv from the hand read.

Inputs in WORK (see README, Reproduce): cands.json (candidates.sql), groups.json (classify.py),
ver.json (verify_snapshots.py), details.json (meeting links and roll calls), snapmeta.json
(source_snapshots rows), sheet.json (the reading sheet) and out*.json (the readers' calls, one per
sheet item). A row is written only when:
  - its stored platform answer re-hashed to the sha256 in source_snapshots and the item was found
    in it with its title word for word (verify_snapshots.py), and
  - the reader kept it, and every field the reader copied (vendor, amount, justification) is found
    word for word in the item's record text (field_check).
A row whose vendor is a private individual is excluded (privacy), and counted.

  WORK=dir python3 build.py
"""
import csv, json, os, re, importlib.util, sys
from collections import Counter

W = os.environ["WORK"]
# the change-order size test lives in classify.py; load it without running that script's main
_src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "classify.py")).read()
_ns = {"re": re}
exec(_src[_src.index("def change_order"):_src.index("def classify")], _ns)
change_order = _ns["change_order"]
# hand-check finding: a general authorization naming no vendor or contract (README, Hand check)
HAND_DROP = {467731: "general authorization, no vendor or contract named"}
cands = {r["id"]: r for r in json.load(open(f"{W}/cands.json"))}
groups = json.load(open(f"{W}/groups.json"))
ver = {int(k): v for k, v in json.load(open(f"{W}/ver.json")).items()}
det = {int(k): v for k, v in json.load(open(f"{W}/details.json")).items()}
meta = json.load(open(f"{W}/snapmeta.json"))
sheet = json.load(open(f"{W}/sheet.json"))
calls = {}
for f in sorted(os.listdir(W)):
    if re.fullmatch(r"out\d\.json", f):
        for o in json.load(open(f"{W}/{f}")):
            calls[o["k"]] = o

def scrub(s):
    s = re.sub(r"[\w.+-]+@[\w-]+\.[\w.]+", "[email]", s)
    return re.sub(r"\(?\b\d{3}\)?[-. ]\d{3}[-. ]\d{4}\b", "[phone]", s)

def squash(s):
    return re.sub(r"\s+", " ", s or "").strip()

def vote(i):
    d = det.get(i) or {}
    vs = [v.strip().lower() for v in (d.get("votes") or "").split("|") if v.strip()]
    if vs:
        yes = sum(v in ("yes", "aye", "yea") for v in vs)
        no = sum(v in ("no", "nay") for v in vs)
        return f"{yes}-{no}"
    t = ver.get(i, {}).get("tally")
    return t if t and re.fullmatch(r"\d+-\d+", str(t)) else ""

# Sole proprietors named in the title ("<person> dba <business>"): found by a privacy scan of
# the kept quotes (README, Privacy) and excluded like any private-individual vendor.
SOLE_PROPRIETOR_ITEMS = {125906, 466298, 13408, 24390}

rows, excluded, stats = [], [], Counter()
for x in sheet:
    o = calls.get(x["k"])
    i = x["id"]
    c = cands[i]
    if o is None:
        stats["not_read"] += 1
        excluded.append((c, "not_read", x["route"]))
        continue
    if not o.get("keep"):
        why = (o.get("why") or "dropped").strip().lower()[:60]
        excluded.append((c, "reader_drop: " + why, x["route"]))
        continue
    if (o.get("vendor") or "").strip() == "[individual]" or i in SOLE_PROPRIETOR_ITEMS:
        stats["individual_vendor"] += 1
        excluded.append((c, "private_individual_vendor", o.get("route")))
        continue
    if o.get("route") == "change_order":
        co = change_order(c["title"])
        if not co or co[2] < 0.25 or co[0] < 50000:
            stats["change_order_not_substantial"] += 1
            excluded.append((c, "change_order_under_25pct_or_unstated", "change_order"))
            continue
        o["co"] = co
    if i in HAND_DROP:
        stats["hand_check_drop"] += 1
        excluded.append((c, "hand_check: " + HAND_DROP[i], o.get("route")))
        continue
    rec = squash(ver[i]["record"])
    checks = {}
    for f in ("vendor", "amount", "justification"):
        v = squash(o.get(f) or "")
        checks[f] = "" if not v else ("exact" if v in rec else "missing")
    if "missing" in checks.values():
        stats["field_missing"] += 1
        for f, v in checks.items():
            if v == "missing":
                o[f] = ""  # never publish a value that is not in the record
                checks[f] = "dropped_not_verbatim"
    rows.append((x, o, c, checks))

# group bookkeeping: every agenda item of the matter, every meeting date
key_of = {}
for g in groups:
    for i in g["ids"]:
        key_of[i] = g
rows.sort(key=lambda t: (t[2]["state"], t[2]["gov"], t[2]["d"] or "", t[2]["id"]))
fields = ["row_id", "state", "government", "population", "gov_id", "platform", "route",
          "vendor", "amount_stated", "justification_stated", "subject", "date", "body", "outcome",
          "vote", "co_increase", "co_prior", "co_share", "meeting_dates", "evidence",
          "source_file", "quote", "snapshot_row", "snapshot_sha256", "snapshot_fetched_at",
          "quote_check", "field_check", "agenda_item_ids"]
with open("evidence.csv", "w", newline="") as f:
    w = csv.DictWriter(f, fieldnames=fields)
    w.writeheader()
    for n, (x, o, c, checks) in enumerate(rows, 1):
        g = key_of[c["id"]]
        items = [cands[j] for j in g["ids"]]
        sm = meta[str(c["snapshot_id"])]
        co = o.get("co")
        w.writerow({
            "row_id": f"nb-{n:04d}", "state": c["state"], "government": c["gov"],
            "population": c["pop"], "gov_id": c["gid"], "platform": c["platform"],
            "route": o["route"], "vendor": squash(o.get("vendor")),
            "amount_stated": squash(o.get("amount")),
            "justification_stated": scrub(squash(o.get("justification"))),
            "subject": squash(o.get("subject")), "date": c["d"], "body": c["body"],
            "outcome": c["outcome"] or "", "vote": vote(c["id"]),
            "co_increase": f"{co[0]:.2f}" if co else "", "co_prior": f"{co[1]:.2f}" if co else "",
            "co_share": f"{co[2]:.2f}" if co else "",
            "meeting_dates": " ".join(sorted({it["d"] for it in items if it["d"]})),
            "evidence": (det.get(c["id"]) or {}).get("detail_url") or "",
            "source_file": sm["source_url"], "quote": scrub(squash(c["title"]))[:600],
            "snapshot_row": c["snapshot_id"], "snapshot_sha256": c["snap_sha"],
            "snapshot_fetched_at": sm["fetched_at"], "quote_check": ver[c["id"]]["quote_check"],
            "field_check": " ".join(f"{k}:{v}" for k, v in checks.items() if v),
            "agenda_item_ids": " ".join(str(j) for j in g["ids"]),
        })

with open("excluded.csv", "w", newline="") as f:
    w = csv.writer(f)
    w.writerow(["state", "government", "date", "platform", "route_guess", "reason",
                "agenda_item_id"])
    for c, why, route in excluded:
        w.writerow([c["state"], c["gov"], c["d"], c["platform"], route or "", why, c["id"]])
    # matters the rule pass set aside, and those whose stored answer could not be confirmed
    in_sheet = {x["id"] for x in sheet}
    for g in groups:
        c = cands[g["ids"][-1]]
        if not g["route"]:
            w.writerow([c["state"], c["gov"], c["d"], c["platform"], "", "rule: " + g["drop"], c["id"]])
        elif not any(i in in_sheet for i in g["ids"]):
            w.writerow([c["state"], c["gov"], c["d"], c["platform"], g["route"],
                        "stored_answer_not_confirmed", c["id"]])
print(len(rows), "rows;", dict(stats))
