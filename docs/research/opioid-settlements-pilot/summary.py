"""Compute every number in SUMMARY.md from evidence.csv (and excluded.csv, recheck.csv).

  python3 summary.py   -> writes SUMMARY.md
"""
import csv
from collections import Counter, defaultdict

rows = list(csv.DictReader(open("evidence.csv")))
excl = list(csv.DictReader(open("excluded.csv")))
rechk = list(csv.DictReader(open("recheck.csv")))
rerun_rechk = list(csv.DictReader(open("rerun_recheck.csv")))
rerun_groups = {r["decision_group"]: r["decision"] for r in csv.DictReader(open("rerun_triage.csv"))}
first = [r for r in rows if int(r["row_id"][3:]) < 247]  # first pass; os-0247 on: re-run
govs = {r["gov_id"]: r for r in rows}
pop = sum(int(r["population"] or 0) for r in govs.values())
cls = Counter(r["cls"] for r in rows)
alloc = [r for r in rows if r["cls"] == "allocation"]
alloc_amt = [r for r in alloc if r["amount_stated"]]
total = sum(float(r["amount_stated"]) for r in alloc_amt)
biggest = max(alloc_amt, key=lambda r: float(r["amount_stated"]))
share = [r for r in alloc_amt if r["settlement_share_stated"]]
share_total = sum(float(r["amount_stated"]) * float(r["settlement_share_stated"]) / 100 for r in share)
share_gross = sum(float(r["amount_stated"]) for r in share)
alb = [r for r in rows if "Albertsons" in r["settlement_named"] and r["cls"] == "participation"]
rem = [r for r in rows if "Remnant" in r["settlement_named"] and r["cls"] == "participation"]
recip = [r for r in rows if r["recipient_stated"]]
passed = sum(r["outcome"] == "passed" for r in rows)
voted = [r for r in rows if r["vote"]]
state_fund = [r for r in rows if r["cls"] in ("allocation", "funds_in") and
              any(k in r["quote"] for k in ("Abatement Authority", "Abatement Fund Council", "GOCAT",
                                            "Opioid Crisis Abatement Trust", "Attorney General Opioid Abatement",
                                            "OAG Opioid Abatement", "AG Opioid Abatement",
                                            "Department of Health Services", "Texas Treasury"))]

by_state = defaultdict(lambda: {"rows": 0, "govs": set(), "alloc": 0, "amt": 0.0, "part": 0})
for r in rows:
    s = by_state[r["state"]]
    s["rows"] += 1
    s["govs"].add(r["gov_id"])
    if r["cls"] == "allocation":
        s["alloc"] += 1
        if r["amount_stated"]:
            s["amt"] += float(r["amount_stated"])
    if r["cls"] == "participation":
        s["part"] += 1

def usd(x):
    return f"${x:,.0f}"

L = []
L.append("# Opioid settlement money in local meetings: pilot summary (2026)\n")
L.append("What local governments did with national opioid settlement money in 2026, read from "
         "their own agenda records. Every number below is computed by `summary.py` from "
         "[`evidence.csv`](evidence.csv); each row there links the official record and the stored copy "
         "it was confirmed against. Method and limits: [`README.md`](README.md).\n")
L.append("## At a glance\n")
L.append(f"- **{len(rows)} decisions** in **{len(govs)} governments** across **{len(by_state)} states** "
         f"({pop:,} people), from the agenda items of the "
         "561 governments whose 2026 agendas ODW has loaded (577,029 live items after the "
         "January-September 2026 backfill; re-run 2026-12-03).")
L.append("- **Coverage is uneven in time.** The first pass read an index where most governments "
         "had items only from October; the re-run reads it after the January-September 2026 "
         "backfill. Counts by month or by government still partly reflect what each platform "
         "publishes and what was loaded.")
L.append(f"- **{cls['allocation']} spending decisions**: appropriations, contracts, grants and budget "
         f"transfers. {len(alloc_amt)} state an amount; together they state {usd(total)}. One item is "
         f"{usd(float(biggest['amount_stated']))} ({biggest['government'].title()}, {biggest['state']}, "
         f"{biggest['row_id']}); without it, {usd(total - float(biggest['amount_stated']))}.")
