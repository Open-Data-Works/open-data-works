"""Liability subset of cands: settlement/judgment/claim-against/lawsuit items, not AP, not off-topic."""
import json, re, sys
c = json.load(open(sys.argv[1]))
LIAB = re.compile(r"settle|judgment|judgement|lawsuit|litigation|claim(?!s docket)|\bv\.|\bvs\.?\b", re.I)
OFF = re.compile(r"quit-?\s?claim|unclaimed|opioid|opiod|juul|tobacco|pfas|afff|fire fighting foam|monsanto|right[- ]of[- ]way|easement|tax (appeal|certiorari)|tax court|assessment appeal|\bFDEP\b|fee settlement|acquisition and settlement|proclaim|proclamation|settlers?\b|settlement investments|grievance|collective bargaining|\bbudget\b|wildlife|warrant|comptroller claim|insurance trust pool|condemnation|eminent domain|foreclos|claim vouchers?|claim checks?|claims? roster|claims? for payment|claims approval|claims and/or payroll|claims entered|committee claims|hope trust|regular claims|claims associated|claim.s list|^claims \\d|atmos|negotiated settlement|rate case|claims administrat\\w* service|professional services|legal service|insurance proceeds|insurance claim from the|wrecked|claims of the city|claim to intralinks|non-commissioners|reclaimed|rezone|red flag|deductible invoices|claims and litigation report|mortgage", re.I)
CLOSED = re.compile(r"closed session|executive session|confidential session|54956|551\.071|19\.85|42\.30\.110|21\.5|13D\.05|attorney[- ]client|conference with legal counsel|in camera", re.I)
out = []
seen = set()
for o in c:
    k = (o["meeting_url"], o["vi"], o["title"])
    if k in seen: continue
    seen.add(k)
    t = o["title"]
    if o["ap"] or not LIAB.search(t) or OFF.search(t): continue
    o["closed"] = bool(CLOSED.search(t))
    out.append(o)
json.dump(out, open(sys.argv[2], "w"), indent=0)
op = [o for o in out if not o["closed"]]
print("liability", len(out), "closed", len(out) - len(op), "open", len(op),
      "open w/ atts", sum(1 for o in op if o["atts"]), "files", sum(len(o["atts"]) for o in op),
      "MB", round(sum((a.get("size") or 0) for o in op for a in o["atts"]) / 1e6, 1),
      "closed w/ atts", sum(1 for o in out if o["closed"] and o["atts"]))
