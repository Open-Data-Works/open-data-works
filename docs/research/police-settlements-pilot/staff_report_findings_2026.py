#!/usr/bin/env python3
"""Round d (2026-12-06): Legistar staff reports for the 2026 settlement matters the re-run set aside
for having no police marker in the agenda title. Appends the police and sheriff settlements found
to staff_report_findings.csv (rows sr-0023 on; sr-0001 to sr-0022 pass through byte for byte).

Input (WORK): txt.d/*/fetch.json + files, the /matters/<id>/texts/<latest version> answers fetched
with check-fetch.mjs (robots obeyed, >= 2 s apart). The raw answers stay out of the repo (they carry
claimants' names, rulings/odw-no-private-names); the sha256 of each is in the CSV. Quotes are
checked word for word against the stored text and carry no private person's name.

  WORK=dir python3 -I staff_report_findings_2026.py

CivicClerk (CC below): the attachment files of the settlement items with 1 to 10 files, read with
pdftotext (cctext.json: url -> text, sha256; ccmap.json: url -> meeting, item, attachment). The
signed link is stored without its signature.
"""
import csv, glob, hashlib, json, os, re

WORK = os.environ.get("WORK", "/tmp/claude-0/w")
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "staff_report_findings.csv")

# agenda_item_id -> (state, government, population, gov_id, date, body, outcome, action, matter_file,
# meeting page, tenant, matter_id, agency_kind, department as stated, claim type as stated,
# amount as stated, decision as stated, quote)   (meeting facts: D1 civic-directory, read-only, 2026-12-06)
R = {
    569342: ("NY", "CITY OF MOUNT VERNON", 72581, 186665, "2026-06-30", "Board of Estimate & Contract", "passed",
             "approved", "TMP -2205", "https://mountvernonny.legistar.com/MeetingDetail.aspx?LEGID=1241&GID=891&G=F0896814-3E5D-46A6-A14C-EFD5161E6601",
             "mountvernonny", "3376", "police", "Mount Vernon Police Department", "vehicle damaged while an officer moved it after a summons",
             "$1,000.00", "settlement of a claim",
             "a member of the Mount Vernon Police Department issued a summons for operating an uninsured motor vehicle"),
    569478: ("NY", "CITY OF MOUNT VERNON", 72581, 186665, "2026-08-18", "Board of Estimate & Contract", "passed",
             "approved", "TMP -2300", "https://mountvernonny.legistar.com/MeetingDetail.aspx?LEGID=1243&GID=891&G=F0896814-3E5D-46A6-A14C-EFD5161E6601",
             "mountvernonny", "3471", "police", "Mount Vernon Police Department", "property lost while in police custody",
             "$850.00", "settlement of a claim",
             "members of the Mount Vernon Police Department lost his cellular telephone while he was in police custody"),
    568947: ("NY", "CITY OF MOUNT VERNON", 72581, 186665, "2026-03-17", "Board of Estimate & Contract", "passed",
             "approved", "TMP -2004", "https://mountvernonny.legistar.com/MeetingDetail.aspx?LEGID=1234&GID=891&G=F0896814-3E5D-46A6-A14C-EFD5161E6601",
             "mountvernonny", "3175", "police", "City police vehicle", "collision with a police vehicle responding to a dispatch",
             "$75,000.00", "settlement of a claim",
             "collision on August 22, 2023 with a City police vehicle"),
    903476: ("NJ", "CITY OF NEWARK", 307220, 130835, "2026-03-18", "Municipal Council", "passed", "Adopt", "26-0270",
             "https://newark.legistar.com/MeetingDetail.aspx?LEGID=302198&GID=7&G=76B7E664-B393-4911-9914-3B4B31917701",
             "newark", "1611262", "police", "police vehicle", "personal injuries from an incident involving a police vehicle",
             "$80,000.00", "settlement of civil litigation",
             "alleged personal injuries arising from an incident involving a police vehicle"),
    859377: ("HI", "COUNTY OF MAUI", 164221, 189877, "2026-05-19", "Government Relations, Ethics, and Transparency Committee (2025-2027)", "",
             "", "GREAT-11(28) Reso 26-81", "https://mauicounty.legistar.com/MeetingDetail.aspx?LEGID=4780&GID=632&G=E71DEF67-B5BD-48E0-B187-94BEDF37B05F",
             "mauicounty", "16289", "police", "Maui Police Department officer", "collision in a parking lot with a police officer's vehicle",
             "", "settlement authorization (resolution; amount not in the report)",
             "a motor vehicle driven by Maui Police Department Officer"),
    841024: ("WI", "CITY OF MILWAUKEE", 569330, 136562, "2026-03-13", "JUDICIARY & LEGISLATION COMMITTEE", "passed",
             "RECOMMENDED FOR ADOPTION", "251909", "https://milwaukee.legistar.com/MeetingDetail.aspx?LEGID=13587&GID=5&G=08FEFB22-B33A-4882-9C5A-6D37E84EF01D",
             "milwaukee", "73344", "police", "Milwaukee Police vehicle", "intersection collision with a police vehicle (same lawsuit as sr-0031)",
             "$125,000.00", "settlement of a lawsuit",
             "a collision occurred at an intersection with a Milwaukee Police vehicle"),
    843172: ("WI", "CITY OF MILWAUKEE", 569330, 136562, "2026-05-04", "JUDICIARY & LEGISLATION COMMITTEE", "passed",
             "RECOMMENDED FOR ADOPTION", "252208", "https://milwaukee.legistar.com/MeetingDetail.aspx?LEGID=13591&GID=5&G=08FEFB22-B33A-4882-9C5A-6D37E84EF01D",
             "milwaukee", "73748", "police", "Milwaukee Police vehicle", "intersection collision with a police vehicle (same lawsuit as sr-0030; the amount rose)",
             "$150,000.00", "settlement of a lawsuit",
             "a collision occurred with a Milwaukee Police vehicle"),
    869694: ("CO", "COUNTY OF DOUGLAS", 368990, 207615, "2026-04-28", "Board of County Commissioners Business Meeting", "passed",
             "adopted", "4623", "https://douglascounty.legistar.com/MeetingDetail.aspx?LEGID=4025&GID=964&G=C27F303A-3F80-4749-A8F2-1DB6F364C3F4",
             "douglascounty", "4487", "sheriff", "Sheriff's Office (DCSO) deputy", "traffic stop and arrest; evidence-disclosure dispute in federal court",
             "", "settlement agreement (amount not in the report)",
             "The responding deputy stopped the sedan, smelled marijuana and arrested the driver"),
    872684: ("CO", "COUNTY OF DOUGLAS", 368990, 207615, "2026-09-22", "Board of County Commissioners Business Meeting", "passed",
             "adopted", "5083", "https://douglascounty.legistar.com/MeetingDetail.aspx?LEGID=4045&GID=964&G=C27F303A-3F80-4749-A8F2-1DB6F364C3F4",
             "douglascounty", "4947", "sheriff", "Douglas County Sheriff's Deputies", "claims against deputies, paid above the self-insured retention",
             "$315,198.80", "settlement payment (the county's remaining self-insured retention)",
             "claims against Douglas County Sheriff’s Deputies"),
}

