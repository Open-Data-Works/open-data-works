#!/usr/bin/env python3
"""Claims and settlements pass (2026-12-03): CivicClerk and eScribe items read through their
attachments. Writes claims_pass.csv (findings), claims_funnel.csv (counts) and snapshots.csv (the
attachment files read for a finding, for scripts/research-snapshots.mjs --topic police_settlements).

Input (WORK), built by the session that ran this pass:
  snap/<id>.json      stored agenda answers read back through GET /admin/agenda-items/snapshot/:id
  cands_cc.json       every item in them whose title says claim/settle/judgment/litigation/lawsuit
                      (tools/extract.py), liab.json the liability subset (tools/narrow.py),
                      sel.json the subset with 1-10 attachments
  m1/                 check-fetch.mjs: the CivicClerk meeting records re-read for fresh file links
  att_map.json        fresh link -> (meeting, item, attachment id); a1/ check-fetch of those links,
                      a1/<n>.txt their text (pdftotext; tesseract for scans, listed in scans.txt)
  e1/                 check-fetch of the eScribe attachment links (all walled: 403)

  WORK=dir python3 claims_pass.py
"""
import csv
import hashlib
import html
import json
import os
import re

WORK = os.environ.get("WORK", "/tmp/claude-0/w")
HERE = os.path.dirname(os.path.abspath(__file__))


def norm(s):
    return re.sub(r"\s+", " ", s or "").strip().lower()


