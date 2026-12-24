"""Recount every permit on the page from EPA's raw files, with none of the loader's code.

    python3 -I recount.py BUNDLE.json RAW_DIR

BUNDLE is the wastewater.json that load-wastewater.mjs build writes. RAW_DIR holds the unzipped ICIS_PERMITS.csv and
NPDES_QNCR_HISTORY.csv. Checks the holder, the permit's status and both quarter counts. Exit 1 on
any difference.
"""
import collections, csv, json, sys

bundle = json.load(open(sys.argv[1]))
raw = sys.argv[2]
window = set(bundle["quarters"])
over, late, current = collections.Counter(), collections.Counter(), {}
for r in csv.DictReader(open(f"{raw}/NPDES_QNCR_HISTORY.csv", encoding="latin-1")):
    if r["YEARQTR"] in window:
        over[r["NPDES_ID"]] += int(r["NUME90Q"] or 0) > 0
        late[r["NPDES_ID"]] += int(r["NUMD8090Q"] or 0) > 0
for r in csv.DictReader(open(f"{raw}/ICIS_PERMITS.csv", encoding="latin-1")):
    if r["VERSION_NMBR"] == "0":
        current[r["EXTERNAL_PERMIT_NMBR"]] = r
n = wrong = 0
seen = set()
for part in ("governments", "others"):
    for rows in bundle[part].values():
        for id, _plant, holder, o, l, *_ in rows:
            n += 1
            r = current[id]
            ok = (
                id not in seen
                and (o, l) == (over[id], late[id])
                and r["PERMIT_STATUS_CODE"] in ("EFF", "ADC", "EXP")
                and r["PERMIT_TYPE_CODE"] == "NPD"
                and holder in ("", " ".join(r["PERMIT_NAME"].split()))
            )
            seen.add(id)
            if not ok:
                wrong += 1
                print(id, holder, (o, l), (over[id], late[id]), r["PERMIT_STATUS_CODE"], r["PERMIT_NAME"])
print(f"{n} permits, {wrong} differences")
sys.exit(1 if wrong else 0)