def norm(s):
    return re.sub(r"\s+", " ", s or "")

texts = {}
for f in glob.glob(os.path.join(WORK, "txt.d", "*", "fetch.json")):
    for x in json.load(open(f)):
        raw = open(os.path.join(os.path.dirname(f), os.path.basename(x["file"])), "rb").read()
        texts[x["url"]] = (x, hashlib.sha256(raw).hexdigest(), norm(json.loads(raw).get("MatterTextPlain")))

CC = {  # agenda_item_id -> (state, government, population, gov_id, date, body, outcome, action, matter_file,
    # meeting page, tenant, vendor item id, file-name prefix, agency_kind, department, claim, amount, decision, quote)
    705886: ("MI", "COUNTY OF WASHTENAW", 369390, 166614, "2026-09-16", "Board of Commissioners", "", "", "2026-448",
             "https://washtenawcomi.portal.civicclerk.com/event/3953/files", "washtenawcomi", "12210", "Cover Memo",
             "sheriff", "Washtenaw County Sheriff's Office (patrol vehicle, deputy on duty)",
             "motorcycle collision with a sheriff's patrol vehicle", "$4,300,000.00", "negotiated settlement (the county's insurance covers about $3,550,000)",
             "Washtenaw County Sheriff's Office patrol vehicle while on duty"),
    790620: ("GA", "COUNTY OF MACON-BIBB", 156762, 102163, "2026-04-07", "Board of Commissioners", "passed", "Approve", "2026-575",
             "https://maconbibbcoga.portal.civicclerk.com/event/2130/files", "maconbibbcoga", "9642", "5-7-206",
             "sheriff", "Bibb County Sheriff Office deputy (county-owned vehicle)", "vehicle accident in which a deputy allegedly struck a person",
             "$135,000.00", "settlement (supplemental appropriation)",
             "alleging injuries arising out of a vehicle accident in which Bibb County Sheriff Office Deputy"),
}
cctext = json.load(open(os.path.join(WORK, "cctext.json")))
ccmap = json.load(open(os.path.join(WORK, "ccmap.json")))

