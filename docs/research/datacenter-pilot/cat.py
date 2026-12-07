import json, re, collections, sys

d = json.load(open("digest.json"))
DC = re.compile(r"data[\s-]?cent(?:er|re)s?|hyper-?scale|datacent", re.I)
CATS = [
    ("moratorium", re.compile(r"moratori", re.I)),
    ("incentive", re.compile(r"abatement|\bPILOT\b|payment in lieu|in lieu of tax|industrial revenue|\bIRB\b|tax increment|\bTIF\b|tax incentive|chapter 380|enterprise zone|tax exempt|exemption", re.I)),
    ("devagree", re.compile(r"development agreement|host community|community benefit", re.I)),
    ("landuse", re.compile(r"rezon|re-zon|annex|special use|conditional use|special exception|site plan|\bPUD\b|planned unit|preliminary plat|final plat|variance|land use", re.I)),
    ("textamend", re.compile(r"text amendment|zoning (ordinance|code) amend|amend(ing|ment)? (to )?(the )?(zoning|unified development|land development|municipal) code|definition|permitted use|use table", re.I)),
    ("utility", re.compile(r"substation|megawatt|\bMW\b|transmission|water (service|supply|capacity|use)|gallons|sewer|wastewater|electric (service|rate)|large load|power purchase", re.I)),
    ("nda", re.compile(r"non-?disclosure|confidentiality agreement", re.I)),
    ("own_it", re.compile(r"\b(our|the city'?s|the county'?s|city|county|town|village) data cent(er|re)\b.*(server|backup|network|equipment|recovery|IT)|disaster recovery|colocation|server room|\b911\b|backup data", re.I)),
]
CODE = re.compile(r"\bProject\s+([A-Z][a-z]{2,}(?:\s[A-Z][a-z]+)?)\b")
NOTCODE = set("Manager Management Description Area Site Location Name Number Budget Cost Costs Summary Scope Engineer Funding Schedule Agreement Status The Title Type Overview Information Map Narrative Details Coordinator Timeline Address Updates Statement Experience Online Footprint Phase Plan Review Approval Team Owner Director Limits Total Fund Account Lead Specific Contact Application Proposal Area Report Background".split())

def win(t, n=180):
    m = DC.search(t)
    if not m:
        return t[:2 * n]
    a = max(0, m.start() - n)
    return t[a : m.end() + n]

govs = []
for k, v in d.items():
    s = v["src"]
    seen = set()
    snips = []
    for it in v["items"]:
        t = it["text"] or it.get("where", "")
        w = win(t)
        sig = re.sub(r"\W+", "", w.lower())[:80]
        if sig in seen:
            continue
        seen.add(sig)
        cats = [c for c, r in CATS if r.search(w)]
        relevant = bool(DC.search(t)) or it["kind"] != "dc"
        if it["kind"] == "nda" and not DC.search(t):
            cats = ["nda_other"]
        codes = [c for c in CODE.findall(t) if c.split()[0] not in NOTCODE]
        snips.append(dict(it, w=w, cats=cats, codes=codes))
    cc = collections.Counter(c for sn in snips for c in sn["cats"])
    govs.append(dict(key=k, state=s["state"], name=s["name"], pop=s["population"], govs=s.get("govs"), n=len(snips), cats=dict(cc), snips=snips))
json.dump(govs, open("cat.json", "w"), indent=1)
score = lambda g: sum(g["cats"].get(c, 0) for c in ["moratorium", "incentive", "devagree", "landuse", "textamend", "utility"])
govs.sort(key=lambda g: -score(g))
if len(sys.argv) > 1 and sys.argv[1] == "summary":
    for g in govs:
        print(g["state"], g["name"][:30], g["key"], g["n"], g["cats"])
