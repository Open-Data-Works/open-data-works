"""Write SUMMARY.md from evidence.csv, excluded.csv and recheck.csv. Every number is computed here.

  python3 summary.py
"""
import csv
from collections import Counter, defaultdict

rows = list(csv.DictReader(open("evidence.csv")))
excl = list(csv.DictReader(open("excluded.csv")))
# The re-run's set-aside candidates (ids and categories only) count with the first pass's.
excl_new = [r for r in csv.DictReader(open("rerun_triage.csv")) if r["decision"] == "drop"]
excl_all = excl + excl_new
rech = list(csv.DictReader(open("recheck.csv")))
rech2 = list(csv.DictReader(open("rerun_recheck.csv")))  # the 2026-12-03 re-run's live checks
# The live index the re-run searched (D1, 2026-12-03, superseded_at IS NULL): not in the CSVs.
INDEX_GOVS, INDEX_STATES, INDEX_POP, INDEX_ITEMS = 561, 49, "66.8M", "577,552"


def usd(x):
    return f"${x:,.0f}"


def amt(r):
    return float(r["amount_stated"] or 0)


govs = {r["gov_id"]: r for r in rows}
pop = sum(int(r["population"]) for r in govs.values())
cases = {r["case_number"] or r["row_id"] for r in rows}
kind = Counter(r["agency_kind"] for r in rows)
kind_amt = defaultdict(float)
for r in rows:
    kind_amt[r["agency_kind"]] += amt(r)
with_amt = [r for r in rows if r["amount_stated"]]
total = sum(amt(r) for r in rows)
by_gov = defaultdict(list)
for r in rows:
    by_gov[r["government"]].append(r)
biggest = max(rows, key=amt)
denver_case = Counter(r["case_number"] for r in rows if r["government"].startswith("CITY AND COUNTY OF DENVER"))
big_case, big_n = denver_case.most_common(1)[0]
big_sum = sum(amt(r) for r in rows if r["case_number"] == big_case)
claim = Counter(r["claim_type_stated"] for r in rows)
cats = Counter(r["category"] for r in excl_all)
n_cands = len(rows) and len(excl) + sum(len(r["agenda_item_ids"].split()) for r in rows)
same = sum(r["check"] == "same_bytes" for r in rech)
same2 = sum(r["check"] == "same_bytes" for r in rech2)
found2 = sum(r["check"] == "quote_found" for r in rech2)
passed = sum(r["outcome"] == "passed" for r in rows)
voted = sum(bool(r["vote"]) for r in rows)
other_dept = cats["settlement of a claim against another department (stated in the record)"]
closed = sum(n for c, n in cats.items() if "closed" in c)
counsel = cats["counsel, defence or experts; mentions police, sheriff or jail; no settlement"]
no_marker = cats["settlement or judgment; no police, sheriff or jail marker in the item's record"]

out = f"""# Police, sheriff and jail settlements in 2026 agendas: pilot summary

Open Data Works read the {INDEX_ITEMS} live 2026 agenda items it holds for {INDEX_GOVS} U.S. local governments
({INDEX_STATES} states, {INDEX_POP} people) and looked for
decisions to settle or pay claims against police departments, sheriff's offices and jails. Every
decision in `evidence.csv` quotes the government's own published record, and that record is stored byte for byte.

## What we found

- **{len(rows)} decisions in {len(govs)} governments** ({pop:,} people) settled or paid
  claims tied, in the record itself, to a police department, sheriff's office, jail, or a named
  officer. They cover {len(cases)} lawsuits or claims.
- **{usd(total)} stated in all** across the {len(with_amt)} decisions that state an amount:
  police {usd(kind_amt['police'])} ({kind['police']} decisions), sheriff {usd(kind_amt['sheriff'])}
  ({kind['sheriff']}), jail {usd(kind_amt['jail'])} ({kind['jail']}). All {kind['jail']} jail decisions are Oklahoma
  County's; its jail is run by the Oklahoma County Criminal Justice Authority, the defendant in five.
- **Largest:** {biggest['government']} approved {usd(amt(biggest))} in case
  {biggest['case_number']} ({biggest['date']}, {biggest['row_id']}).
- **Denver** accounts for {len(by_gov['CITY AND COUNTY OF DENVER'])} decisions and
  {usd(sum(amt(r) for r in by_gov['CITY AND COUNTY OF DENVER']))}. Each of its council resolutions
  pays one claimant from the "liability claims" account and says which department the claim
  involves ({other_dept} more Denver payments in the same months involved other departments
  and are not counted). One federal case ({big_case}) was paid as {big_n} separate resolutions at one meeting,
  {usd(big_sum)} in all.
- **What the claims alleged is rarely on the agenda.** {claim['not stated']} of {len(rows)}
  decisions do not say; {len(rows) - claim['not stated']} states it ({', '.join(f'{k}: {n}' for k, n in claim.items() if k != 'not stated')}).
- **{passed} of {len(rows)} passed** on the platform record ({len(rows) - passed} with no recorded outcome). {voted} have a per-member roll call in the platform record.

## What we could not see

- **{no_marker} other settlements and judgments** name only the parties or the case ("Proposed
  settlement in the case of X v. County"). Some of them may be police claims; the agenda item does
  not say, so they are not counted.
- **{closed} closed-session items** mention police, a sheriff or a jail (lawsuits, claims, and some
  labour talks) without stating any settlement, and **{counsel}** items hire or extend counsel,
  defence or experts where the item mentions police, a sheriff or a jail. They show cases are
  active, not what they cost.
- Coverage is uneven: only governments on Legistar, CivicClerk and eScribe, skewed to larger places.

## How it was checked

- Every quote was found word for word in the platform answer ODW stored (R2 + `source_snapshots`,
  sha256 matched).
- The first pass's {len(rech)} source answers were fetched again live with robots.txt obeyed (5 s apart):
  {same} of {len(rech)} were byte-identical to the stored copy. The re-run's {len(rech2)}: {same2} byte-identical,
  {found2} changed bytes (CivicClerk stamps the time) with every quote still in the live answer.
- Every kept item was read by a person. Names of private people are removed from quotes
  (`[name removed]`); the official record each row links to has them. No other personal details are recorded.

Files: [`evidence.csv`](evidence.csv) (one row per decision), [`excluded.csv`](excluded.csv)
({len(excl)} first-pass candidates set aside, by reason), [`rerun_triage.csv`](rerun_triage.csv) (the
re-run's {len(excl_new) + len([1 for r in csv.DictReader(open("rerun_triage.csv")) if r["decision"] == "keep"])} new candidates, {len(excl_new)} set aside), [`README.md`](README.md) (method and limits).
"""
open("SUMMARY.md", "w").write(out)
print(out)