excluded = {r["agenda_item_id"]: r["category"] for r in csv.DictReader(open(os.path.join(HERE, "excluded.csv")))}
rerun = {r["agenda_item_id"]: r["category"] for r in csv.DictReader(open(os.path.join(HERE, "rerun_triage.csv")))}
rows = [r for r in csv.DictReader(open(OUT)) if r["sample_round"] != "d"]
cols = list(rows[0])
n = len(rows)
for aid in sorted(R, key=lambda a: (R[a][0], R[a][1], R[a][4], a)):
    (st, gov, pop, gid, date, body, outcome, action, mf, link, tenant, mid, kind, dept, claim, amount, decision, quote) = R[aid]
    hit = [(u, v) for u, v in texts.items() if f"/v1/{tenant}/matters/{mid}/texts/" in u]
    assert len(hit) == 1, aid
    u, (x, sha, text) = hit[0]
    assert quote in text, (aid, "quote missing")
    n += 1
    rows.append({
        "row_id": f"sr-{n:04d}", "state": st, "government": gov, "population": pop, "gov_id": gid, "platform": "legistar",
        "date": date, "body": body, "outcome": outcome, "action": action, "matter_file": mf, "amount_stated": amount,
        "agency_kind": kind, "department_stated": dept, "claim_type_stated": claim, "decision_stated": decision,
        "pilot_status": "excluded: " + (excluded.get(str(aid)) or rerun.get(str(aid), "re-run: no police marker in the item's record")),
        "evidence": link, "staff_report": u, "staff_report_sha256": sha, "snapshot_row": "", "quote": quote,
        "quote_check": "exact", "sample_round": "d", "agenda_item_id": aid})
for aid in sorted(CC, key=lambda a: (CC[a][0], CC[a][1], CC[a][4], a)):
    (st, gov, pop, gid, date, body, outcome, action, mf, link, tenant, vid, prefix, kind, dept, claim, amount, decision, quote) = CC[aid]
    hit = [u for u, mm in ccmap.items() if f"//{tenant}." in mm["meeting"] and str(mm["item"]) == vid and mm["name"].startswith(prefix)]
    assert len(hit) == 1, (aid, hit)
    u = hit[0]
    text = norm(cctext[u]["text"])
    assert quote in text, (aid, "quote missing")
    n += 1
    rows.append({
        "row_id": f"sr-{n:04d}", "state": st, "government": gov, "population": pop, "gov_id": gid, "platform": "civicclerk",
        "date": date, "body": body, "outcome": outcome, "action": action, "matter_file": mf, "amount_stated": amount,
        "agency_kind": kind, "department_stated": dept, "claim_type_stated": claim, "decision_stated": decision,
        "pilot_status": "excluded: " + (excluded.get(str(aid)) or rerun.get(str(aid), "re-run: no police marker in the item's record")),
        "evidence": link, "staff_report": u.split("?")[0], "staff_report_sha256": cctext[u]["sha"], "snapshot_row": "",
        "quote": quote, "quote_check": "exact", "sample_round": "d", "agenda_item_id": aid})
with open(OUT, "w", newline="") as f:
    w = csv.DictWriter(f, cols)
    w.writeheader()
    w.writerows(rows)
new = [r for r in rows if r["sample_round"] == "d"]
tot = sum(float(re.sub(r"[$,]", "", r["amount_stated"])) for r in new if r["amount_stated"])
print(len(new), "new rows;", f"stated ${tot:,.2f};", len({r['government'] for r in new}), "governments")