def sha(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


# Every finding, read by hand. key: (stored answer id, vendor item id or None for eScribe).
# quote: verbatim from the document named by `doc` ("answer" = the stored platform answer, else the
# attachment's CivicClerk file id). Quotes leave out private people's names unless the agenda title
# prints them.
GOV = {  # gov_id, state, Census name, population, agenda_items.id (blank: the loader kept no row)
    81034: ("161155", "CA", "CITY OF IMPERIAL", 21017, "236468"),
    81071: ("161155", "CA", "CITY OF IMPERIAL", 21017, "236597"),
    14647: ("177181", "WI", "CITY OF WAUSAU", 39575, "27431"),
    38098: ("177079", "WI", "COUNTY OF WINNEBAGO", 171623, ""),
    111928: ("207588", "CA", "TOWN OF MAMMOTH LAKES", 7271, "588576"),
    112022: ("207588", "CA", "TOWN OF MAMMOTH LAKES", 7271, "589166"),
    21280: ("183825", "CA", "CITY OF BAKERSFIELD", 407615, "1484"),
    112398: ("183825", "CA", "CITY OF BAKERSFIELD", 407615, "592146"),
}
MEETING = {  # stored answer -> (date, body, official meeting page)
    81034: ("2026-11-04", "City Council", "https://imperialca.portal.civicclerk.com/event/34/files"),
    81071: ("2026-11-18", "City Council", "https://imperialca.portal.civicclerk.com/event/16/files"),
    14647: ("2026-11-04", "Board of Public Works", "https://wausauwi.portal.civicclerk.com/event/3613/files"),
    38098: ("2026-11-17", "County Board of Supervisors", "https://winnebagocowi.portal.civicclerk.com/event/5352/files"),
    111928: ("2026-02-04", "Town Council", "https://pub-townofmammothlakes.escribemeetings.com/MeetingsCalendarView.aspx/Meeting?Id=0f59f21f-fd55-4675-89c5-8ff7dfa2cf28"),
    112022: ("2026-05-20", "Town Council", "https://pub-townofmammothlakes.escribemeetings.com/MeetingsCalendarView.aspx/Meeting?Id=39e85447-6de8-41da-944e-c94a87d41dc7"),
    21280: ("2026-11-04", "City Council", "https://pub-bakersfield.escribemeetings.com/MeetingsCalendarView.aspx/Meeting?Id=1e08c8c1-33af-410c-8fcc-b75252463c07"),
    112398: ("2026-06-24", "City Council", "https://pub-bakersfield.escribemeetings.com/MeetingsCalendarView.aspx/Meeting?Id=087369db-7ccf-4e6c-812c-072d6a7e1f8a"),
}
FINDINGS = [
    # (answer, vendor item, record_kind, agency_kind, department_stated, claim_type_stated, doc, quote)
    (81034, 2960, "claim_rejected", "police", "Imperial Police Department",
     "stop and seatbelt citation of a passenger with a disability (claim letter)", 1440,
     "involving the Imperial Police Department"),
    (81071, 3087, "claim_rejected", "sheriff", "The Imperial County Sheriff's Office",
     "vehicle collision with a sheriff's truck (claim form)", 1475,
     "County of Imperial, City of Imperial, The Imperial County Sheriff's Office, and Imperial City Police Department"),
    (14647, 9874, "claims_deliberated_closed_session", "police", "not stated (\"Police break in\")",
     "Police break in (2 claims, CLC1192 and CLC1193)", 10339, "Police break in"),
    (38098, 22233, "claim_received", "jail", "Winnebago County Jail",
     "medical care while incarcerated (claim letter)", 8373,
     "failure to properly treat and provide for medical needs while incarcerated in the Winnebago County Jail"),
    (111928, None, "closed_session_listing", "police", "Mammoth Lakes Police Department", "not stated",
     "answer", "v. Mammoth Lakes Police Department (Case No: 25UCM62)"),
    (112022, None, "closed_session_listing", "police", "Mammoth Lakes Police Department", "not stated",
     "answer", "v. Mammoth Lakes Police Department (Case No: 25UCM62)"),
    (21280, None, "closed_session_listing", "police", "Bakersfield Police Department", "not stated",
     "answer", "v. Bakersfield Police Department; City of Bakersfield; Officer"),
    (112398, None, "closed_session_listing", "police", "The Bakersfield Police Department",
     "not stated", "answer", "v. City of Bakersfield and The Bakersfield Police Department"),
]

snaps = {}
for f in os.listdir(f"{WORK}/snap"):
    d = json.load(open(f"{WORK}/snap/{f}"))
    snaps[d["snapshot_id"]] = d
amap = json.load(open(f"{WORK}/att_map.json"))
fetch = {x["url"]: x for x in json.load(open(f"{WORK}/a1/fetch.json"))}
by_att = {a["att_id"]: (u, a) for u, a in amap.items()}
scans = set(os.path.basename(p) for p in open(f"{WORK}/scans.txt").read().split()) \
    if os.path.exists(f"{WORK}/scans.txt") else set()

rows, snapshot_rows = [], []
for n, (ans, vi, kind, agency, dept, ctype, doc, quote) in enumerate(FINDINGS, 1):
    s = snaps[ans]
    gid, st, gov, pop, aid = GOV[ans]
    date, body, page = MEETING[ans]
    title = next(o["title"] for o in json.load(open(f"{WORK}/cands_cc.json"))
                 if o["snap"] == ans and (vi is None or o["vi"] == vi) and
                 (vi is not None or re.search(r"litigation", o["title"], re.I)))
    if doc == "answer":
        # eScribe answers are HTML: the quote is checked against its text (tags removed, entities decoded)
        text = html.unescape(re.sub(r"<[^>]+>", " ", s["body"]))
        src, dsha, method = s["source_url"], hashlib.sha256(s["body"].encode()).hexdigest(), "stored_answer"
    else:
        u, a = by_att[doc]
        x = fetch[u]
        pdf = f"{WORK}/a1/{os.path.basename(x['file'])}"
        txt = pdf.rsplit(".", 1)[0] + ".txt"
        text, src, dsha = open(txt, errors="ignore").read(), a["blob"], sha(pdf)
        method = "tesseract" if os.path.basename(txt) in scans else "pdftotext"
        snapshot_rows.append({"snapshot_id": dsha[:16], "source_file": a["blob"], "sha256": dsha,
                              "bytes": os.path.getsize(pdf), "fetched_at": x.get("fetchedAt", ""),
                              "text_method": method})
    rows.append({
        "row_id": f"cp-{n:04d}", "state": st, "government": gov, "population": pop, "gov_id": gid,
        "platform": "escribe" if "escribe" in s["source"] else "civicclerk", "date": date,
        "body": body, "record_kind": kind, "settled": "no" if kind in ("claim_rejected", "claim_received") else "unclear",
        "agency_kind": agency, "department_stated": dept, "claim_type_stated": ctype,
        "amount_stated": "", "agenda_title": title[:300], "evidence": page,
        "source_document": src, "document_sha256": dsha, "text_method": method, "quote": quote,
        "quote_check": "exact" if norm(quote) in norm(text) else "MISSING",
        "snapshot_row": ans, "snapshot_sha256": hashlib.sha256(s["body"].encode()).hexdigest(),
        "agenda_item_id": aid, "vendor_item_id": vi or "",
    })

cols = list(rows[0])
with open(os.path.join(HERE, "claims_pass.csv"), "w", newline="") as f:
    w = csv.DictWriter(f, cols)
    w.writeheader()
    w.writerows(rows)
with open(os.path.join(HERE, "snapshots.csv"), "w", newline="") as f:
    w = csv.DictWriter(f, list(snapshot_rows[0]))
    w.writeheader()
    w.writerows(snapshot_rows)

# Funnel, from the working files.
cands = json.load(open(f"{WORK}/cands_cc.json"))
liab = json.load(open(f"{WORK}/liab.json"))
sel = json.load(open(f"{WORK}/sel.json"))
e1 = json.load(open(f"{WORK}/e1/fetch.json"))
funnel = [
    ("stored CivicClerk/eScribe answers read", len(snaps)),
    ("items whose title says claim/settle/judgment/litigation/lawsuit", len(cands)),
    ("  of which bill-paying 'claims' (accounts payable)", sum(1 for o in cands if o["ap"])),
    ("liability-type items after removing off-topic and repeats", len(liab)),
    ("  closed-session listings", sum(1 for o in liab if o["closed"])),
    ("items with 1-10 attachments, read", len(sel)),
    ("CivicClerk attachment files fetched and read", sum(1 for x in fetch.values() if x["outcome"] == "fetched")),
    ("  scanned, read by OCR", len(scans)),
    ("eScribe attachment files: walled (403), not read", sum(1 for x in e1 if x["outcome"].startswith("wall"))),
    ("findings with a police, sheriff or jail record", len(rows)),
    ("  of which settlements", sum(1 for r in rows if r["record_kind"] == "settlement")),
]
with open(os.path.join(HERE, "claims_funnel.csv"), "w", newline="") as f:
    w = csv.writer(f)
    w.writerow(["step", "count"])
    w.writerows(funnel)
for k, v in funnel:
    print(f"{v:>6}  {k}")
print("quote checks:", sorted({r["quote_check"] for r in rows}))
