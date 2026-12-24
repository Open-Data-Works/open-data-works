"""List sewage permits that look like a local government's but were matched to none.

    python3 -I unmatched_names.py JOINS.jsonl [N] [SEED]

The blind numbers check draws from matched governments, so it cannot see a government that was
missed. This starts from the other side. JOINS is load-wastewater.mjs --joins. Prints public
permits that matched nothing (all, or with SEED a random N), for a person to read: is this holder a
county, city, town or village? Names that say district, authority, company or the like are skipped.
"""
import json, random, re, sys

OTHER = re.compile(
    r"DIST|AUTH|\bS\.?D\b|\bSAN\b|\b(MUD|WCID|PWSD|FWSD|RSD|RWSD|PSA|PSD|PSSD|PUD|SUD|UD|MWD|WSD|MSD|RWD|SID|MDC|CSD|ISD|CISD)\b|SCH|"
    r"ASSOC|LLC|\bINC\b|\bLP\b|CONSERV|JOINT|REGIONAL|\bJ[MS]A|TRIB|INDIAN|\bAMER|AQUA|UNIVERS|COLLEGE|ELEM|EDUCATION|COMMISSION",
    re.I,
)
rows = []
for line in open(sys.argv[1]):
    p = json.loads(line)
    if p["match"]["government_id"] or p["match"]["reason"] == "not_a_plant":
        continue
    if p["owner"] in ("CTG", "CNG", "MWD") and not OTHER.search(p["holder"]):
        rows.append(p)
print(f"{len(rows)} permits")
if len(sys.argv) > 3:
    rows = random.Random(int(sys.argv[3])).sample(rows, min(int(sys.argv[2]), len(rows)))
elif len(sys.argv) > 2:
    rows = rows[: int(sys.argv[2])]
for p in rows:
    print(f"{p['id']} | {p['name'][:40]} | {p['holder'][:60]} | {p['county']} | {p['match']['reason']}")
