#!/usr/bin/env python3
"""Picks the round-b staff-report sample from legistar_pool.sql's result (WORK/pool.json): the 86
tenants with the most distinct matters, two matters each (one for the 12 tenants read in round a,
never the matter already read), ordered within a tenant by sha256("tenant:matter_id"). Writes
WORK/sel.json (first item per matter) and WORK/versions.txt (the GET list).

  WORK=dir python3 -I legistar_select.py

Round c (option C, approved by the chief): every matter not yet read for the 7 tenants whose
round-b reports name the department, in matter-id order. Writes WORK/sel_c.json and
WORK/versions_c.txt.

  WORK=dir python3 -I legistar_select.py --round c
"""
import collections, csv, hashlib, json, os, sys

WORK = os.environ.get("WORK", "/tmp/claude-0/w")
HERE = os.path.dirname(os.path.abspath(__file__))
rows = json.load(open(os.path.join(WORK, "pool.json")))
if rows and "results" in rows[0]:  # the D1 tool's answer as saved
    rows = rows[0]["results"]
prev = {r["tenant"]: r["source_file"].split("/matters/")[1].split("/")[0]
        for r in csv.DictReader(open(os.path.join(HERE, "legistar_sample.csv"))) if r.get("round", "a") == "a"}
ROUND_C = ["yonkersny", "a2gov", "galvestoncountytx", "kansascity", "contra-costa", "cityofdallas", "stpaul"]
by = collections.defaultdict(dict)
for r in rows:
    by[r["tenant"]].setdefault(r["matter_id"], r)
if sys.argv[1:] == ["--round", "c"]:
    read = {(r["tenant"], r["source_file"].split("/matters/")[1].split("/")[0])
            for r in csv.DictReader(open(os.path.join(HERE, "legistar_sample.csv"))) if r["round"] in ("a", "b")}
    sel = [by[t][m] for t in ROUND_C for m in sorted(by[t]) if (t, str(m)) not in read]
    json.dump(sel, open(os.path.join(WORK, "sel_c.json"), "w"), indent=0)
    with open(os.path.join(WORK, "versions_c.txt"), "w") as f:
        f.writelines(f"https://webapi.legistar.com/v1/{r['tenant']}/matters/{r['matter_id']}/versions\n" for r in sel)
    print(len(sel), "matters")
    sys.exit(0)
top = sorted(by, key=lambda t: (-len(by[t]), t))[:86]
sel = []
for t in top:
    ms = sorted((m for m in by[t] if str(m) != prev.get(t)),
                key=lambda m: hashlib.sha256(f"{t}:{m}".encode()).hexdigest())
    sel += [by[t][m] for m in ms[:1 if t in prev else 2]]
json.dump(sel, open(os.path.join(WORK, "sel.json"), "w"), indent=0)
with open(os.path.join(WORK, "versions.txt"), "w") as f:
    f.writelines(f"https://webapi.legistar.com/v1/{r['tenant']}/matters/{r['matter_id']}/versions\n" for r in sel)
print(len(top), "tenants,", len(sel), "matters")
