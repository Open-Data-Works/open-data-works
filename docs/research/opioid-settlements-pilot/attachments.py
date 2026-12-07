"""Attachments of the 11 CivicClerk items set aside as "opioid; record does not say settlement".

    python3 attachments.py MEETINGS_DIR FILES_DIR     # writes attachments_check.csv

MEETINGS_DIR: check-fetch.mjs output of the items' meeting records
(https://<tenant>.api.civicclerk.com/v1/Meetings/<id>), re-read 2026-12-03 for fresh file links.
FILES_DIR: check-fetch.mjs output of those links (civicclerk.blob.core.windows.net; signed links
expire in a day, so the CSV keeps the link without its signature). Scanned PDFs are read with
tesseract (pdftoppm -r 150, first 12 pages). Each finding below quotes the file; the script checks
that the quote is in the file's text. Quotes leave out names and contact details of people.
"""

import csv
import hashlib
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).parent
MEET, FILES = Path(sys.argv[1]), Path(sys.argv[2])

ITEMS = {  # agenda_items.id -> CivicClerk agenda object item id
    16045: 5051, 18630: 16366, 22602: 31622, 225152: 18683, 225627: 6250, 230565: 57976,
    233577: 13046, 233579: 13080, 235460: 12087, 235464: 12168, 236224: 12710,
}
# (agenda item id, CivicClerk file id) -> (finding, quote). Files not listed: read, nothing on
# the money's source.
FINDINGS = {
    (16045, 6080): ("settlement_stated",
                    "the City of Turlock receives opioid settlement funds restricted to opioid "
                    "remediation activities"),
    (16045, 6075): ("settlement_stated",
                    "The City receives funds through national opioid settlements"),
    (16045, 6076): ("settlement_stated",
                    "The City receives funds through national opioid settlements"),
    (16045, 6079): ("settlement_stated",
                    "The City receives funds through national opioid settlements"),
    (233577, 10428): ("federal_grant_stated", "Rural Communities Opioid Response Program (RCORP)"),
    (233577, 10429): ("federal_grant_stated", "RURAL COMMUNITIES OPIOID RESPONSE PROGRAM"),
    (233579, 10415): ("federal_grant_stated", "RURAL COMMUNITIES OPIOID RESPONSE PROGRAM"),
    (233579, 10420): ("federal_grant_stated", "Rural Communities Opioid Response Program (RCORP)"),
    (233579, 10421): ("federal_grant_stated", "Rural Communities Opioid Response Program (RCORP)"),
    (235464, 5882): ("settlement_stated",
                     "Family Treatment Room and Board Expenses Using Opioid Settlement"),
    (236224, 6016): ("settlement_stated", "Opioid Settlement Written Update"),
}


def norm(s):
    return re.sub(r"\s+", " ", s).strip().lower()


def text_of(path):
    t = subprocess.run(["pdftotext", str(path), "-"], capture_output=True, text=True).stdout
    if len(t.split()) > 50:
        return t, "pdftotext"
    with tempfile.TemporaryDirectory() as d:
        subprocess.run(["pdftoppm", "-r", "150", "-png", "-l", "12", str(path), f"{d}/p"], check=True)
        t = "".join(
            subprocess.run(["tesseract", str(p), "-"], capture_output=True, text=True).stdout
            for p in sorted(Path(d).glob("p*.png")))
    return t, "tesseract"


# attachment lists from the meeting records
atts = {}
for e in json.load(open(MEET / "fetch.json")):
    if e["outcome"] != "fetched":
        continue

    def walk(o, url=e["url"]):
        if isinstance(o, dict):
            if o.get("id") in ITEMS.values() and "attachmentsList" in o:
                atts[o["id"]] = [(a["id"], a["fileName"], a["pdfVersionFullPath"].split("?")[0])
                                 for a in o.get("attachmentsList") or []]
            for v in o.values():
                walk(v)
        elif isinstance(o, list):
            for v in o:
                walk(v)

    walk(json.load(open(MEET / e["file"])))

files = {e["url"].split("?")[0]: e for e in json.load(open(FILES / "fetch.json"))}
excluded = {int(r["agenda_item_ids"]): r for r in csv.DictReader(open(HERE / "excluded.csv"))
            if r["platform"] == "civicclerk" and r["reason"].startswith("opioid item")}
assert set(excluded) == set(ITEMS), set(excluded) ^ set(ITEMS)

out = []
for aid, vid in ITEMS.items():
    x = excluded[aid]
    base = {"agenda_item_id": aid, "state": x["state"], "government": x["government"],
            "date": x["date"]}
    if not atts.get(vid):
        out.append({**base, "file_id": "", "file_name": "", "file_url": "", "sha256": "",
                    "read_with": "", "finding": "no_attachment", "quote": ""})
        continue
    for fid, fname, url in atts[vid]:
        e = files[url]
        assert e["outcome"] == "fetched", url
        path = FILES / e["file"]
        text, how = text_of(path)
        finding, quote = FINDINGS.get((aid, fid), ("not_stated", ""))
        if quote:
            assert norm(quote) in norm(text), (aid, fid, quote)
        out.append({**base, "file_id": fid, "file_name": fname, "file_url": url,
                    "sha256": hashlib.sha256(path.read_bytes()).hexdigest(), "read_with": how,
                    "finding": finding, "quote": quote})

with open(HERE / "attachments_check.csv", "w", newline="") as f:
    w = csv.DictWriter(f, fieldnames=list(out[0]), lineterminator="\n")
    w.writeheader()
    w.writerows(out)
by_item = {}
for r in out:
    by_item.setdefault(r["agenda_item_id"], set()).add(r["finding"])
from collections import Counter
print(len(out), "files;", Counter(
    "settlement_stated" if "settlement_stated" in f else
    "federal_grant_stated" if "federal_grant_stated" in f else
    "no_attachment" if f == {"no_attachment"} else "not_stated" for f in by_item.values()))