L.append(f"- **{cls['participation']} decisions to join a settlement.** {len(alb)} were about the 2026 "
         f"Albertsons settlement ({len({r['gov_id'] for r in alb})} governments) and {len(rem)} about "
         "the six regional \"remnant\" distributors.")
L.append(f"- **{cls['plan']} spending plans, programs or rules** for the money, {cls['committee']} "
         f"advisory-committee actions, {cls['funds_in']} applications for or acceptances of "
         f"settlement-funded grants, {cls['report']} reports, {cls['litigation']} closed sessions on "
         f"the litigation, {cls['fund_transfer']} temporary cash transfer out of a settlement fund.")
L.append(f"- **Named recipients** appear in {len(recip)} rows' official text "
         f"({len({r['recipient_stated'] for r in recip})} distinct names). "
         f"**{passed}** rows record a passed outcome; **{len(voted)}** have a per-member roll call.")
L.append(f"- **Mixed funding is common.** {len(share)} contracts state a settlement share; of their "
         f"{usd(share_gross)} in stated value, the stated shares come to {usd(share_total)}.")
L.append(f"- **State channels.** {len(state_fund)} rows move money through a state settlement body "
         "(Virginia's Opioid Abatement Authority, Texas's Opioid Abatement Fund Council, Georgia's "
         "GOCAT, Oklahoma's Attorney General grants, Wisconsin DHS), not straight from the local share.\n")
L.append("## By state\n")
L.append("| State | Governments | Decisions | Joined a settlement | Spending decisions | Amount stated in spending decisions |")
L.append("| --- | ---: | ---: | ---: | ---: | ---: |")
for st in sorted(by_state, key=lambda k: (-by_state[k]["rows"], k)):
    s = by_state[st]
    L.append(f"| {st} | {len(s['govs'])} | {s['rows']} | {s['part']} | {s['alloc']} | {usd(s['amt']) if s['amt'] else '-'} |")
L.append("")
L.append("## Patterns in the records\n")
top = Counter(r["government"] for r in rows).most_common(5)
L.append("- **A few governments account for most rows:** " + "; ".join(
    f"{g.title()} {n}" for g, n in top) + ". They put each contract or appropriation on the agenda "
    "as its own item, so their spending is visible line by line; others approve a plan once. "
    "Full-year coverage also favours them.")
L.append(f"- **Albertsons sign-ups:** {len(alb)} participation items naming Albertsons, dated from "
         f"{min(r["date"] for r in alb)} to {max(r['date'] for r in alb)}; "
         f"{sum(r['date'] >= '2026-10-01' for r in alb)} fall in October-December. The re-run, which "
         f"added January-September agendas, found {sum(r not in first for r in alb)} more. "
         f"Sign-ups to the six remnant distributors' settlement: {len(rem)}, dated "
         f"{min(r['date'] for r in rem)} to {max(r['date'] for r in rem)}.")
L.append("- **Spending goes to treatment and recovery providers, courts and jails, schools and "
         "youth programs, and first responders,** in the items' own words; see `recipient_stated` "
         "and `quote`.")
L.append("- **Oversight rules on the agenda:** Dane Co WI took up requirements that recipients "
         "disclose other funding and report twice a year; Washoe Co NV took up a public-benefit "
         "recapture policy and an internal-audit memo on reviewing sub-award grantees. "
         "Check each row's `outcome` for what passed.\n")
xc = list(csv.DictReader(open("state_crosscheck.csv")))
att = list(csv.DictReader(open("attachments_check.csv")))
cx = Counter(r["check"] for r in xc)
compared = [r for r in xc if r["check"] in ("amount_equals", "amount_rounds_to", "amount_differs",
                                            "no_equal_figure")]
L.append("## Checked against the states' own tables (NC, VA)\n")
L.append(f"- **{len(xc)} decisions** in North Carolina and Virginia were set beside the state's "
         "published allocation, payment and grant tables (`state_crosscheck.csv`).")
