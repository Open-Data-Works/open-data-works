"""Every number in README.md and SUMMARY.md, from evidence.csv and ice_crossref.csv.
Usage: python3 -I summary.py"""
import csv
from collections import Counter, defaultdict
from pathlib import Path

HERE = Path(__file__).parent
ev = list(csv.DictReader(open(HERE / "evidence.csv")))
xr = list(csv.DictReader(open(HERE / "ice_crossref.csv")))

def govs(rows):
    return {r["gov_id"]: int(r["population"] or 0) for r in rows}

g = govs(ev)
print(f"rows {len(ev)}; matters {len({r['matter_key'] for r in ev})}; governments {len(g)}; "
      f"states {len({r['state'] for r in ev})}; people {sum(g.values()):,}")
print("platform", dict(Counter(r["platform"] for r in ev)))
print("stored_check", dict(Counter(r["stored_check"] for r in ev)))
print("live_check", dict(Counter(r["live_check"] for r in ev)),
      "same_bytes", dict(Counter(r["live_same_bytes"] for r in ev if r["live_same_bytes"])))
print("\nclass: rows / matters / governments / states / outcome passed-failed-other-blank")
for c, n in Counter(r["cls"] for r in ev).most_common():
    rs = [r for r in ev if r["cls"] == c]
    o = Counter(r["outcome"] or "blank" for r in rs)
    print(f"  {c}: {n} / {len({r['matter_key'] for r in rs})} / {len(govs(rs))} / "
          f"{len({r['state'] for r in rs})} / {o['passed']}-{o['failed']}-{o['other']}-{o['blank']}")
print("\nmatters per government (class: governments)")
by = defaultdict(set)
for r in ev:
    by[r["cls"]].add(f"{r['state']} {r['government'].title()}")
for c in ("agreement_287g", "detention_contract", "funding_enforcement", "facility_siting", "cooperation_policy"):
    print(f"  {c}: {sorted(by[c])}")
print("\noutcome over all rows", dict(Counter(r["outcome"] or "blank" for r in ev)))
print("rows with named votes", sum(bool(r["votes"]) for r in ev))
print("rows with an amount", sum(bool(r["amount"]) for r in ev),
      "| with a term", sum(bool(r["term"]) for r in ev))
print("\n287(g) agreement items vs ICE list:")
for r in ev:
    if r["ice_287g_list"]:
        print(f"  {r['row_id']} {r['state']} {r['government'].title()} {r['date']} {r['outcome'] or 'blank'}: {r['ice_287g_list']}")
xg = govs(xr)
print(f"\nICE cross-reference: {len(xr)} agreements in {len(xg)} indexed governments "
      f"({sum(xg.values()):,} people); support types {dict(Counter(r['support_type'] for r in xr))}")
inw = [r for r in xr if r["signed_in_window"] == "yes"]
print(f"  signed inside the government's agenda window: {len(inw)}; with an evidence row: "
      f"{sum(bool(r['evidence_rows']) for r in inw)}")
for r in inw:
    print(f"    {r['state']} {r['government'].title()}: {r['agency']} {r['support_type']} {r['signed']} "
          f"(window {r['agenda_window']}) evidence={r['evidence_rows'] or 'none'}")
print(f"  governments with any agreement and a 287(g) evidence row: "
      f"{len({r['gov_id'] for r in xr if r['evidence_rows']})} of {len(xg)}")
print("  signed year", dict(sorted(Counter(r['signed'][:4] for r in xr).items())))
