"""State cross-check: the pilot's NC and VA decisions against the states' own published tables.

    python3 crosscheck.py STATE_DIR      # writes state_crosscheck.csv

STATE_DIR holds the state files as fetched with projects/gap-map/scripts/check-fetch.mjs on
2026-12-03 (URLs and sha256 in state_sources.csv), under these names:

    va_awards.pdf     OAA, "Virginia Cities and Counties Awarded Grants", updated 2026-03-18
    va_fy26.pdf       OAA, Grant summaries and recommendations, FY2026 (PP 2026) awards
    va_fy27.pdf       OAA, Grant summaries and recommendations, FY2027 (PP 2027), 2026-06-12
    va_lookup.xlsx    OAA, City and county estimated settlement payments look-up tool, March 2026
    nc_exhibit_g.pdf  NC MOA Exhibit G, local government allocation proportions
    nc_static.xlsx    CORE-NC, estimated payments to local governments FY22-23..FY38-39 (2024-04-19)
    nc_pay_fy26.xlsx  CORE-NC, payments to each local government in FY25-26 (file of 2026-06-01)

Every figure in the output is read from those files by this script. The VA matches are chosen by
hand (MATCHES below) and the script checks that each quoted line of the state's PDF really is
there, in the named government's section, and that the figure quoted is in it. Nothing is
characterised: `check` says only whether a stated amount equals, rounds to or differs from a
figure the state publishes.
"""

import csv
import re
import subprocess
import sys
from pathlib import Path

import openpyxl

HERE = Path(__file__).parent
STATE = Path(sys.argv[1])

EVIDENCE = list(csv.DictReader(open(HERE / "evidence.csv", newline="")))


def pdf_text(name):
    out = subprocess.run(
        ["pdftotext", "-layout", str(STATE / name), "-"], capture_output=True, text=True, check=True
    ).stdout
    return out.split("\f")  # one entry per page


def norm(s):
    return re.sub(r"\s+", " ", s.replace("­", "")).strip()


PDFS = {n: pdf_text(n) for n in ["va_awards.pdf", "va_fy26.pdf", "va_fy27.pdf"]}

# --- VA look-up tool (OAA, March 2026) -------------------------------------------------------
wb = openpyxl.load_workbook(STATE / "va_lookup.xlsx", data_only=True, read_only=True)
VA_DIRECT, VA_PCT = {}, {}
rows = list(wb["Multiyear data for vlookup"].iter_rows(values_only=True))
years = rows[2][1:19]  # 'FY 2022' .. 'FY 2039'
for r in rows[3:]:
    if r and isinstance(r[0], str):
        VA_DIRECT[r[0].strip()] = dict(zip(years, r[1:19]))
for r in wb["table for settlement look up"].iter_rows(values_only=True):
    if r and isinstance(r[0], str) and isinstance(r[1], float):
        VA_PCT[r[0].strip()] = r[1]

# --- NC tables -----------------------------------------------------------------------------
NC_EXG = {}
for line in "".join(pdf_text("nc_exhibit_g.pdf")).splitlines():
    m = re.match(r"\s*([A-Z][A-Za-z.\- ]+?)\s+([0-9.]+)%\s*$", line)
    if m:
        NC_EXG[m.group(1).strip()] = float(m.group(2))
wb = openpyxl.load_workbook(STATE / "nc_static.xlsx", data_only=True, read_only=True)
NC_EST = {}
for r in list(wb.active.iter_rows(values_only=True))[3:]:
    if r and isinstance(r[0], str) and isinstance(r[1], float):
        NC_EST[r[0].strip().replace("City of ", "")] = {
            "pct": r[1], "fy25_26": r[6], "fy26_27": r[7]}
wb = openpyxl.load_workbook(STATE / "nc_pay_fy26.xlsx", data_only=True, read_only=True)
NC_PAID = {}
for r in list(wb.active.iter_rows(values_only=True))[3:]:
    if r and isinstance(r[0], str) and isinstance(r[3], (int, float)):
        p = NC_PAID.setdefault(r[0].strip(), {"total": 0.0, "n": 0, "last": None})
        p["total"] += r[3]
        p["n"] += 1
        p["last"] = max(p["last"] or r[4], r[4])


def nc_names(gov):
    """Evidence name -> (Exhibit G / estimate name, payment-file name)."""
    kind, name = re.match(r"(COUNTY|CITY|TOWN) OF (.+)", gov).groups()
    name = name.title()
    return name, f"{name} {kind.title()}"


def va_name(gov):
    kind, name = re.match(r"(COUNTY|CITY) OF (.+)", gov).groups()
    return f"{name.title().replace(' Of ', ' of ')} {'County' if kind == 'COUNTY' else 'City'}"


