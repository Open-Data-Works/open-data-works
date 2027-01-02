"""Compares the live API answers with the two readers' and writes the benchmark files.

python3 -I compare.py WORK_DIR BENCHMARK_DIR
WORK_DIR holds <card>-q.json (draw.py), live/<id>.json (GET /v1/governments/<id>) and
read/<card>-a/answers.json, read/<card>-b/answers.json. A government is correct only when both readers, without
seeing the page, found the same place (or none) and every value they copied equals the page's.
"""
import collections, copy, json, re, sys

work, out = sys.argv[1:3]
DATE = "2026-12-25"
SOURCE = "docs/audits/federal-cards-live-2026-12-25/README.md"
CARDS = {
    "hud": ("federal_grants", "HUD community grants", "HUD's FY 2026 list of formula allocations",
            "grantee or none, CDBG, HOME, the total of all programs, and whether HOME is for a group", ""),
    "electric": ("electric_utility", "Electric utility", "EIA's form 861 files for 2025",
                 "utility or none, customers, sales in dollars and the average home bill", ""),
    "libraries": ("public_libraries", "Public libraries", "the Public Libraries Survey file for fiscal year 2024",
                  "library or none, visits, items lent, spending and the end of the reporting year", ""),
    "turnout": ("voter_turnout", "Voters and turnout", "the 2024 Election Administration and Voting Survey, version 2",
                "the file's row or none, registered voters and people who voted",
                "The miss is a count the page holds back on purpose and says so: the file's voters are fewer than in the "
                "same town's 2022 midterm. It is counted as a miss because the page does not show what the file says. "),
    "transit": ("public_transit", "Public transit", "FTA's National Transit Database files, report year 2025",
                "agency or none, trips and operating cost of 2025, and trips of 2023",
                "Two agencies were not placed from the federal files alone: neither reader could say whose Pike Area Transit "
                "System is, and one of the two did not take a county's service under another name as the county's. The "
                "governments' own websites present both services as theirs, so with that evidence it would be 200 of 200. That second look was made by the session that built the card. "),
}
FIELDS = {
    "electric": {"name": "utility", "customers": "customers", "sales_usd": "power_sales_usd", "home_bill": "home_bill_usd_month"},
    "libraries": {"name": "library", "visits": "visits", "lent": "physical_items_lent", "spent": "operating_spending_usd", "period_end": "period_end"},
    "turnout": {"name": "reported_for", "registered": "registered", "voted": "voted"},
    "transit": {"name": "agency", "trips": "trips", "cost": "operating_cost_usd", "trips_2023": "trips_2023"},
}
TOLERANCE = {"home_bill": 0.011}  # dollars and cents; every other number must be the same whole number


def page(card, gid):
    d = json.load(open(f"{work}/live/{gid}.json"))
    s = next(x for x in d["sections"] if x["id"] == CARDS[card][0])
    r = s["rows"][0] if s["rows"] else None
    if card != "hud":
        return {k: r.get(v) for k, v in FIELDS[card].items()} if r else None
    if not r or r["hud_set_aside_usd"] is None:
        return None
    lines = [x for k in d["numbers"]["cards"] if k["section"] == s["id"] for x in k["details"]]
    home = [x["value"] for x in lines if re.match(r"HUD \d+: HOME", x["label"])]
    # A program with no money has no line on the page, whether the file has a 0 or an empty cell.
    return {"home": float(re.sub(r"[^\d.]", "", home[0])) if home else 0, "cdbg": r["hud_block_grant_usd"] or 0,
            "total": r["hud_set_aside_usd"], "home_is_group": "yes" if r["hud_group_home_usd"] else "no"}


def flat(s):
    return re.sub(r"[^A-Z0-9]", "", str(s).upper().replace("&", "AND"))


def same(card, k, x, y):
    if k == "name":
        a, b = flat(x), flat(y)
        parts = lambda s: sorted(map(flat, re.split(r"; | and ", str(s))))
        return a == b or (len(a) > 5 and (a in b or b in a)) or parts(x) == parts(y)
    if card == "hud" and k in ("home", "cdbg"):
        y = y or 0
    if x in (None, "") or y in (None, ""):
        return x in (None, "") and y in (None, "")
    try:
        return abs(float(x) - float(y)) <= TOLERANCE.get(k, 0.5)
    except ValueError:
        return str(x) == str(y)


def judge(card, ours, answer):
    if ours is None:
        return ["place"] if answer["found"] else []
    if not answer["found"]:
        return ["place"]
    return [k for k, v in ours.items() if not same(card, k, v, answer.get(k))]


for card, (_, title, file, measure, note) in CARDS.items():
    questions = json.load(open(f"{work}/{card}-q.json"))
    readers = [{a["government_id"]: a for a in json.load(open(f"{work}/read/{card}-{r}/answers.json"))} for r in "ab"]
    rows, tried, caught, agreed, values = [], 0, 0, 0, 0
    for q in questions:
        gid = q["government_id"]
        ours = page(card, gid)
        wrong = [judge(card, ours, r[gid]) for r in readers]
        agreed += (not wrong[0]) == (not wrong[1])
        bad = sorted(set(wrong[0] + wrong[1]))
        rows.append({"government_id": gid, "verdict": "wrong" if bad else "correct", **({"kind": bad[0]} if bad else {}),
                     "has_card": ours is not None})
        if ours is None or bad:
            continue
        for k, v in ours.items():  # every value moved by the smallest step must fail
            values += k != "name"
            if v is None or k == "name":
                continue
            moved = copy.copy(ours)
            moved[k] = {"yes": "no", "no": "yes"}.get(v, f"{v}x") if isinstance(v, str) else v + (0.02 if k == "home_bill" else 1)
            tried += 1
            caught += bool(judge(card, moved, readers[0][gid]))
    assert tried == caught, (card, tried, caught)
    correct = sum(r["verdict"] == "correct" for r in rows)
    cards = sum(r["has_card"] for r in rows)
    kinds = collections.Counter(r["kind"] for r in rows if "kind" in r)
    bench = {
        "kind": "accuracy", "dataset": "town_numbers", "scope": f"{title} card on the town pages",
        "measure": f"Right place and right numbers: {measure}", "sample": f"federal-live-20261225-{card}",
        "checked_on": DATE, "drawn": len(rows), "judged": len(rows), "correct": correct, "bar": 0.95,
        "method": f"Seeded draw of {cards} governments with a card and {len(rows) - cards} without one that share a name with one "
                  f"that has it. The live API answer of each was compared with {file}, read by two readers on different models, "
                  "blind to the page and to each other. A government is correct only when both readers' place and every value "
                  "equal the page's.",
        "source": SOURCE,
        "notes": f"The readers were AI models. {note}Their answers led to the same verdict on {agreed} of {len(rows)}. This checks the page against the "
                 "federal file, not whether the file is right, and the readers got our written matching rules."
                 + (" A program without a line on the page was counted as 0." if card == "hud" else ""),
        **({"failures_by_kind": dict(kinds)} if kinds else {}),
        "comparison_test": {"values_moved_by_the_smallest_step": tried, "caught": caught},
        "rows": rows,
    }
    json.dump(bench, open(f"{out}/town-numbers-{card}-{DATE}.json", "w"), indent=2)
    print(card, correct, "of", len(rows), dict(kinds), "values", values, "agreed", agreed, "moved", tried)
