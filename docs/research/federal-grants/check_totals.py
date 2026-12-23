"""Compare our grant totals with USAspending's own totals for the same recipient ids.

    python3 -I check_totals.py JOINS.jsonl BUNDLE.json SEED [N]

JOINS is load-grants.mjs --joins. For N random governments with a total, asks USAspending's public
API for the net grants of each recipient id, with no recipient-type filter. A shortfall means the
download missed rows. The API also returns the children of a recipient id, so only the row of the
id itself is counted. Stops at the first refusal.
"""
import collections, json, random, sys, time, urllib.request

joins, bundle, seed = sys.argv[1:4]
n = int(sys.argv[4]) if len(sys.argv) > 4 else 60
data = json.load(open(bundle))
year = data["fiscal_year"]
ueis = collections.defaultdict(set)
for line in open(joins):
    uei, *_, gov, _how, _dollars = json.loads(line)
    if gov:
        ueis[gov].add(uei)


def api_total(uei):
    body = {
        "filters": {
            "time_period": [{"start_date": f"{year - 1}-10-01", "end_date": f"{year}-09-30"}],
            "award_type_codes": ["02", "03", "04", "05"],
            "recipient_search_text": [uei],
        },
        "limit": 100,
    }
    request = urllib.request.Request(
        "https://api.usaspending.gov/api/v2/search/spending_by_category/recipient/",
        json.dumps(body).encode(),
        {
            "content-type": "application/json",
            "user-agent": "CivicDirectory/1.0 (+https://github.com/open-data-works/open-data-works)",
        },
    )
    time.sleep(0.5)
    rows = json.load(urllib.request.urlopen(request, timeout=60))["results"]
    return sum(r["amount"] for r in rows if r["uei"] == uei)


ids = sorted(g for g, t in data["governments"].items() if t[0] > 0)
right = 0
for gov in random.Random(int(seed)).sample(ids, n):
    ours, theirs = data["governments"][gov][0], sum(api_total(u) for u in ueis[gov] if u)
    if abs(ours - theirs) < 2:
        right += 1
    else:
        print(gov, "ours", ours, "USAspending", round(theirs, 2))
print(f"{right} of {n} equal")
