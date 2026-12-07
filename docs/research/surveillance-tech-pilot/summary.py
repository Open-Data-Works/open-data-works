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

print(f"rows {len(rows)}; matters {len(matters)}; governments {len(gov_pop)}; "
      f"states {len({r['state'] for r in rows})}; population {sum(gov_pop.values()):,}")
print("platform rows", dict(Counter(r["platform"] for r in rows)))
print("stored_check", dict(Counter(r["stored_check"] for r in rows)))
print("live_check", dict(Counter(r["live_check"] for r in rows)))
print("rows with vendor", sum(1 for r in rows if r["vendor"]), "amount", sum(1 for r in rows if r["amount"]),
      "named votes", sum(1 for r in rows if r["votes"]))

print("\n| Technology | Rows | Matters | Governments |\n| --- | --: | --: | --: |")
for t, n in Counter(r["tech"] for r in rows).most_common():
    rs = [r for r in rows if r["tech"] == t]
    print(f"| {t} | {n} | {len({r['matter_key'] for r in rs})} | {len(govs(rs))} |")

print("\n| Class | Rows | Matters | Governments | Rows recorded passed | failed |\n| --- | --: | --: | --: | --: | --: |")
for c, n in Counter(r["cls"] for r in rows).most_common():
    rs = [r for r in rows if r["cls"] == c]
    print(f"| {c} | {n} | {len({r['matter_key'] for r in rs})} | {len(govs(rs))} | "
          f"{sum(r['outcome'] == 'passed' for r in rs)} | {sum(r['outcome'] == 'failed' for r in rs)} |")

print("\n| State | Governments | Matters | Rows | Contract or funding matters | Ban, end or limit matters |\n| --- | --: | --: | --: | --: | --: |")
by_state = defaultdict(list)
for r in rows:
    by_state[r["state"]].append(r)
for st in sorted(by_state, key=lambda s: (-len(govs(by_state[s])), s)):
    rs = by_state[st]
    mk = lambda cl: len({r["matter_key"] for r in rs if r["cls"] in cl})
    print(f"| {st} | {len(govs(rs))} | {len({r['matter_key'] for r in rs})} | {len(rs)} | "
          f"{mk({'contract_new', 'contract_renewal', 'funding_grant', 'data_sharing'})} | "
          f"{mk({'ban_or_end', 'policy_rules'})} |")

buy = govs([r for r in rows if r["cls"] in {"contract_new", "contract_renewal", "funding_grant", "data_sharing"}])
lim = govs([r for r in rows if r["cls"] in {"ban_or_end"}])
rules = govs([r for r in rows if r["cls"] in {"policy_rules"}])
print(f"\ngovernments with a contract/renewal/funding/data-sharing item: {len(buy)}")
print(f"governments with a ban/end/termination item: {len(lim)}; both: {len(buy & lim)}")
print(f"governments with a rules/policy item: {len(rules)}")
print(f"governments with only discussion or oversight items: "
      f"{len(govs(rows) - buy - lim - rules - govs([r for r in rows if r['cls'] == 'other_resolution']))}")
pas = [r for r in rows if r["cls"] == "ban_or_end" and r["outcome"] == "passed"]
print("ban_or_end rows recorded passed, by government:", sorted({r["government"] + " " + r["state"] for r in pas}))
alpr_buy = govs([r for r in rows if r["tech"] in {"alpr", "multiple"} and r["cls"] in {"contract_new", "contract_renewal", "funding_grant"}])
print("governments with an ALPR contract/renewal/funding item:", len(alpr_buy))
v = Counter()
for m in matters.values():
    for name in {x for r in m for x in r["vendor"].split("; ") if x}:
        v[name] += 1
print("vendor named, matters:", v.most_common())