# --- VA hand matches: row_id -> (check, pdf, section header, [quoted lines], figure, label) ---
# `section` is the government whose block the line sits in (the award list groups projects
# under each fiscal agent); None = anywhere in the page that holds the lines.
MATCHES = {
    "os-0207": ("project_listed", "va_awards.pdf", "Richmond City",
                ["Chesterfield Recovery Academy Outreach and Transportation $8,520"], "",
                "OAA cooperative project, fiscal agent Chesterfield County; Richmond City's line"),
    "os-0208": ("amount_differs", "va_awards.pdf", "Richmond City",
                ["Expansion of Project Recover $12,789"], "12789",
                "OAA award list, Richmond City's line for Hanover County's Project Recover "
                "(total awards since 2023)"),
    "os-0209": ("amount_rounds_to", "va_awards.pdf", "Richmond City",
                ["Chesterfield Recovery Academy Outreach and Transportation $8,520"], "8520",
                "OAA award list, Richmond City's line (total since 2023, whole dollars)"),
    "os-0210": ("amount_equals", "va_awards.pdf", "Richmond City",
                ["Operation STOP! City of Richmond $619,950"], "619950",
                "OAA award list, Operation STOP! City of Richmond"),
    "os-0211": ("amount_equals", "va_awards.pdf", "Richmond City",
                ["Sub-awards to nonprofits based on highest need identified by data $100,000"],
                "100000", "OAA award list, Richmond City sub-awards to nonprofits"),
    "os-0212": ("amount_equals", "va_fy26.pdf", None,
                ["Richmond Harm Reduction Vending",
                 "$64,217 $94 $11,550 $29,690 $64,311 $41,240"], "41240",
                "OAA FY2026 recommendations, Harm Reduction Vending Machines, total PP 2026 award "
                "($11,550 individual + $29,690 gold standard)"),
    "os-0213": ("project_listed", "va_awards.pdf", "Richmond City",
                ["Hospital Liaisons - PPW $10,000"], "",
                "OAA cooperative project Hospital Liaisons - PPW, fiscal agent Henrico County; "
                "Richmond City's line"),
    "os-0214": ("project_listed", "va_awards.pdf", "Richmond City",
                ["Regional Recovery Day $2,500"], "",
                "OAA cooperative project Regional Recovery Day, fiscal agent Henrico County; "
                "Richmond City's line"),
    "os-0215": ("amount_equals", "va_awards.pdf", "Richmond City",
                ["Hospital Liaisons - PPW $10,000"], "10000",
                "OAA award list, Richmond City's line for Henrico County's Hospital Liaisons - PPW"),
    "os-0216": ("amount_equals", "va_awards.pdf", "Richmond City",
                ["Regional Recovery Day $2,500"], "2500",
                "OAA award list, Richmond City's line for Henrico County's Regional Recovery Day"),
    "os-0223": ("amount_equals", "va_fy27.pdf", None,
                ["Housing Stabilization for Substance Impacted",
                 "$639,024 $0 $64,408 $0 $703,432", "Partners: Colonial Heights City, Richmond City"],
                "64408",
                "OAA FY2027 recommendations (new cooperative awards), Chesterfield County Housing "
                "Stabilization: PP 2027 individual-distribution match $64,408 of $703,432"),
    "os-0206": ("project_listed", "va_fy27.pdf", None,
                ["Blue Ridge Regional Jail Authority Recovery and",
                 "$0 $661,233 $35,530 $0 $696,763",
                 "Partners: Amherst County, Appomattox County, Campbell County, Lynchburg City"], "",
                "OAA FY2027 recommendations (new cooperative awards), fiscal agent Bedford County, "
                "total PP 2027 award $696,763; Lynchburg City a partner"),
    # Re-run after the 2026 backfill (2026-12-03): the new VA rows that name an OAA project or
    # grant, matched by hand the same way.
    "os-0468": ("project_listed", "va_fy27.pdf", None,
                ["Blue Ridge Regional Jail Authority Recovery and",
                 "$0 $661,233 $35,530 $0 $696,763",
                 "Partners: Amherst County, Appomattox County, Campbell County, Lynchburg City"], "",
                "OAA FY2027 recommendations (new cooperative awards), fiscal agent Bedford County, "
                "total PP 2027 award $696,763; Lynchburg City a partner"),
    "os-0469": ("project_listed", "va_fy27.pdf", None,
                ["Blue Ridge Regional Jail Authority Recovery and",
                 "$0 $661,233 $35,530 $0 $696,763",
                 "Partners: Amherst County, Appomattox County, Campbell County, Lynchburg City"], "",
                "OAA FY2027 recommendations (new cooperative awards), fiscal agent Bedford County, "
                "total PP 2027 award $696,763; Lynchburg City a partner"),
    "os-0471": ("gov_listed", "va_awards.pdf", "Roanoke City",
                ["Harm Reduction $51,000"], "",
                "OAA award list: 11 projects under Roanoke City; the local item names no project or amount"),
    "os-0473": ("gov_listed", "va_awards.pdf", "Roanoke City",
                ["Harm Reduction $51,000"], "",
                "OAA award list: 11 projects under Roanoke City; the local item names no project or amount"),
    "os-0475": ("gov_listed", "va_awards.pdf", "Chesterfield County",
                ["Chesterfield County SUD Subgrants $500,000"], "",
                "OAA award list: 9 projects under Chesterfield County; the local item names no project or amount"),
    "os-0477": ("gov_listed", "va_awards.pdf", "Chesterfield County",
                ["Chesterfield County SUD Subgrants $500,000"], "",
                "OAA award list: 9 projects under Chesterfield County; the local item names no project or amount"),
    "os-0480": ("amount_equals", "va_fy27.pdf", None,
                ["Outreach and Marketing", "$7,511 $0 $26,631 $21,326 $7,511 $47,957 $0",
                 "Partners: Williamsburg City, York County, Poquoson"], "47957",
                "OAA FY2027 recommendations, James City County's Outreach and Marketing of "
                "CSB-offered SUD Services: total PP 2027 award $47,957 (the local item names "
                "Colonial Behavioral Health, the CSB, and the Historic Triangle Drug Prevention Coalition)"),
    "os-0203": ("gov_listed", "va_awards.pdf", "Harrisonburg City",
                ["Peer Recovery Center $368,476"], "",
                "OAA award list: Harrisonburg City is fiscal agent for 4 projects; the local item "
                "names no project or amount"),
}
# National-settlement acceptances compared with the look-up tool's direct-distribution estimate.
VA_DIRECT_ROWS = {"os-0219", "os-0220", "os-0222"}
# Isle of Wight is on the OAA list of counties that had not applied (as of 2026-03-18).
NOT_APPLIED_LINE = "Isle of Wight County"


