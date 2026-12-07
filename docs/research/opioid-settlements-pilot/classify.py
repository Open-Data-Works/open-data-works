"""Rule-based first pass over candidate agenda items (titles from D1 agenda_items).

Every class is then read by hand; overrides live in overrides.csv. Usage:
  python3 classify.py CANDS_JSON  -> prints id|cls|settlement|title, writes groups.json beside it
"""
import json, re, sys
from collections import defaultdict

SETTLEMENT = re.compile(
    r"settlement|opioid\W+(?:\w+\W+){0,3}(?:abatement|remediation)|abatement\W+(?:\w+\W+){0,2}opioid|"
    r"regional abatement fund|oneohio|remnant defendant|national opioid (?:trust|litigation)|"
    r"\bOAA\b|GOCAT|opioid settlement fund|purdue|sackler|mckesson|amerisource|cardinal health|"
    r"janssen|teva|allergan|walgreen|cvs|walmart|kroger|albertson|publix|mallinckrodt|hikma|indivior",
    re.I)
NOT_SETTLEMENT = re.compile(
    r"state opioid response|comprehensive opioid, stimulant|overdose data to action|"
    r"\bSOR\b|opioid use disorder grant from|narcan kits|opioid (awareness|abuse) day|"
    r"conference", re.I)
NOISE = re.compile(r"purdue ave|340b|privilege licen|tobacco licen|alcoholic beverage|architect", re.I)
OPIOID = re.compile(r"opioid|opiod|opiate|oneohio|\bOAA\b|GOCAT|17-MD-2804|MDL (?:No\. )?2804", re.I)
SPEND = (r"\$|appropriat|contract with|agreement with|grant contract|grant to|funding to|fund(?:ing)? for|"
         r"distribute|expenditure of|direct(?:ing)? the expenditure|budget (?:amendment|adjustment|transfer|ordinance)|"
         r"transfer|sub-?recipient|subgrant|allocation of|use of opioid settlement funds|purchase order")
RULES = [
    ("participation", r"participat\w*,? (?:in|as)\b.{0,80}settlement|settlement participation|"
                      r"participation (?:and release|agreement|form)|release form|opt in|opt-in|"
                      r"join the state.{0,80}settlement|to join\b.{0,60}settlement|"
                      r"^albertsons? (?:national )?opioid settlement|settlement - albertsons|"
                      r"settlement with albertson|proposed settlement|remnant defendants|settlement documents|"
                      r"claims settlement|settlement of opioid-related claims"),
    ("funds_in", r"^(?!.*(?:appropriat|contract with|agreement with|expend)).*(?:\bapply\b|application|"
                 r"\baccept|certif|deposit|insertion of a specific item of revenue)"),
    ("allocation", SPEND),
    ("plan", r"\bplan\b|strategic|priority list|funding program|grant program|policy|framework|"
             r"process for allocating|project ordinance"),
    ("committee", r"committee|council|advisory|task force|steering|board\b.*appoint|appointment"),
    ("allocation", r"\$|appropriat|contract|agreement|grant|award|fund(ing|s)? (to|for)|"
                   r"expend|distribute|budget (amendment|adjustment|transfer|ordinance)|transfer|"
                   r"purchase|allocat|reallocat|sub-?recipient|memorandum"),
    ("funds_in", r"accept|certif|deposit|receipt|revenue"),
    ("report", r"update|report|presentation|discussion|review|overview|spending"),
]

def classify(title):
    t = title
    if NOISE.search(t):
        return "noise"
    settle = bool(SETTLEMENT.search(t)) and bool(OPIOID.search(t)) and not NOT_SETTLEMENT.search(t)
    for cls, pat in RULES:
        if re.search(pat, t, re.I):
            return cls if settle else ("other_opioid_" + cls)
    return "other" if settle else "other_opioid"

if __name__ == "__main__":
    rows = json.load(open(sys.argv[1]))
    g = defaultdict(list)
    for r in rows:
        k = (r["gid"], r["matter_id"] or re.sub(r"\W+", " ", r["title"].lower())[:120])
        g[k].append(r)
    for k, rs in sorted(g.items(), key=lambda kv: (kv[1][0]["state"], kv[1][0]["gov"], kv[1][0]["d"])):
        rs.sort(key=lambda r: r["d"])
        r = rs[-1]
        print(f"{r['id']}|{classify(r['title'])}|{r['state']}|{r['gov'][:18]}|{re.sub(chr(92)+'s+',' ',r['title'])[:150]}")
