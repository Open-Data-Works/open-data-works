"""Build evidence.csv from the candidates (D1 dump) and the snapshot check (verify_snapshots.py).

  python3 build.py CANDS_JSON VER_JSON   -> evidence.csv, excluded.csv, prints counts

One row per decision: agenda items for the same Legistar matter (or, without one, the same title
at the same government) are one row; the row cites the latest meeting that took it up and lists
every meeting date. Rules are in classify.py; hand decisions are in OVERRIDES below.
"""
import csv, json, re, sys
from collections import defaultdict
from classify import SETTLEMENT, NOT_SETTLEMENT, NOISE, OPIOID, RULES

cands = json.load(open(sys.argv[1]))
ver = {r["id"]: r for r in json.load(open(sys.argv[2]))}

# Hand decisions after reading each item (id of any item in the group -> class, or None to drop).
OVERRIDES = {
    525308: "participation",   # Baldwin joins the state in settlements (Publix)
    86546: "allocation", 86567: "allocation",  # Sullivan: "authorize spending from ... Settlement Fund"
    18177: "allocation", 18313: "allocation", 18431: "allocation", 18726: "allocation",  # Canton contracts
    488614: "fund_transfer", 488623: "fund_transfer",  # temporary cash transfer to the General Fund
    500913: "plan", 500914: "plan", 500915: "plan",  # Dane: rules for recipients (disclosure, reports)
    531012: "plan",            # El Dorado BHSA integrated plan (14% opioid settlement)
    156067: "participation",   # "Resolution Approving Opioid Litigation Settlement with Albertsons"
    223569: "participation",   # "Albertsons Opioid Settement" (sic)
    14751: "participation",    # "National Opioid Settlement (Albertsons Companies)"
    55550: "participation",    # "Albertsons Opioid Settlement Agreement"
    56112: "participation", 56629: "participation", 133896: "participation",
    232155: "allocation",      # "Fund 284: Opioid Settlement Fund" (budget fund)
    499752: "allocation", 499760: "allocation",  # Dane "2026 Opioid Settlement Funds - budgeted"
    157167: "plan",            # RFP for settlement funding requests (failed)
    520301: "plan",            # needs assessment for use of settlement funds
    487665: "litigation", 487666: "litigation", 159854: "litigation", 159855: "litigation",
    20338: "report",
    58034: "funds_in",          # Chardon accepts Geauga County Opioid Grant Settlement Fund award
}
DEFENDANTS = ["Albertsons", "Publix", "Kroger", "Walgreens", "CVS", "Walmart", "Purdue", "Sackler",
              "McKesson", "Cardinal Health", "AmerisourceBergen", "Cencora", "Janssen", "Johnson & Johnson",
              "Teva", "Allergan", "Mallinckrodt", "Hikma", "Indivior", "Amneal", "Alvogen", "Apotex",
              "Viatris", "Mylan", "Sun Pharma", "Zydus", "Associated Pharmacies", "Henry Schein",
              "Anda", "H.D. Smith", "J M Smith", "JM Smith", "Morris and Dickson", "Morris & Dickson",
              "Louisiana Wholesale", "North Carolina Mutual", "United Natural Foods", "Remnant"]
MONEY = re.compile(r"\$\s?([0-9][0-9,]*(?:\.[0-9]+)?)\s?(M\b|million\b)?", re.I)
# The figure tied to settlement money ("$126,367,487 from the Opioid Settlement Fund") wins over
# the first figure in the item.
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

def cls_for(title):
    for cls, pat in RULES:
        if re.search(pat, title, re.I):
            return cls
    return "other"

def vote_tally(votes):
    if not votes:
        return ""
    vs = votes.split(",")
    yes, no = vs.count("yes"), vs.count("no")
    return f"{yes}-{no}" + (f" ({len(vs)-yes-no} other)" if len(vs) - yes - no else "")

groups = defaultdict(list)
for c in cands:
    key = (c["gid"], c["matter_id"] or re.sub(r"\W+", " ", c["title"].lower())[:120])
    groups[key].append(c)

