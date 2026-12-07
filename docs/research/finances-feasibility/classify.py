"""Classify scan.json into where each sampled government publishes its annual financial report
(ACFR / audit) and adopted budget. Automatic rules first, then hand overrides (OVERRIDES), each
with the reason and where it was checked. Writes sample_results.csv and prints the summary tables.
Usage: python3 -I classify.py sample.csv scan.json sample_results.csv
"""
import csv, json, re, sys, collections

UPLOAD_PATH = re.compile(r"/(20\d\d)/(0[1-9]|1[0-2])/")  # WordPress /2023/05/ is a month, not a FY range
YEAR = re.compile(r"(?<!\d)(20[0-3]\d)(?:\s*[-–]\s*(20[0-3]\d|[0-3]\d))?(?!\d)|\bFY\s?'?([0-3]\d)(?:\s*[-/–]\s*([0-3]\d))?\b", re.I)
NOT_REPORT = re.compile(r"monthly|quarter|utility|internal audit|forms?\b|certification|budget|request", re.I)
CURRENT_ACFR, CURRENT_BUDGET = 2024, 2026

def years(link):
    s = link["text"] + " " + UPLOAD_PATH.sub("/", link["url"])
    out = []
    for a, b, c, d in YEAR.findall(s):
        if a:
            out.append(int(b) if b and len(b) == 4 else (2000 + int(b) if b else int(a)))
        elif c:
            out.append(2000 + int(d or c))
    return [y for y in out if 2005 <= y <= 2028]

# Hand overrides: (field, value, latest_year, how checked). "search" = a site-restricted web search
# on 2026-12-03 found the page; "scan" = read from the links scan.py recorded.
OVERRIDES = {
    "134468": {"acfr": ("current", 2025, "search: cityofrockhill.com/departments/finance/financial-reports lists FY2024-25 ACFR")},
    "207534": {"acfr": ("current", 2025, "search: avondaleaz.gov finance-budget/financials lists FY25 ACFR")},
    "162143": {"acfr": ("current", 2025, "search: kendallcountyil.gov county-annual-audits lists 2025")},
    "106274": {"acfr": ("stale", 2022, "search: fs.ingham.org lists ACFRs to 2022")},
    "186634": {"acfr": ("stale", 2017, "search: buffalony.gov Archive AMID=46 lists CAFRs to FY2017")},
    "167351": {"acfr": ("current", 2025, "search: blueearthcountymn.gov Archive AMID=39 lists ACFR 2020-2025")},
    "193958": {"acfr": ("stale", 2022, "search: orcity.org Archive/44 lists FY2022 CAFR")},
    "202736": {"acfr": ("current", 2025, "search: gloucesterva.gov/financial-services lists FY2025 ACFR"),
               "budget": ("adopted", 2027, "search: gloucesterva.gov/financial-services lists FY27 adopted budget book")},
    "184861": {"acfr": ("none_seen", None, "search: no city audit on cityofchubbuck.us, only urban-renewal agency")},
    "107446": {"acfr": ("none_seen", None, "search: nothing on cityofflowood.com")},
    "166458": {"acfr": ("index_only", None, "search: Accounting Department page links 'Financial Statements (Annual Audits)'")},
    "211204": {"acfr": ("stale", 2023, "search: storeycounty.org/258 posts audits to FY2023; FY2025 audit in Dec 2025 minutes only")},
    "108127": {"acfr": ("none_seen", None, "scan: only a utility billing audit, not the city's financial report")},
    "133449": {"acfr": ("none_seen", None, "scan: audit forms for vendors, not the county's report")},
    "185079": {"acfr": ("current", 2026, "scan: 26-...-Final-Audit-Aurora-Township.pdf (FY ends March 2026)")},
    "173610": {"acfr": ("none_seen", None, "scan: internal audit page only")},
    "123159": {"acfr": ("index_only", None, "scan: Financial Reporting page found, only quarterly reports read")},
    "161362": {"acfr": ("current", 2025, "search: news release points to the 2025 ACFR at coloradosprings.gov/ACFR")},
    "184124": {"acfr": ("current", 2025, "search: weld.gov Accounting-Department/Annual-Report/2025-Annual-Report")},
    "109165": {"acfr": ("stale", 2022, "search: waynetownship.com posts 2022 audit PDF; 2024-25 audits only in resolutions")},
    "202588": {"acfr": ("none_seen", None, "search: nothing on warrencountytn.gov (TN Comptroller posts county audits)")},
    "130846": {"acfr": ("current", 2024, "search: southamboynj.gov/_Content/pdf/budgets/2024-Audit.pdf")},
    "193709": {"acfr": ("current", 2025, "search: 2025 Annual Town Report with financial statements on swanzeynh.gov")},
    "167517": {"acfr": ("none_seen", None, "search: 2025 audit presented to council (Aug 2026 agenda), report not posted")},
    "172278": {"acfr": ("none_seen", None, "search: nothing on co.wyandot.oh.us (Ohio Auditor of State posts county audits)")},
}

