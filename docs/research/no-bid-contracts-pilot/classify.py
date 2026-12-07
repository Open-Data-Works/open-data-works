"""Rule pass over the candidate items (cands.json from candidates.sql).

Each item gets a `route` (how the record says competition was skipped) from patterns that need
the route words *and* a procurement act in the same title, or is set aside with a reason.
Repeats of one matter (Legistar matter id, or the same title in the same government) are grouped.
Change orders are kept only when the title states the change and the resulting or prior contract
amount, and the change is at least 25% of the prior amount (and at least $50,000).

  python3 classify.py CANDS_JSON OUT_JSON     # writes groups with route / drop reason
"""
import json, re, sys, collections

rows = json.load(open(sys.argv[1]))

ACT = r"(purchas|procure|contract|agreement|award|acqui|buy|order|services?|lease|renew|amend|ratif|payment|repair|replace|sole source|vendor|supplier|provider)"
NOT_PROC = [  # topics that share the words but are not a purchase
    r"\bgrant\b(?!.*\b(purchas|contract with|agreement with)\b)", r"tax credit", r"\blihtc\b",
    r"housing tax", r"tdhca", r"bonds?\b.*(issu|indebtedness)", r"position adjustment",
    r"classification spec", r"\bexempt (position|employee|classification|staff)\b",
    r"procurement (director|officer|manager|analyst)",
]
ROUTES = [
    ("sole_source", r"sole[- ]source|single[- ]source|sole (vendor|provider|supplier|brand|distributor|manufacturer)|only (known |authorized )?(source|vendor|provider|supplier)|proprietary"),
    ("no_bid", r"no[- ]bid|non-?competitive(ly)? (contract|purchase|procurement|award|agreement|selection|service|bid)|without (a )?(formal |public |competitive )?(bid|bidding|solicitation|competition|procurement)|suspension of competition"),
    ("bid_waiver", r"waiv\w*\W+(\w+\W+){0,4}(bid|bidding|solicitation|procurement|quot\w*|request for proposals?|rfp)\b|(dispens\w*|dispensing) with\W+(\w+\W+){0,3}(bid|bidding|solicitation)|exempt\w*\W+(\w+\W+){0,3}from\W+(\w+\W+){0,3}(bid|bidding|procurement|solicitation|purchasing)|exception\w* to\W+(\w+\W+){0,4}(bid|bidding|procurement|solicitation|purchasing)|(bid|bidding|procurement) (waiver|exemption|exception)|exigency exception"),
    ("emergency", r"emergency (purchas|procure|contract(ing|s)?\b|repair|work|replacement|services? (agreement|contract)|acquisition|award|declaration|action)|ratif\w*\W+(\w+\W+){0,8}emergency|emergency\W+(\w+\W+){0,6}(ratif|without (formal )?bid)|continu\w* (of |the )?emergency|(declar|finding|proclaim)\w* (of |an |a )*(local )?emergency\W+(\w+\W+){0,10}(repair|replace|contract|procure|purchas|work)"),
    ("cooperative", r"piggy-?back|cooperative (purchas|contract|procure|agreement (no|number|#)|program)|purchasing (cooperative|consortium|program)|sourcewell|omnia|buyboard|naspo|\bh-?gac\b|gsa (schedule|contract|advantage)|state contract|state of \w+ contract|state(wide)? (term )?contract|interlocal purchas|\btips\b|choice partners|national ipa|e&i coop|\bnasvp\b|national cooperative|smartbuy|florida sheriffs association|\bncpa\b|nj state contract|ogs contract|cmas|calpro|nasp?o valuepoint"),
]
EMERG_NOISE = r"declaring an emergency|emergency clause|as an emergency measure|emergency (medical|management|operations|services?(?! agreement| contract)|response|communications?|preparedness|shelter|rental|housing|food|vehicle|generator|dispatch|room|department|physician|planning|alert|notification|solutions|radio)"

def money(s):
    return [float(m.replace(",", "")) for m in re.findall(r"\$\s?([\d,]+(?:\.\d+)?)", s)]

def change_order(t):
    """(increase, prior, share) from wording like 'increase by $X to a new total of $Y'.

    The increase is the first figure after an increase word; the prior amount is a figure named
    original/current/existing, else a later figure named new/total/revised that is larger than the
    increase (prior = total - increase). Anything else is not computed (dropped as unstated)."""
    tl = re.sub(r"\s+", " ", t.lower())
    fig = r"\$\s?([\d,]+(?:\.\d+)?)"
    m_inc = re.search(r"(increas\w*|additional|add|amount of|in the amount of|change order[^$]{0,60})\W+(\w+\W+){0,8}?" + fig, tl)
    if not m_inc:
        return None
    inc = float(m_inc.group(3).replace(",", ""))
    if inc <= 0:
        return None
    m_orig = re.search(r"(original|initial|current|existing|previous|prior)\W+(\w+\W+){0,6}?" + fig, tl)
    prior = None
    if m_orig and float(m_orig.group(3).replace(",", "")) > 0:
        prior = float(m_orig.group(3).replace(",", ""))
    else:
        for m in re.finditer(r"(total|revised|new|cumulative|aggregate|adjusted|amended)\W+(\w+\W+){0,6}?" + fig, tl):
            tot = float(m.group(3).replace(",", ""))
            if tot > inc and m.start() > m_inc.start():
                prior = tot - inc
                break
    if not prior:
        return None
    return inc, prior, inc / prior

def classify(t):
    tl = re.sub(r"\s+", " ", t.lower())
    for pat in NOT_PROC:
        if re.search(pat, tl):
            return None, "not_a_purchase"
    for name, pat in ROUTES:
        if re.search(pat, tl):
            if name == "emergency":
                stripped = re.sub(EMERG_NOISE, " ", tl)
                if not re.search(ROUTES[3][1], stripped):
                    return None, "emergency_not_procurement"
            if not re.search(ACT, tl):
                return None, "no_procurement_act"
            return name, ""
    if re.search(r"change order|contract amendment|amendment no", tl):
        co = change_order(t)
        if co is None:
            return None, "change_order_no_prior_amount"
        inc, prior, pct = co
        if pct >= 0.25 and inc >= 50000:
            return "change_order", ""
        return None, "change_order_under_25pct"
    return None, "route_words_not_procurement"

def key(r):
    if r["matter_id"]:
        return f'{r["gid"]}|m|{r["matter_id"]}'
    return f'{r["gid"]}|t|' + re.sub(r"\W+", " ", r["title"].lower())[:200]

groups = collections.defaultdict(list)
for r in rows:
    groups[key(r)].append(r)
out = []
for k, items in groups.items():
    items.sort(key=lambda r: (r["d"] or "", r["id"]))
    route, why = classify(items[-1]["title"])
    if route is None:  # another reading of the same matter may state the route
        for r in items:
            rt, _ = classify(r["title"])
            if rt:
                route, why = rt, ""
                break
    co = change_order(items[-1]["title"]) if route == "change_order" else None
    out.append({"key": k, "route": route, "drop": why, "ids": [r["id"] for r in items],
                "co": co})
json.dump(out, open(sys.argv[2], "w"))
c = collections.Counter(o["route"] or "drop:" + o["drop"] for o in out)
for k2, v in sorted(c.items()):
    print(f"{k2:40} {v}")
print("kept", sum(1 for o in out if o["route"]), "of", len(out))