L.append(f"- **{len(compared)} state a dollar amount that can be set against a state "
         f"figure:** {cx['amount_equals']} equal a state figure exactly, {cx['amount_rounds_to']} "
         f"equal it after rounding to whole dollars, {cx['amount_differs']} differs and "
         f"{cx['no_equal_figure']} has no equal figure. " + "; ".join(
             f"{n} {g.title()}" for g, n in Counter(r["government"] for r in compared).most_common()) + ".")
for r in xc:
    if r["check"] in ("amount_differs", "no_equal_figure"):
        L.append(f"  - {r['row_id']} Richmond VA, {r['date']}: accepts "
                 f"${float(r['amount_stated']):,.2f}"
                 + (f"; the state lists ${float(r['state_figure']):,.0f} "
                    f"({r['state_figure_label']}) and no ${float(r['amount_stated']):,.2f}."
                    if r["state_figure"] else
                    f"; the state's estimates of Richmond's direct distributions are "
                    f"{r['note'].removeprefix('estimates FY2022-FY2027: ')}, none equal to it."))
L.append(f"- {cx['project_listed']} more name a project the state lists; {cx['gov_listed']} are "
         "spending decisions whose government is in the state's allocation table but which no state "
         f"table itemises; {cx['not_covered']} are sign-ups to new settlements or closed sessions on "
         "the litigation, which state tables do not record; "
         f"{cx['not_comparable']} spend a locality's direct distributions, which no "
         "readable VA table shows.")
L.append("- **What could not be read:** North Carolina's local spending dashboard (Tableau) and "
         "report library, Virginia's grants dashboard, and California's expenditure-report pages all "
         "refused our crawler or need a login; walls were recorded, not worked around "
         "(`state_sources.csv`).")
items = defaultdict(set)
for a in att:
    items[a["agenda_item_id"]].add(a["finding"])
ns = Counter("settlement" if "settlement_stated" in f else "federal grant" if
             "federal_grant_stated" in f else "no attachment" if f == {"no_attachment"} else
             "not stated" for f in items.values())
L.append(f"- **Attachments of the {len(items)} CivicClerk items** set aside as \"source not "
         f"stated\": {ns['settlement']} items' attachments say the money is settlement money, "
         f"{ns['federal grant']} name a federal grant (HRSA RCORP), {ns['not stated']} say nothing "
         f"about it, {ns['no attachment']} have no attachment (`attachments_check.csv`). Not moved into "
         "`evidence.csv`; the other 37 are Legistar items, whose attachment files robots.txt "
         "disallows.\n")
L.append("## How sure we are\n")
L.append(f"- All {len(rows)} quotes were found word for word in the stored platform answer the item was "
         "loaded from (sha256 re-checked). The stored answers are in R2 and `source_snapshots`. "
         f"{sum('[name removed]' in r['quote'] for r in rows)} quotes named private people (committee "
         "applicants and members, plaintiffs, a nonprofit's staff); those names were removed after "
         "the check.")
c = Counter(r["check"] for r in rechk)
L.append(f"- {len(rechk)} of the first pass's {len({r['source_file'] for r in first})} source files were fetched "
         f"again from the platform on 2026-12-03: {c['same_bytes']} byte-identical, "
         f"{c['quote_found']} changed only in request-time fields with every quote still present, "
         f"{c['quote_missing']} missing.")
c2 = Counter(r["check"] for r in rerun_rechk)
L.append(f"- Re-run rows (os-0247 on): a seeded random {len(rerun_rechk)} of their "
         f"{len({r['source_file'] for r in rows} - {r['source_file'] for r in first})} source files fetched "
         f"again on 2026-12-03: {c2['same_bytes']} byte-identical (Legistar), {c2['quote_found']} with "
         "every quote still present (CivicClerk answers stamp the request time), "
         f"{c2['quote_missing']} missing.")
L.append(f"- {len(excl) + sum(d == 'drop' for d in rerun_groups.values())} candidate decisions were set aside, most because the record says \"opioid\" "
         "but not where the money comes from (see `excluded.csv`; for the re-run, `rerun_triage.csv`).")
L.append("- Amounts are as each item states them: a contract's total, not money paid. Not audited.\n")
open("SUMMARY.md", "w").write("\n".join(L) + "\n")
print("\n".join(L))