def main(sample, scan, out):
    meta = {r["government_id"]: r for r in csv.DictReader(open(sample))}
    rows = []
    for r in json.load(open(scan)):
        m = meta[r["government_id"]]
        statuses = set(r["pages"].values())
        if not m["website_url"]:
            acfr, budget = ("no_site", None, ""), ("no_site", None, "")
        elif r["pages"] and statuses <= {"robots", "http_403"} or (not r["acfr_links"] and not r["budget_links"] and statuses & {"robots", "http_403"}):
            acfr, budget = ("unreadable", None, "robots/403"), ("unreadable", None, "robots/403")
        else:
            reps = [l for l in r["acfr_links"] if not NOT_REPORT.search(l["text"] + " " + l["url"][-80:])]
            ys = [y for l in reps for y in years(l)]
            if ys:
                acfr = ("current" if max(ys) >= CURRENT_ACFR else "stale", max(ys), "scan")
            elif reps:
                acfr = ("index_only", None, "scan")
            else:
                acfr = ("none_seen", None, "scan")
            docs = [l for l in r["budget_links"] if (l["doc"] or l["adopted"] or re.search(r"\.xlsx?($|\?)", l["url"], re.I)) and not l["not_adopted"]]
            cur = [(max(years(l)), l) for l in docs if years(l) and max(years(l)) >= CURRENT_BUDGET]
            if cur:
                y, l = max(cur, key=lambda t: (t[0], t[1]["adopted"]))
                budget = ("adopted" if l["adopted"] else "unlabeled", y, "scan")
            elif r["budget_links"]:
                budget = ("older_or_proposed", None, "scan")
            else:
                budget = ("none_seen", None, "scan")
        o = OVERRIDES.get(r["government_id"], {})
        acfr = o.get("acfr", acfr); budget = o.get("budget", budget)
        rows.append({**{k: m[k] for k in ("government_id", "name", "gov_type", "state", "population", "band", "website_status")},
                     "acfr_own": acfr[0], "acfr_year": acfr[1] or "", "acfr_how": acfr[2],
                     "budget_own": budget[0], "budget_year": budget[1] or "", "budget_how": budget[2]})
    rows.sort(key=lambda x: (x["band"], x["name"]))
    with open(out, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0])); w.writeheader(); w.writerows(rows)
    for field, cats in (("acfr_own", ["current", "stale", "index_only", "none_seen", "unreadable", "no_site"]),
                        ("budget_own", ["adopted", "unlabeled", "older_or_proposed", "none_seen", "unreadable", "no_site"])):
        print(f"\n| Band | " + " | ".join(cats) + " |")
        print("| --- | " + " | ".join("--:" for _ in cats) + " |")
        bands = sorted({x["band"] for x in rows}) + ["all"]
        for b in bands:
            c = collections.Counter(x[field] for x in rows if b == "all" or x["band"] == b)
            print(f"| {b} | " + " | ".join(str(c[k]) for k in cats) + " |")
        pop = sum(int(x["population"]) for x in rows)
        c = collections.Counter()
        for x in rows: c[x[field]] += int(x["population"])
        print("| % of sample pop | " + " | ".join(f"{100*c[k]/pop:.1f}" for k in cats) + " |")

if __name__ == "__main__":
    main(*sys.argv[1:])
