"""Draw the blind join samples for property tax and pensions: 60 joins for each kind.

Offline. Usage: python3 -I blind_samples.py <work folder> <governments.parquet> <out folder> [wider]
With "wider" it draws from the four files of join_tax_wider.py instead.
Writes, per kind, <kind>-sheet.csv (what a reader sees) and <kind>-key.csv (never shown to a reader).

The reader never sees our join. Each row shows the file's own words and a list of candidate
governments in that state with similar names, and the reader picks a letter or NONE. In 6 extra rows
per kind the government we joined is left out of the list, so the right answer is NONE: a reader
who picks one anyway is guessing.
"""
import sys, os, io, csv, random, difflib, contextlib

HERE = os.path.dirname(os.path.abspath(__file__))
work, gov, out = sys.argv[1:4]
wider = sys.argv[4:] == ["wider"]
sys.argv = ["join.py", work, gov]
with contextlib.redirect_stdout(io.StringIO()):
    exec(open(os.path.join(HERE, "join_tax_wider.py" if wider else "join.py")).read())

SEED, PER_KIND, TRAPS = 20261226, 60, 6
KINDS = {
    "property-tax": ["NY tax rates (roll 2024)", "TX city rates 2025", "TX county rates 2025", "IA city levy rates FY2026", "CT mill rates (FY2027)"],
    "pensions": ["PA municipal pensions 2023", "CA city net pension FY2024", "CT pension plans 2023"],
}

if wider:
    KINDS = {"property-tax-wider": NEW}


def candidates(g):
    """Governments a careful reader could confuse with g: same state, the closest names first."""
    pool = [x for x in G if x["st"] == g["st"]]
    pool.sort(key=lambda x: (-difflib.SequenceMatcher(None, x["base"], g["base"]).ratio(), x["id"] != g["id"], x["gid"]))
    same = [x for x in pool if x["base"] == g["base"]]
    # keep same-named governments of the same county or type first when a name is very common
    same.sort(key=lambda x: (x["id"] != g["id"], x["co"] != g["co"], x["kind"] != g["kind"], x["gid"]))
    return (same + [x for x in pool if x["base"] != g["base"]])[:7]


os.makedirs(out, exist_ok=True)
for kind, labels in KINDS.items():
    rnd = random.Random(f"{SEED}:{kind}")
    each, extra = divmod(PER_KIND + TRAPS, len(labels))
    draw = []
    for n, label in enumerate(labels):
        rows = sorted((t, g["id"]) for t, g in ROWS[label] if g)
        draw += [(label, t, i) for t, i in rnd.sample(rows, each + (n < extra))]
    rnd.shuffle(draw)
    byid = {g["id"]: g for g in G}
    with open(f"{out}/{kind}-sheet.csv", "w", newline="") as a, open(f"{out}/{kind}-key.csv", "w", newline="") as b:
        sheet, key = csv.writer(a), csv.writer(b)
        sheet.writerow(["row", "file", "state", "name in the file"] + list("ABCDEF") + ["answer (A-F or NONE)", "note"])
        key.writerow(["row", "answer", "trap", "government_id"])
        traps = set(rnd.sample(range(len(draw)), TRAPS))
        for k, (label, text, gid) in enumerate(draw):
            g = byid[gid]
            c = candidates(g)
            assert g in c
            if k in traps:
                c.remove(g)
            else:
                c.remove(next(x for x in reversed(c) if x is not g))  # so every row shows six, trap or not
            assert len(c) == 6
            rnd.shuffle(c)
            sheet.writerow([k + 1, label, g["st"], text] + ([f"{x['name']} ({x['type']}, {x['county']})" for x in c] + [""] * 6)[:6] + ["", ""])
            key.writerow([k + 1, "NONE" if k in traps else "ABCDEF"[c.index(g)], int(k in traps), gid])
    print(kind, len(draw), "rows,", TRAPS, "traps")
