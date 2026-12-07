"""Print every number in SUMMARY.md, computed only from evidence.csv and candidate_outcomes.csv.
usage: python3 -I summary.py"""
import collections, csv, os

HERE = os.path.dirname(os.path.abspath(__file__))
rows = list(csv.DictReader(open(os.path.join(HERE, "evidence.csv"), encoding="utf-8")))
cands = list(csv.DictReader(open(os.path.join(HERE, "candidate_outcomes.csv"), encoding="utf-8")))

govs = {}
for r in rows:
    govs.setdefault(r["gov_id"], r)
pop = sum(int(g["population"] or 0) for g in govs.values())
ver = sum(c["result"] == "verified" for c in cands)
print(f"candidates {len(cands)}  verified items {ver}  misses {len(cands) - ver}")
# The first pass listed 100 hand-picked candidates (verified or missed); the re-run lists only the
# items it kept, so precision is a first-pass figure.
first = cands[:100]
fv = sum(c["result"] == "verified" for c in first)
print(f"first pass: candidates {len(first)}  verified {fv}  precision {fv / len(first):.0%}")
tri = os.path.join(HERE, "rerun_triage.csv")
if os.path.exists(tri):
    t = list(csv.DictReader(open(tri, encoding="utf-8")))
    print("re-run: new hits", len(t), dict(collections.Counter(r["decision"] for r in t)),
          "dropped by reason", dict(collections.Counter(r["row_id_or_reason"].split(":")[0] for r in t if r["decision"] == "dropped")))
    print("re-run: new rows", sum(r["row_id"] >= "es-0082" for r in rows))
print("misses by reason", dict(collections.Counter(c["row_id_or_reason"].split(":")[0] for c in cands if c["result"] == "miss")))
print(f"evidence rows {len(rows)}  governments {len(govs)}  states {len({r['state'] for r in rows})}  population {pop:,}")
print("platforms (rows)", dict(collections.Counter(r["platform"] for r in rows)))
print("quote_check", dict(collections.Counter(r["quote_check"] for r in rows)))
print("dates", min(r["date"] for r in rows), max(r["date"] for r in rows))

TECH = ["solar", "wind", "bess", "transmission", "substation", "pipeline", "gas", "generation", "mixed"]
CLS = ["moratorium_adopted", "moratorium_proposed", "extension", "rules", "approved", "denied", "withdrawn",
       "in_progress", "opposition_resolution", "other"]
print("\nby technology: rows | governments")
for t in TECH:
    rs = [r for r in rows if r["tech"] == t]
    if rs:
        print(f"| {t} | {len(rs)} | {len({r['gov_id'] for r in rs})} |")
print("\nby class: rows | governments")
for c in CLS:
    rs = [r for r in rows if r["cls"] == c]
    if rs:
        print(f"| {c} | {len(rs)} | {len({r['gov_id'] for r in rs})} |")

print("\ntech x class (rows)")
print("| tech | " + " | ".join(c for c in CLS) + " |")
for t in TECH:
    cnt = collections.Counter(r["cls"] for r in rows if r["tech"] == t)
    if cnt:
        print(f"| {t} | " + " | ".join(str(cnt.get(c, 0)) for c in CLS) + " |")

print("\nby state: governments | rows | decided (approved/denied/withdrawn) | moratorium or extension rows | rules rows")
st = collections.defaultdict(list)
for r in rows:
    st[r["state"]].append(r)
for k, rs in sorted(st.items(), key=lambda kv: (-len({r['gov_id'] for r in kv[1]}), -len(kv[1]), kv[0])):
    dec = sum(r["cls"] in ("approved", "denied", "withdrawn") for r in rs)
    mor = sum(r["cls"] in ("moratorium_adopted", "moratorium_proposed") or (r["cls"] == "extension" and "moratorium" in r["item"].lower()) for r in rs)
    rul = sum(r["cls"] == "rules" for r in rs)
    print(f"| {k} | {len({r['gov_id'] for r in rs})} | {len(rs)} | {dec} | {mor} | {rul} |")

print("\nmoratorium rows (new or extended)")
for r in rows:
    if r["cls"].startswith("moratorium") or (r["cls"] == "extension" and "moratorium" in r["item"].lower()):
        print(f"| {r['state']} | {r['government']} | {r['tech']} | {r['cls']} | {r['duration']} | {r['outcome']} | {r['row_id']} |")

print("\ndecided rows (approved / denied / withdrawn)")
for r in rows:
    if r["cls"] in ("approved", "denied", "withdrawn"):
        print(f"| {r['state']} | {r['government']} | {r['tech']} | {r['cls']} | {r['project']} | {r['mw']} | {r['acres']} | {r['vote']} | {r['row_id']} |")

mw = [r for r in rows if r["mw"]]
print(f"\nrows stating MW: {len(mw)}; largest: " + ", ".join(f"{r['mw']} MW {r['tech']} ({r['government']}, {r['row_id']})" for r in sorted(mw, key=lambda r: -float(r['mw']))[:5]))
ac = [r for r in rows if r["acres"]]
print(f"rows stating acres: {len(ac)}; largest: " + ", ".join(f"{r['acres']} ac ({r['government']}, {r['row_id']})" for r in sorted(ac, key=lambda r: -float(r['acres']))[:5]))
import re
STATE = re.compile(r"\bCCN\b|\bCPCN\b|\bPSC\b|AB 205")
st_level = [r for r in rows if STATE.search(r["item"])]
print(f"rows where a state body decides and the local government comments/participates: {len(st_level)} in {len({r['gov_id'] for r in st_level})} governments")
uo = [r for r in rows if r["outcome"].startswith(("not in", "meeting 2026-12", "minutes over"))]
print(f"rows with no outcome in the published record yet: {len(uo)}")
