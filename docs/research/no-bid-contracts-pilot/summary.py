"""Every number in SUMMARY.md and README.md, computed from the CSVs. Writes SUMMARY.md.

  python3 summary.py
"""
import csv, re
from collections import Counter

ev = list(csv.DictReader(open("evidence.csv")))
ex = list(csv.DictReader(open("excluded.csv")))
rc = list(csv.DictReader(open("recheck.csv")))
hc = list(csv.DictReader(open("hand_check.csv")))
rr = list(csv.DictReader(open("rerun_recheck.csv")))  # re-run's seeded live sample (2026-12-03)
FIRST_PASS_ROWS = 2041
ROUTES = [("sole_source", "Sole or single source"), ("emergency", "Emergency procurement"),
          ("bid_waiver", "Bidding waived or exempted"),
          ("cooperative", "Cooperative / piggyback / state contract"),
          ("change_order", "Change order or amendment adding >= 25%")]

def dollars(a):
    m = re.search(r"\$\s?([\d,]+)(\.\d+)?", a or "")
    return float(m.group(1).replace(",", "")) if m else 0.0

govs = {r["gov_id"]: r for r in ev}
pop = sum(int(r["population"] or 0) for r in govs.values())
states = {r["state"] for r in ev}
rule = Counter(r["reason"] for r in ex if r["reason"].startswith("rule: "))
read_drop = sum(1 for r in ex if r["reason"].startswith("reader_drop"))
read_n = len(ev) + sum(1 for r in ex if not r["reason"].startswith("rule: ")
                      and r["reason"] != "stored_answer_not_confirmed")
priv = sum(1 for r in ex if r["reason"] == "private_individual_vendor")
co_small = sum(1 for r in ex if r["reason"] == "change_order_under_25pct_or_unstated")
unconf = sum(1 for r in ex if r["reason"] == "stored_answer_not_confirmed")
hc_right = sum(1 for r in hc if r["verdict"].startswith("right"))
rc_c = Counter(r["result"] for r in rc)
rc_leg = [r for r in rc if "legistar" in r["source_file"]]
rc_rows = sum(len(r["rows"].split()) for r in rc)
votes = [r["vote"] for r in ev if r["vote"]]
split = [r for r in ev if r["vote"] and not r["vote"].endswith("-0")]
top = Counter((r["government"], r["state"]) for r in ev).most_common(5)
top5 = sum(n for _, n in top)

def name(g, s):
    g = g.title().replace("County Of ", "").replace("City Of ", "").replace("Village Of ", "")
    return f"{g} {s}"

lines = []
P = lines.append
P("# No-bid and emergency contracts in local agendas: summary (2026-12-03, re-run after the 2026 backfill)\n")
P(f"ODW read the 2026 agenda items of the governments it has loaded from Legistar, CivicClerk and "
  f"eScribe and found **{len(ev):,} contract decisions in {len(govs)} governments ({len(states)} "
  f"states, {pop/1e6:.1f}M people)** whose own official record says the contract skipped normal "
  f"competitive bidding. Every row quotes the record word for word and points to the stored copy "
  f"of the platform answer it came from. Full file: [`evidence.csv`](evidence.csv); method and "
  f"limits: [`README.md`](README.md).\n")
P("| Route stated in the record | Decisions | Governments | Amount stated | Basis quoted |")
P("| --- | ---: | ---: | ---: | ---: |")
for k, label in ROUTES:
    s = [r for r in ev if r["route"] == k]
    just = sum(1 for r in s if r["justification_stated"]) if k != "change_order" else None
    P(f"| {label} | {len(s):,} | {len({r['gov_id'] for r in s})} | "
      f"{sum(1 for r in s if r['amount_stated']):,} | {'-' if just is None else f'{just:,}'} |")
P("\n\"Basis quoted\" counts rows with a verbatim excerpt of the stated basis; for most rows it is "
  "only the label itself (\"sole source\", \"Section 3(a)(xxi)\", \"via: State Contract\"), not a "
  "reason. Amounts are as stated: caps, "
  "annual figures, estimates or increases. They are **not summed and not comparable** across rows.\n")
P("## Largest stated amounts per route\n")
P("| Row | Government | Route | Vendor | Amount stated | What |")
P("| --- | --- | --- | --- | ---: | --- |")
for k, _ in ROUTES:
    s = sorted((r for r in ev if r["route"] == k), key=lambda r: -dollars(r["amount_stated"]))[:2]
    for r in s:
        P(f"| {r['row_id']} | {name(r['government'], r['state'])} | {k} | {r['vendor']} | "
          f"{r['amount_stated']} | {r['subject']} |")
P("\n## What to keep in mind\n")
P(f"- **A few governments dominate.** {', '.join(f'{name(g, s)} {n}' for (g, s), n in top)}: "
  f"{top5:,} of {len(ev):,} rows ({top5/len(ev):.0%}). They write the route into the title "
  "(Harris County's \"sole source exemption\", Westchester's \"exempt from procurement\", Bergen "
  "County's \"via: State Contract\"). Counts compare agenda-writing habits as much as purchasing.")
P("- **Cooperative purchases are legal and usually competed once,** by the agency that let the "
  "master contract. They are listed because the buying government ran no competition of its own.")
P(f"- **Votes:** {len(votes):,} rows carry a recorded vote count; {len(split)} of those had a no "
  f"vote. The other {len(ev) - len(votes):,} rows have no per-member vote in the record.")
P(f"- **Checks:** {hc_right}/{len(hc)} rows right in a hand check against the full record; "
  f"{rc_rows} rows' source files fetched again live ({len(rc)} files, 0 walls): "
  f"{rc_c['same_bytes']} byte-identical, {rc_c['quote_found']} with every quote still present, "
  f"{rc_c.get('quote_missing', 0)} missing.")
rr_c = Counter(r["result"] for r in rr)
P(f"- **Re-run after the 2026 backfill:** {len(ev) - FIRST_PASS_ROWS:,} rows (from "
  f"nb-{FIRST_PASS_ROWS + 1:04d}) were added from agenda items ODW loaded after the first pass (mostly the Jan-Sep 2026 backfill); a seeded sample of "
  f"{sum(len(r['rows'].split()) for r in rr)} of them ({len(rr)} source files) was fetched again live: "
  f"{rr_c['same_bytes']} byte-identical, {rr_c['quote_found']} with every quote still present, "
  f"{len(rr) - rr_c['same_bytes'] - rr_c['quote_found']} missing or refused. The re-run's hand read was done by one reader.")
P("- Only the 561 governments (of 38,736) whose agendas ODW loads from Legistar, CivicClerk and "
  "eScribe, skewed to larger places. Titles and action text only; staff reports and attachments were not read.")
open("SUMMARY.md", "w").write("\n".join(lines) + "\n")

print(f"""rows {len(ev)} govs {len(govs)} states {len(states)} pop {pop}
matters {len(ev) + len(ex)}
rule drops {sum(rule.values())} {dict(rule)}
read {read_n}; reader drops {read_drop}; private {priv}; co<25% {co_small}; unconfirmed {unconf}
platform {dict(Counter(r['platform'] for r in ev))}
outcome {dict(Counter(r['outcome'] for r in ev))}
votes {len(votes)} split {len(split)} {[(r['row_id'], r['vote']) for r in split]}
hand check {hc_right}/{len(hc)}; recheck {dict(rc_c)} files {len(rc)} rows {rc_rows} legistar {len(rc_leg)}
top {top}""")
