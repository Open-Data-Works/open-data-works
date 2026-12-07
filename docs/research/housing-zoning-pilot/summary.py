"""Every number in SUMMARY.md and the README's counts, computed from evidence.csv.
Usage: python3 -I summary.py"""
import csv
from collections import Counter, defaultdict
from pathlib import Path

rows = list(csv.DictReader(open(Path(__file__).parent / "evidence.csv")))
gov_pop = {r["gov_id"]: int(r["population"] or 0) for r in rows}
matters = defaultdict(list)
for r in rows:
    matters[r["matter_key"]].append(r)

def govs(rs):
    return {r["gov_id"] for r in rs}

def mk(rs):
    return {r["matter_key"] for r in rs}

print(f"rows {len(rows)}; matters {len(matters)}; governments {len(gov_pop)}; "
      f"states {len({r['state'] for r in rows})}; population {sum(gov_pop.values()):,}")
print("platform rows", dict(Counter(r["platform"] for r in rows)))
print("stored_check", dict(Counter(r["stored_check"] for r in rows)))
print("live_check", dict(Counter(r["live_check"] for r in rows)))
print("live_same_bytes", dict(Counter(r["live_same_bytes"] for r in rows if r["live_check"] != "not_rechecked")))
print("named votes rows", sum(1 for r in rows if r["votes"]),
      "outcome", dict(Counter(r["outcome"] or "(none)" for r in rows)))

print("\n| Topic | Rows | Matters | Governments | States | Rows passed | Rows failed |\n| --- | --: | --: | --: | --: | --: | --: |")
for t, n in Counter(r["topic"] for r in rows).most_common():
    rs = [r for r in rows if r["topic"] == t]
    print(f"| {t} | {n} | {len(mk(rs))} | {len(govs(rs))} | {len({r['state'] for r in rs})} | "
          f"{sum(r['outcome'] == 'passed' for r in rs)} | {sum(r['outcome'] == 'failed' for r in rs)} |")

print("\n| Topic | Class | Matters | Governments |\n| --- | --- | --: | --: |")
for (t, c), n in sorted(Counter((r["topic"], r["cls"]) for r in rows).items()):
    rs = [r for r in rows if r["topic"] == t and r["cls"] == c]
    print(f"| {t} | {c} | {len(mk(rs))} | {len(govs(rs))} |")

print("\ndirection (matters):", {d: len(mk([r for r in rows if r['direction'] == d]))
                              for d in sorted({r['direction'] for r in rows}) if d})

rz = [r for r in rows if r["topic"] == "rezoning"]
rzm = {}
for r in rz:
    rzm.setdefault(r["matter_key"], r)
units = [int(float(r["units"])) for r in rzm.values() if r["units"]]
acres = [float(r["acres"]) for r in rzm.values() if r["acres"]]
print(f"\nrezoning matters {len(rzm)}; with units stated {len(units)} (sum {sum(units):,}); "
      f"with acres stated {len(acres)} (sum {sum(acres):,.1f})")
print("rezoning direction (matters)", dict(Counter(r["direction"] for r in rzm.values())))
passed_rz = {r["matter_key"] for r in rz if r["outcome"] == "passed"}
print("rezoning matters with a row recorded passed", len(passed_rz),
      "units in them", sum(int(float(rzm[k]["units"])) for k in passed_rz if rzm[k]["units"]))

print("\n| State | Governments | Matters | Rows |\n| --- | --: | --: | --: |")
by_state = defaultdict(list)
for r in rows:
    by_state[r["state"]].append(r)
for st in sorted(by_state, key=lambda s: (-len(govs(by_state[s])), s)):
    rs = by_state[st]
    print(f"| {st} | {len(govs(rs))} | {len(mk(rs))} | {len(rs)} |")

top = Counter()
for r in rows:
    top[(r["government"], r["state"])] += 0
for k, m in matters.items():
    top[(m[0]["government"], m[0]["state"])] += 1
print("\nmost matters:", top.most_common(10))
for t in ("short_term_rental", "camping_encampment", "inclusionary", "adu_middle", "lot_parking"):
    rs = [r for r in rows if r["topic"] == t and r["cls"] in ("ordinance_rules", "moratorium") and r["outcome"] == "passed"]
    print(f"{t}: rule/moratorium rows recorded passed, governments:",
          sorted({r['government'] + ' ' + r['state'] for r in rs}))
