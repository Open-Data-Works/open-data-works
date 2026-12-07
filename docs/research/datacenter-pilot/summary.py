"""Print the numbers for SUMMARY.md, computed only from datacenter_evidence.csv.
usage: python3 summary.py"""
import csv, collections, os, re

HERE = os.path.dirname(os.path.abspath(__file__))
rows = list(csv.DictReader(open(os.path.join(HERE, "datacenter_evidence.csv"), encoding="utf-8")))

govs = {}
for r in rows:
    govs.setdefault(r["gov_id"], r)
pop = sum(int(g["population"] or 0) for g in govs.values())
print(f"rows {len(rows)}  governments {len(govs)}  states {len({r['state'] for r in rows})}  population {pop:,}")
print("by origin", dict(collections.Counter(r["origin"] for r in rows)))
print("quote_check", dict(collections.Counter(r["quote_check"] for r in rows)))
print("dates", min(r["date"] for r in rows if r["date"]), max(r["date"] for r in rows if r["date"]))

cls = collections.Counter(r["cls"] for r in rows)
print("rows by class", dict(cls))
gov_by_cls = collections.defaultdict(set)
for r in rows:
    gov_by_cls[r["cls"]].add(r["gov_id"])
print("governments by class", {k: len(v) for k, v in gov_by_cls.items()})

# Moratoria: a government counts once, at its strongest status (adopted > proposed > asked).
rank = {"moratorium_adopted": 3, "moratorium_proposed": 2, "asked_only": 1}
best = {}
for r in rows:
    if r["cls"] in rank and rank[r["cls"]] > rank.get(best.get(r["gov_id"]), 0):
        best[r["gov_id"]] = r["cls"]
print("moratorium governments (strongest status)", dict(collections.Counter(best.values())))
adopted = {g for g, c in best.items() if c == "moratorium_adopted"}
print("population of adopted-moratorium governments", f"{sum(int(govs[g]['population'] or 0) for g in adopted):,}")
proj = [r for r in rows if r["cls"] in {"approved", "in_progress", "rejected", "withdrawn"}]
print(f"project rows {len(proj)} in {len({r['gov_id'] for r in proj})} governments")

print("\nby state: governments, rows, adopted-moratorium govs, project govs")
PROJECT = {"approved", "in_progress", "rejected", "withdrawn"}
st = collections.defaultdict(lambda: [set(), 0, set(), set()])
for r in rows:
    s = st[r["state"]]
    s[0].add(r["gov_id"]); s[1] += 1
    if best.get(r["gov_id"]) == "moratorium_adopted":
        s[2].add(r["gov_id"])
    if r["cls"] in PROJECT:
        s[3].add(r["gov_id"])
for k, (g, n, m, p) in sorted(st.items(), key=lambda kv: (-len(kv[1][0]), kv[0])):
    print(f"| {k} | {len(g)} | {n} | {len(m)} | {len(p)} |")

print("\nprojects (approved / rejected / withdrawn / in progress)")
for r in rows:
    if r["cls"] in PROJECT:
        print(f"| {r['state']} | {r['government']} | {r['cls']} | {r['item']} | {r['date']} | {r['row_id']} |")

SECRECY = re.compile(r"\bProject [A-Z][a-z]+|\bNDAs?\b|[Nn]on-?disclosure|[Ee]xecutive [Ss]ession|[Cc]losed[- ][Ss]ession|[Cc]ode ?name|[Cc]onfidential")
sec = [r for r in rows if r["cls"] in {"secrecy", "rule_nda"} or SECRECY.search(r["item"])]
print(f"\nsecrecy signals: {len(sec)} rows in {len({r['gov_id'] for r in sec})} governments")
for r in rows:
    if r["cls"] in {"secrecy", "rule_nda"} or SECRECY.search(r["item"]):  # item only: agendas list unrelated sessions
        print(f"| {r['state']} | {r['government']} | {r['cls']} | {r['item']} | {r['date']} | {r['row_id']} |")
