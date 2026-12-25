# Exploration behind OWNER-RULE.md, not a loader. Compares the email domain and the mailing address EPA
# publishes for a water system with the accepted website and the Census address of each government.
# Prints counts only: no address and no email leaves this script.
#   python3 owner_signals.py SDWA_PUB_WATER_SYSTEMS.csv Govt_Units_2022_Final.xlsx odw-governments.csv odw-water.csv owner-labels.json
import collections, csv, json, re, sys
import openpyxl

systems_csv, gus_xlsx, directory_csv, water_csv, labels_json = sys.argv[1:]
wb = openpyxl.load_workbook(gus_xlsx, read_only=True)


def sheet(name):
    rows = wb[name].iter_rows(values_only=True)
    head = [str(x) for x in next(rows)]
    return [{k: "" if v is None else str(v) for k, v in zip(head, r)} for r in rows]


ABBR = dict(
    p.split(":")
    for p in "STREET:ST AVENUE:AVE ROAD:RD DRIVE:DR BOULEVARD:BLVD HIGHWAY:HWY LANE:LN NORTH:N SOUTH:S EAST:E WEST:W COURT:CT PLACE:PL SQUARE:SQ ROUTE:RTE RT:RTE PARKWAY:PKWY CIRCLE:CIR".split()
)


def address(a):
    a = re.sub(r"\bP\.?\s*O\.?\s*(BOX|DRAWER)\b", "PO BOX", a.upper())
    a = re.sub(r"\b(SUITE|STE|ROOM|RM|FLOOR|FL|UNIT|BLDG)\b.*$", "", re.sub(r"[^A-Z0-9 ]", " ", a))
    return " ".join(ABBR.get(w, w) for w in a.split())


def addresses(r, one, two, zip_):
    return {(x, r[zip_][:5]) for x in (address(r[one]), address(r[two])) if re.search(r"\d", x)}


def host(url):
    m = re.match(r"https?://([^/:?#]+)", url.lower())
    return re.sub(r"^www\d?\.", "", m.group(1)) if m else ""


by_domain, by_address = collections.defaultdict(set), collections.defaultdict(set)
for g in csv.DictReader(open(directory_csv)):
    if g["website_status"] == "found" and g["website_url"]:
        by_domain[host(g["website_url"])].add(g["government_id"])
for g in sheet("General Purpose"):
    if g["IS_ACTIVE"] == "Y":
        for a in addresses(g, "ADDRESS1", "ADDRESS2", "ZIP"):
            by_address[a].add(g["CENSUS_ID_PID6"].zfill(6))

ours = {r["pwsid"]: r["government_id"] for r in csv.DictReader(open(water_csv))}
labels = json.load(open(labels_json))
count = collections.Counter()
for s in csv.DictReader(open(systems_csv, encoding="utf8")):
    if (s["PWS_ACTIVITY_CODE"], s["PWS_TYPE_CODE"]) != ("A", "CWS") or s["OWNER_TYPE_CODE"] not in ("L", "M"):
        continue
    k = s["PWSID"]
    found = {
        "email": by_domain.get(s["EMAIL_ADDR"].lower().split("@")[-1].strip(), set()),
        "address": set().union(*(by_address.get(a, set()) for a in addresses(s, "ADDRESS_LINE1", "ADDRESS_LINE2", "ZIP_CODE"))),
    }
    for signal, govs in found.items():
        if len(govs) != 1:
            continue
        g = next(iter(govs))
        now = "same as our link" if g == ours[k] else "another than our link" if ours[k] else "no link today"
        count[signal, "all systems", now] += 1
        if k in labels:
            state = "linked" if ours[k] else "unlinked"
            count[signal, f"judged, {state}", "right" if labels[k] == g else "wrong"] += 1
for key, n in sorted(count.items()):
    print(*key, n, sep=" | ")