def section(pages, header):
    """Text of `header`'s block in the award list: from its heading line to the next heading."""
    lines = "\n".join(pages).splitlines()
    out, on = [], False
    for ln in lines:
        head = re.match(r"^\s{0,4}([A-Z][A-Za-z.&' ]+ (County|City))\s*$", ln)
        if head:
            on = head.group(1) == header
            continue
        if on:
            out.append(ln)
    return norm("\n".join(out))


def locate(pdf, header, quotes):
    pages = PDFS[pdf]
    if header:
        text = section(pages, header)
        for q in quotes:
            assert norm(q) in text, (pdf, header, q)
        page = next(i + 1 for i, p in enumerate(pages) if header in p and norm(quotes[0]) in norm(p))
        return page
    for i, p in enumerate(pages):
        if all(norm(q) in norm(p) for q in quotes):
            return i + 1
    raise AssertionError((pdf, quotes))


def money(v):
    return f"{float(v):.2f}" if v not in ("", None) else ""


out = []
for e in EVIDENCE:
    if e["state"] not in ("NC", "VA"):
        continue
    amt = e["amount_stated"]
    row = {
        "row_id": e["row_id"], "state": e["state"], "government": e["government"],
        "cls": e["cls"], "date": e["date"], "amount_stated": amt,
        "check": "", "state_figure": "", "state_figure_label": "", "state_file": "",
        "state_ref": "", "state_allocation_pct": "", "state_payments_fy": "",
        "state_payments_label": "", "note": "",
    }
    if e["state"] == "NC":
        exg, payname = nc_names(e["government"])
        if exg not in NC_EXG:  # re-run: Chapel Hill is in none of the three NC tables
            assert exg not in NC_EST and payname not in NC_PAID and e["cls"] == "participation", exg
            row.update(check="not_covered", state_file="nc_exhibit_g.pdf; nc_pay_fy26.xlsx; nc_static.xlsx",
                       note=f"joining a new settlement; {payname} is not listed in Exhibit G, the "
                            "FY25-26 payment file or the estimate file")
            out.append(row)
            continue
        est = NC_EST[exg]
        paid = NC_PAID[payname]
        row["state_allocation_pct"] = f"{NC_EXG[exg]:.6f}"
        row["state_payments_fy"] = money(paid["total"])
        row["state_payments_label"] = (
            f"FY25-26 payments to {payname}: {paid['n']} payments, last "
            f"{paid['last']:%Y-%m-%d} (nc_pay_fy26.xlsx)")
        row["state_file"] = "nc_exhibit_g.pdf; nc_pay_fy26.xlsx; nc_static.xlsx"
        row["state_ref"] = f"Exhibit G line '{exg}'; payment rows for '{payname}'; estimate row '{exg}'"
        notes = [f"2024 estimate of FY25-26 payments {money(est['fy25_26'])}, FY26-27 "
                 f"{money(est['fy26_27'])} (nc_static.xlsx)"]
        if abs(est["pct"] * 100 - NC_EXG[exg]) > 1e-6:
            notes.append(
                f"estimate file share {est['pct'] * 100:.4f}% differs from Exhibit G "
                f"{NC_EXG[exg]:.4f}%; the file's footnote says it includes municipalities' "
                "reallocation to their county")
        if e["cls"] == "participation":
            row["check"] = "not_covered"
            notes.insert(0, "the state tables record payments under settlements already in force, "
                            "not a government's decision to join a new one")
        else:
            row["check"] = "gov_listed"
            notes.insert(0, "NC publishes no per-decision table; CORE-NC's local spending data "
                            "(Tableau) and report library were not readable (state_sources.csv)")
        row["note"] = "; ".join(notes)
    else:
        name = va_name(e["government"])
        row["state_allocation_pct"] = f"{VA_PCT[name] * 100:.6f}" if name in VA_PCT else ""
        fy26 = VA_DIRECT[name]["FY 2026"]
        row["state_payments_fy"] = money(fy26)
        row["state_payments_label"] = f"estimated FY2026 direct distribution to {name} (va_lookup.xlsx)"
        rid = e["row_id"]
        if rid in MATCHES:
            check, pdf, header, quotes, fig, label = MATCHES[rid]
            page = locate(pdf, header, quotes)
            row.update(check=check, state_figure=money(fig) if fig else "", state_figure_label=label,
                       state_file=pdf, state_ref=f"page {page}: " + " / ".join(quotes))
            if check == "amount_equals":
                assert abs(float(amt) - float(fig)) < 0.005, rid
            if check == "amount_rounds_to":
                assert round(float(amt)) == float(fig) and float(amt) != float(fig), rid
            if check == "amount_differs":
                assert abs(float(amt) - float(fig)) >= 1, rid
                row["note"] = (f"the local item accepts {amt}; no figure of {amt} for this project "
                               "was found in the OAA award list or the FY2026/FY2027 recommendations")
        elif rid in VA_DIRECT_ROWS:
            ests = {y: v for y, v in VA_DIRECT[name].items() if v}
            hit = [y for y, v in ests.items() if abs(v - float(amt)) < 0.005]
            near = [y for y, v in ests.items() if round(v) == round(float(amt))]
            row["state_file"] = "va_lookup.xlsx"
            row["state_ref"] = f"sheet 'Multiyear data for vlookup', row '{name}', direct distributions"
            if hit:
                row.update(check="amount_equals", state_figure=money(ests[hit[0]]),
                           state_figure_label=f"estimated {hit[0]} direct distribution")
            elif near:
                row.update(check="amount_rounds_to", state_figure=money(ests[near[0]]),
                           state_figure_label=f"estimated {near[0]} direct distribution")
            else:
                row["check"] = "no_equal_figure"
                row["note"] = "estimates FY2022-FY2027: " + ", ".join(
                    f"{y} ${v:,.2f}" for y, v in list(ests.items())[:6])
        elif e["cls"] == "litigation":  # re-run: a closed session on the opioid litigation
            row["check"] = "not_covered"
            row["note"] = ("a closed session on the litigation; the OAA tables record awards and "
                           "payments, not litigation")
        elif e["cls"] == "participation":
            row["check"] = "not_covered"
            row["note"] = ("the OAA tables record awards and payments under settlements in force, "
                           "not a government's decision to join a new one")
            if name == NOT_APPLIED_LINE:
                assert NOT_APPLIED_LINE in PDFS["va_awards.pdf"][0]
                row["note"] += ("; the OAA award list (2026-03-18, page 1) lists Isle of Wight County "
                                "among the counties that had not yet applied for an individual OAA grant or a regional cooperative grant")
        else:
            row["check"] = "not_comparable"
            row["note"] = ("spending of a locality's direct distributions is not in a VA table we "
                           "could read; the OAA grants dashboard answered 401 (state_sources.csv)")
    out.append(row)

with open(HERE / "state_crosscheck.csv", "w", newline="") as f:
    w = csv.DictWriter(f, fieldnames=list(out[0]), lineterminator="\n")
    w.writeheader()
    w.writerows(out)
from collections import Counter
print(len(out), "rows", Counter(r["check"] for r in out))
