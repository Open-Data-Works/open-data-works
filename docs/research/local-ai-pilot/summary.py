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
    return len({r["matter_key"] for r in rs})

print(f"rows {len(rows)}; matters {len(matters)}; governments {len(gov_pop)}; "
      f"states {len({r['state'] for r in rows})}; population {sum(gov_pop.values()):,}")
print("platform rows", dict(Counter(r["platform"] for r in rows)))
print("stored_check", dict(Counter(r["stored_check"] for r in rows)))
print("live_check", dict(Counter(r["live_check"] for r in rows)), "same bytes", dict(Counter(r["live_same_bytes"] for r in rows)))
print("rows with vendor", sum(1 for r in rows if r["vendor"]), "amount", sum(1 for r in rows if r["amount"]),
      "named votes", sum(1 for r in rows if r["votes"]),
      "in surveillance pilot", sum(1 for r in rows if r["surveillance_pilot_row"]),
      "matters", mk([r for r in rows if r["surveillance_pilot_row"]]))
print("outcome rows", dict(Counter(r["outcome"] or "(none)" for r in rows)))

print("\n| Kind | Rows | Matters | Governments |\n| --- | --: | --: | --: |")
for t, n in Counter(r["kind"] for r in rows).most_common():
    rs = [r for r in rows if r["kind"] == t]
    print(f"| {t} | {n} | {mk(rs)} | {len(govs(rs))} |")

print("\n| Class | Rows | Matters | Governments | Rows recorded passed | failed |\n| --- | --: | --: | --: | --: | --: |")
for c, n in Counter(r["cls"] for r in rows).most_common():
    rs = [r for r in rows if r["cls"] == c]
    print(f"| {c} | {n} | {mk(rs)} | {len(govs(rs))} | "
          f"{sum(r['outcome'] == 'passed' for r in rs)} | {sum(r['outcome'] == 'failed' for r in rs)} |")

print("\n| State | Governments | Matters | Rows |\n| --- | --: | --: | --: |")
by_state = defaultdict(list)
for r in rows:
    by_state[r["state"]].append(r)
for st in sorted(by_state, key=lambda s: (-len(govs(by_state[s])), s)):
    rs = by_state[st]
    print(f"| {st} | {len(govs(rs))} | {mk(rs)} | {len(rs)} |")

BUY = {"contract_new", "contract_renewal", "funding_grant"}
buy = [r for r in rows if r["cls"] in BUY]
pol = [r for r in rows if r["cls"] == "policy_rules" and r["kind"] == "governance"]
print(f"\ngovernments with a purchase/renewal/funding item: {len(govs(buy))} ({mk(buy)} matters)")
print(f"governments with an internal AI-use policy item: {len(govs(pol))} ({mk(pol)} matters); "
      f"recorded passed in: {sorted({r['government'] + ' ' + r['state'] for r in pol if r['outcome'] == 'passed'})}")
tf = [r for r in rows if r["cls"] == "task_force"]
print("task-force governments:", sorted({r["government"] + " " + r["state"] for r in tf}))
tr = [r for r in rows if r["cls"] == "training"]
print("training governments:", len(govs(tr)), sorted({r["state"] for r in tr}))
reg = [r for r in rows if r["kind"] == "regulation_private"]
print("rules on others' AI use:", sorted({r["government"] + " " + r["state"] + ": " + r["quote"][:70] for r in reg}))
fails = [r for r in rows if r["outcome"] == "failed"]
print("failed rows:", [(r["row_id"], r["government"], r["quote"][:60]) for r in fails])
v = Counter()
for m in matters.values():
    for name in {x for r in m for x in r["vendor"].split("; ") if x}:
        v[name] += 1
print("vendor named, matters:", v.most_common())
# Largest stated figure per purchase matter (the first dollar figure is usually the total; see README Limits).
big = []
for k, m in matters.items():
    if m[0]["cls"] in BUY and m[0]["amount"]:
        big.append((m[0]["amount"].split("; ")[0], m[0]["government"], m[0]["state"], m[0]["kind"], m[0]["vendor"], m[0]["row_id"]))
for b in sorted(big, key=lambda b: -float(b[0].strip("$").replace(",", ""))):
    print("  ", b)
