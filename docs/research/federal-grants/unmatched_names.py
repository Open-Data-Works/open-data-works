"""List recipients that look like a county, city, town or village but were matched to none.

    python3 -I unmatched_names.py JOINS.jsonl [N] [SEED]

The blind numbers check draws from matched governments, so it cannot see a government that was
missed. This starts from the other side. JOINS is load-grants.mjs --joins. Prints the N largest by
dollars (default 100), or with SEED a random N, for a person to read: is this name a general-purpose
government or its department? Names that say authority, school, company or the like are skipped.
"""
import collections, json, random, re, sys

LOCAL = re.compile(r"\b(CITY|COUNTY|TOWN|VILLAGE|BOROUGH|PARISH|TOWNSHIP|TWP|CONSOLIDATED|UNIFIED|METRO\w* GOV\w*|MUNICIPAL\w*|COMMISSIONERS|SUPERVISORS|CNTY|CTY)\b")
OTHER = re.compile(
    r"AUTHORITY|\bAUTH|DISTRICT|\bDIST\b|SCHOOL|EDUCATION|BD OF ED|HOUSING|UNIVERSITY|COLLEGE|HOSPITAL|TRIB|NATION\b|NATIVE|INDIAN|"
    r"HEALTH CENTER|\bINC\b|INCORPORATED|FOUNDATION|ASSOCIATION|\bL ?L ?C\b|\bCO\b|COMPANY|COUNCIL|REGIONAL|LIBRARY|COALITION|"
    r"CHARIT|VOLUNTEER|ACADEMY|MUSEUM|HEAD ?START|\bPORT\b|MENTAL|UNITED WAY|COMMUNITY ACTION|CONSERVATION|EXTENSION|"
    r"CONSORTIUM|AIRPORT BOARD|BOARD OF HEALTH|UTILIT|INTERMEDIATE UNIT|COURT\b|\bSWCD\b|\bPSD\b|\bESD\b|CORPORATION\b"
)
joins = sys.argv[1]
n = int(sys.argv[2]) if len(sys.argv) > 2 else 100
found = collections.defaultdict(lambda: [0.0, "", "", "", set()])
for line in open(joins):
    uei, name, parent, state, county, types, gov, _how, dollars = json.loads(line)
    if gov or not state or state in ("PR", "GU", "VI", "AS", "MP", "AK"):
        continue
    if not LOCAL.search(name) or OTHER.search(name.replace(".", "")):
        continue
    row = found[uei or name]
    row[0] += dollars
    row[1:4] = [name, parent, state]
    row[4] |= set(types)
rows = sorted(found.values(), key=lambda r: -abs(r[0]))
print(f"{len(rows)} recipients, ${sum(r[0] for r in rows) / 1e6:,.1f} million net")
if len(sys.argv) > 3:
    rows = random.Random(int(sys.argv[3])).sample(rows, min(n, len(rows)))
for dollars, name, parent, state, types in rows[:n]:
    print(f"{dollars:>14,.0f} | {name} | {parent[:40]} | {state} | {''.join(sorted(types))}")
