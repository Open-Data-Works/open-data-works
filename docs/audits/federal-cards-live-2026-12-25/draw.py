"""Draws the sample: per card 150 governments with a card and 50 without one that share a name with one that has it.

python3 -I draw.py BUNDLE_DIR CENSUS_LIST.csv OUT_DIR
BUNDLE_DIR: projects/gap-map/workers/api/src/data. CENSUS_LIST: Government Units 2022, General Purpose.
Writes OUT_DIR/<card>-q.json (the readers' questions) and OUT_DIR/ids.txt (the pages to fetch).
"""
import collections, csv, json, random, re, sys

data, census, out = sys.argv[1:4]
CARDS = {"hud": "hud-allocations", "electric": "city-electric", "libraries": "libraries",
         "turnout": "voter-turnout", "transit": "city-transit"}
rows = list(csv.DictReader(open(census, errors="replace")))
mailing = {}
for g in rows:
    mailing.setdefault(g["FIPS_STATE"], collections.Counter())[g["STATE"]] += 1
units = {}
for g in rows:
    if g["IS_ACTIVE"] != "Y":
        continue
    # STATE is the mailing state; the usual one for a FIPS state is the state itself.
    g["st"] = mailing[g["FIPS_STATE"]].most_common(1)[0][0]
    name = g["UNIT_NAME"].split(" OF ", 1)[-1].upper()
    g["base"] = re.sub(r"[^A-Z]", "", re.sub(r" (CITY|TOWN|TOWNSHIP|VILLAGE|BOROUGH|COUNTY)$", "", name))
    units[g["CENSUS_ID_PID6"].zfill(6)] = g
everyone = set()
for card, file in CARDS.items():
    have = set(json.load(open(f"{data}/{file}.json"))["governments"]) & set(units)
    rnd = random.Random(f"federal-live-20261225-{card}")
    names = {(units[i]["st"], units[i]["base"]) for i in have}
    alike = sorted(i for i, g in units.items() if i not in have and (g["st"], g["base"]) in names)
    ids = rnd.sample(sorted(have), 150) + rnd.sample(alike, 50)
    rnd.shuffle(ids)
    everyone |= set(ids)
    json.dump([{"government_id": i, "government": units[i]["UNIT_NAME"], "type": units[i]["UNIT_TYPE"][4:].lower(),
                "state": units[i]["st"], "county": units[i]["COUNTY_AREA_NAME"],
                "fips": units[i]["FIPS_STATE"].zfill(2) + units[i]["FIPS_COUNTY"].zfill(3),
                "population": units[i]["POPULATION"]} for i in ids], open(f"{out}/{card}-q.json", "w"), indent=0)
open(f"{out}/ids.txt", "w").write("".join(i + "\n" for i in sorted(everyone)))