rows, excluded = [], []
for key, items in groups.items():
    items.sort(key=lambda c: (c["d"], c["id"]))
    passed = [c for c in items if c["outcome"] == "passed"]
    main = passed[-1] if passed else items[-1]
    v = ver[main["id"]]
    ctx = " ".join([v["extra"] or ""] + [a or "" for a in v["attachments"]])
    title = one_line(main["title"])
    ov = next((OVERRIDES[c["id"]] for c in items if c["id"] in OVERRIDES), "unset")
    if ov == "unset" and re.match(r"Discussion and possible action regarding Resolution [0-9-]+: Fund transfer", title):
        ov = "allocation"      # Oklahoma Co transfers out of its settlement fund
    if NOISE.search(title):
        reason = "noise"
    elif NOT_SETTLEMENT.search(title):
        reason = "other opioid funding (state/federal grant, donation, event)"
    elif not OPIOID.search(title + " " + ctx) and ov == "unset":
        reason = "no opioid mention (matched another abatement or settlement)"
    elif not (SETTLEMENT.search(title) or SETTLEMENT.search(ctx)) and ov == "unset":
        reason = "opioid item; record does not say the money is settlement money"
    else:
        reason = ""
    if ov is None:
        reason = reason or "dropped by hand"
    if reason:
        # Off-topic items (liens, nuisance code, pharmacy contracts) can name private owners:
        # their titles are not copied.
        shown = "[off-topic; see agenda_item_ids]" if reason.startswith(("no opioid", "noise")) else title[:300]
        excluded.append({"state": main["state"], "government": main["gov"], "date": main["d"],
                         "platform": main["platform"], "reason": reason, "title": shown,
                         "agenda_item_ids": " ".join(str(c["id"]) for c in items)})
        continue
    cls = ov if ov != "unset" else cls_for(title)
    m = MONEY_SETTLED.search(title) or MONEY.search(title)
    amount = money(m) if m else ""
    share = re.search(r"(\d{1,3}(?:\.\d+)?)\s?% (?:National )?Opioid Settlement", title, re.I)
    recipient = ""
    if cls in ("allocation", "funds_in", "plan", "other"):
        for pat in RECIPIENT:
            m = pat.search(title)
            if m:
                recipient = re.sub(r"\s+for opioid.*$", "", m.group(1), flags=re.I).strip(" ,.-")
                break
    defs = sorted({d for d in DEFENDANTS if re.search(r"\b" + re.escape(d), title + " " + ctx, re.I)})
    outcome = main["outcome"] or ""
    rows.append({
        "state": main["state"], "government": main["gov"], "population": main["pop"],
        "gov_id": main["gid"], "platform": main["platform"], "cls": cls,
        "date": main["d"], "body": one_line(main["body"]),
        "outcome": outcome, "action": one_line(v["action"]),
        "vote": vote_tally(main["votes"]),
        "amount_stated": amount,
        "settlement_share_stated": share.group(1) if share else "",
        "recipient_stated": recipient, "settlement_named": "; ".join(defs),
        "meeting_dates": " ".join(sorted({c["d"] for c in items})),
        "evidence": main["detail_url"] or main["agenda_url"] or "",
        "source_file": main["snap_url"],
        "quote": title[:600],
        "snapshot_row": main["snapshot_id"], "snapshot_sha256": main["snap_sha"],
        "snapshot_fetched_at": main["snap_at"],
        "quote_check": v["quote_check"] if v["sha_ok"] else "sha_mismatch",
        "agenda_item_ids": " ".join(str(c["id"]) for c in items),
    })

rows.sort(key=lambda r: (r["state"], r["government"], r["date"], r["quote"]))
for i, r in enumerate(rows, 1):
    r["row_id"] = f"os-{i:04d}"
cols = ["row_id"] + [k for k in rows[0] if k != "row_id"]
with open("evidence.csv", "w", newline="") as f:
    w = csv.DictWriter(f, fieldnames=cols)
    w.writeheader()
    w.writerows(rows)
excluded.sort(key=lambda r: (r["reason"], r["state"], r["government"], r["date"]))
with open("excluded.csv", "w", newline="") as f:
    w = csv.DictWriter(f, fieldnames=list(excluded[0]))
    w.writeheader()
    w.writerows(excluded)
from collections import Counter
print(len(rows), "rows,", len({r["gov_id"] for r in rows}), "governments;", len(excluded), "excluded")
print(Counter(r["cls"] for r in rows))
print(Counter(r["reason"] for r in excluded))
