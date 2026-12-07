"""Every number in SUMMARY.md and README.md, computed from evidence.csv and verify_log.csv."""
import csv, collections, re

E = list(csv.DictReader(open("evidence.csv")))
L = list(csv.DictReader(open("verify_log.csv")))
govs = {e["gov_id"]: e for e in E}
print("rows", len(E), "governments", len(govs), "states", len({e["state"] for e in E}))
print("population", sum(int(g["population"] or 0) for g in govs.values()))
print("candidates", len(L), "verified", sum(r["verified"] == "yes" for r in L))
print("by platform", collections.Counter((r["platform"], r["verified"]) for r in L))
print("by class", collections.Counter(e["cls"] for e in E))
print("by instrument", collections.Counter(e["instrument"] or "other" for e in E))
deals = [e for e in E if e["cls"] in ("deal", "secrecy", "secrecy_terminated", "terminated")]
print("deal-like rows", len(deals), "governments", len({e["gov_id"] for e in deals}))
print("recipient named", sum(1 for e in deals if e["recipient"]), "amount stated", sum(1 for e in deals if e["amount_stated"]),
      "term stated", sum(1 for e in deals if e["term_stated"]), "jobs stated", sum(1 for e in deals if e["jobs_stated"]))
print("outcome", collections.Counter(e["outcome"] or "none recorded" for e in E))
print("vote tally recorded", sum(1 for e in E if e["vote_tally"]), "split votes", sum(1 for e in E if re.match(r"^\d+-[1-9]", e["vote_tally"])))
sec = [e for e in E if e["secrecy_signal"]]
print("secrecy rows", len(sec), "governments", len({e["gov_id"] for e in sec}))
code = [e for e in E if re.search(r"Project|PROJECT|Confidential", e["secrecy_signal"])]
print("code name / confidential rows", len(code), sorted({e["government"] for e in code}))
ex = [e for e in E if re.search(r"(?i)executive|closed|551\.0", e["secrecy_signal"])]
print("closed-session rows", len(ex), sorted({e["government"] for e in ex}))
nda = [e for e in E if re.search(r"(?i)disclosure", e["secrecy_signal"])]
print("NDA rows", len(nda), sorted({e["government"] for e in nda}))
dc = [e for e in E if e["datacenter_link"]]
print("data-center rows", len(dc), sorted({e["government"] for e in dc}))
print("by state (rows, governments)")
for st, rows in sorted(collections.Counter(e["state"] for e in E).items(), key=lambda x: -x[1]):
    print(" ", st, rows, len({e["gov_id"] for e in E if e["state"] == st}))
print("largest stated amounts")
def val(a):
    v = float(re.sub(r"[^\d.]", "", a.lower().replace("million", "").replace("billion", "")).rstrip(".") or 0)
    return v * (1e6 if "million" in a.lower() else 1e9 if "billion" in a.lower() else 1)
for e in sorted([e for e in E if e["amount_stated"]], key=lambda e: -val(e["amount_stated"]))[:12]:
    print(" ", e["row_id"], e["state"], e["government"], e["amount_stated"], e["instrument"], e["recipient"], e["outcome"], e["quote"][:90])
