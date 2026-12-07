"""Build evidence.csv and excluded.csv from the candidates (D1 dump) and the snapshot check.

  python3 build.py CANDS_JSON VER_JSON   -> evidence.csv, excluded.csv, prints counts

A candidate is kept only when its own official record (title, action, description or attachment
names, all read from the stored platform answer) says (1) the body settles a claim, pays a
judgment or approves a payment in full satisfaction of a claim, and (2) the claim is against a
police department, sheriff's office, jail, or a named officer or deputy. Every kept item was read
by a person; KEEP below holds those decisions. Nothing is inferred from outside the record: a
department is filled only when the record names it, and claim_type stays "not stated" unless the
record says what the claim alleged.

excluded.csv lists every other candidate by id and category. Titles are not copied there: many
name private people or addresses unrelated to any police claim.
"""
import csv, json, re, sys
from collections import Counter, defaultdict

from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))  # python3 -I leaves the script's folder off sys.path
from captions import redact_captions  # noqa: E402  people's names out of captions and payees (privacy)

cands = {c["id"]: c for c in json.load(open(sys.argv[1]))}
ver = {r["id"]: r for r in json.load(open(sys.argv[2]))}

# Hand decisions: agenda item id -> (group key, department as stated, where the department is
# stated). Denver's resolutions state the department in their own text ("Settles a claim involving
# the Denver Police Department"); that sentence is read by DEPT_SENTENCE, so Denver items carry
# None here and are kept only when the sentence names the police or sheriff department.
OCCJA = ("Oklahoma County Criminal Justice Authority",
         "county record: OCCJA items are requested by its Jail Administrator (e.g. item 485191)")
KEEP = {
    155095: ("yonkers-1", "not named; claim alleges excessive force while detaining", "title"),
    538104: ("gaston-1", "Sheriff's Office", "title"),
    543713: ("annarbor-1", "not named; defendant is an officer", "title (caption: v Officer ...)"),
    # Oklahoma County: one decision per case. A case can take several items: settlement and
    # stipulated judgment, then terms and amount, or the county treasurer buying the judgment.
    487939: ("okco-1", "Oklahoma County Jail Trust (co-defendant)",
             "same case number in item 488151, which names The Oklahoma County Jail Trust"),
    488228: ("okco-1", "Oklahoma County Jail Trust (co-defendant)",
             "same case number in item 488151, which names The Oklahoma County Jail Trust"),
    485409: ("okco-2",) + OCCJA, 485663: ("okco-2",) + OCCJA,
    486186: ("okco-3",) + OCCJA, 487160: ("okco-3",) + OCCJA,
    486676: ("okco-4",) + OCCJA, 488390: ("okco-4",) + OCCJA,
    487306: ("okco-5",) + OCCJA,
    488050: ("okco-6",) + OCCJA,
}
DEPT_SENTENCE = re.compile(r"Settles a claim involving (?:the )?([^.]+)\.")
POLICE_DEPT = re.compile(r"police|sheriff", re.I)

# Candidates that mention police, a sheriff or a jail but are not kept, with the reason.
DROP = {
    470497: "settlement names the police officers' association, not the department, as defendant",
    469796: "closed-session listing of the same case (police association defendant)",
    469872: "closed-session listing of the same case (police association defendant)",
    13864: "'Police Jury' is the parish governing body, not a police department",
    509635: "retirement system lawsuit, not a police conduct claim",
    510213: "retirement system lawsuit, not a police conduct claim",
    21608: "forfeiture judgment in the sheriff's favour, not a claim against it",
    21609: "forfeiture judgment in the sheriff's favour, not a claim against it",
    488619: "closed session on 'settlement funding' for a jail-authority case; no terms on the record",
    488620: "closed session on 'settlement funding' for a jail-authority case; no terms on the record",
    488621: "closed session on 'settlement funding' for a jail-authority case; no terms on the record",
    488622: "closed session on 'settlement funding' for a jail-authority case; no terms on the record",
    492519: "closed-session item on a lawsuit against officers; the record states no settlement",
    492536: "closed-session item on a lawsuit against officers; the record states no settlement",
    1347: "case listed for closed session; no settlement on the record",
    470549: "case listed for closed session; no settlement on the record",
    524176: "complaint against an officer before the police and fire commission; not a claim settlement",
    76725: "complaint against an officer before the police and fire commission; not a claim settlement",
    486675: "raises ratified to moot a lawsuit about jail staff pay; not a conduct claim",
}

POL = re.compile(r"\b(police|sheriff|jail|detention|correction(?:al|s)|inmate|excessive force|"
                 r"civil rights|1983|false arrest|wrongful arrest|wrongful death|wrongful conviction|"
                 r"wrongful incarceration|malicious prosecution|taser|use of force|in custody|"
                 r"law enforcement|constable|marshal)\b", re.I)
CLOSED = re.compile(r"closed session|executive session|conference with legal counsel|"
                    r"confidential communications|54956\.9|551\.071", re.I)
COUNSEL = re.compile(r"defend|indemnif|legal services|legal representation|professional services|"
                     r"engagement letter|outside legal counsel|consulting services|expert", re.I)
CLAIM_FILED = re.compile(r"^(claim|lawsuit) by\b", re.I)
SETTLE = re.compile(r"settle|judgment|judgement", re.I)
CLAIM_TYPES = [("excessive force", r"excessive force"), ("wrongful death", r"wrongful death"),
               ("false arrest", r"false arrest|wrongful arrest"), ("civil rights", r"civil rights|1983"),
               ("malicious prosecution", r"malicious prosecution")]
MONEY = re.compile(r"\$\s?([0-9][0-9,]*(?:\.[0-9]+)?)")
CASE_NO = re.compile(r"\b((?:CIV|CV)-\d{2,4}-\d+(?:-[A-Z]+)?|\d{1,2}-cv-[0-9A-Z-]*\d|"
                     r"(?:20)?\d{2}CV0?\d{4,6})", re.I)


def one_line(s):
    return re.sub(r"\s+", " ", s or "").strip()


def vote_tally(votes):
    if not votes:
        return ""
    vs = votes.split(",")
    yes, no = vs.count("yes"), vs.count("no")
    return f"{yes}-{no}" + (f" ({len(vs) - yes - no} absent or other)" if len(vs) - yes - no else "")


def agency_kind(dept):
    if re.search(r"jail|criminal justice authority", dept, re.I):
        return "jail"
    if re.search(r"sheriff", dept, re.I):
        return "sheriff"
    return "police"   # a police department, or an officer / police detention named in the record


def decision_kind(text):
    kinds = []
    if re.search(r"adverse judgment", text, re.I):
        kinds.append("judgment (appeal waived)")
    if re.search(r"settle", text, re.I):
        kinds.append("settlement")
    if re.search(r"stipulated judgment", text, re.I):
        kinds.append("stipulated judgment")
    if re.search(r"purchase of the judgment", text, re.I):
        kinds.append("judgment purchased by county treasurer")
    return "; ".join(kinds) or "payment in full satisfaction of claims"


def record_text(c):
    v = ver[c["id"]]
    return " ".join([c["title"], c["action"] or "", v["extra"] or ""] + [a or "" for a in v["attachments"]])


kept, excluded = defaultdict(list), []
for i, c in sorted(cands.items()):
    title = one_line(c["title"])
    text = one_line(record_text(c))
    dept_m = DEPT_SENTENCE.search(title)
    if i in KEEP:
        kept[KEEP[i][0]].append((c, KEEP[i][1], KEEP[i][2]))
        continue
    if dept_m and "liability claims" in title:
        if POLICE_DEPT.search(dept_m.group(1)):
            kept[f"{c['gid']}-{c['matter_file'] or i}"].append((c, dept_m.group(1), "title"))
            continue
        cat = "settlement of a claim against another department (stated in the record)"
    elif i in DROP:
        cat = DROP[i]
    elif not POL.search(text):
        cat = "settlement or judgment; no police, sheriff or jail marker in the item's record"
    elif CLOSED.search(title):
        cat = "closed-session item that mentions police, sheriff or jail; no settlement on the record"
    elif COUNSEL.search(title):
        cat = "counsel, defence or experts; mentions police, sheriff or jail; no settlement"
    elif CLAIM_FILED.search(title):
        cat = "claim or lawsuit received; no settlement on the record"
    elif SETTLE.search(title):
        cat = "settlement with a vendor or other party; not a conduct claim"
    else:
        cat = "mentions police, sheriff or jail; not a claim settlement"
    excluded.append({"state": c["state"], "government": c["gov"], "date": c["d"],
                     "platform": c["platform"], "category": cat,
                     "evidence": c["detail_url"] or c["agenda_url"] or "", "agenda_item_id": i})

rows = []
for key, items in kept.items():
    items.sort(key=lambda t: (t[0]["d"], t[0]["id"]))
    passed = [t for t in items if t[0]["outcome"] == "passed"]
    c, dept, dept_src = (passed or items)[-1]
    # The amount is read from whichever item of the decision states one (Oklahoma County: 08-12).
    amount = ""
    for it in items:
        m = MONEY.search(one_line(it[0]["title"]))
        if m:
            amount = m.group(1).replace(",", "")
    text = " ".join(record_text(t[0]) for t in items)
    # A law firm's name ("Civil Rights Litigation Group, PLLC") is not an allegation.
    alleged = re.sub(r"Civil Rights Litigation Group", "", " ".join(one_line(t[0]["title"]) for t in items))
    ctypes = [name for name, pat in CLAIM_TYPES if re.search(pat, alleged, re.I)]
    case_m = next((m for t in items for m in [CASE_NO.search(one_line(t[0]["title"]))] if m), None)
    v = ver[c["id"]]
    rows.append({
        "state": c["state"], "government": c["gov"], "population": c["pop"], "gov_id": c["gid"],
        "platform": c["platform"], "date": c["d"], "body": one_line(c["body"]),
        "outcome": c["outcome"] or "", "action": one_line(v["action"]),
        "vote": vote_tally(c["votes"]),
        "amount_stated": f"{float(amount):.2f}" if amount else "",
        "agency_kind": agency_kind(dept),
        "decision_stated": decision_kind(" ".join(one_line(t[0]["title"]) for t in items)),
        "department_stated": dept, "department_source": dept_src,
        "claim_type_stated": "; ".join(ctypes) or "not stated",
        "case_number": case_m.group(1) if case_m else "",
        "meeting_dates": " ".join(sorted({t[0]["d"] for t in items})),
        "evidence": c["detail_url"] or c["agenda_url"] or "",
        "source_file": c["snap_url"],
        "quote": redact_captions(one_line(c["title"])[:600]),
        "snapshot_row": c["snapshot_id"], "snapshot_sha256": c["snap_sha"],
        "snapshot_fetched_at": c["snap_at"],
        "quote_check": v["quote_check"] if v["sha_ok"] else "sha_mismatch",
        "agenda_item_ids": " ".join(str(t[0]["id"]) for t in items),
    })

rows.sort(key=lambda r: (r["state"], r["government"], r["date"], r["quote"]))
for n, r in enumerate(rows, 1):
    r["row_id"] = f"ps-{n:04d}"
cols = ["row_id"] + [k for k in rows[0] if k != "row_id"]
with open("evidence.csv", "w", newline="") as f:
    w = csv.DictWriter(f, fieldnames=cols)
    w.writeheader()
    w.writerows(rows)
excluded.sort(key=lambda r: (r["category"], r["state"], r["government"], r["date"], r["agenda_item_id"]))
with open("excluded.csv", "w", newline="") as f:
    w = csv.DictWriter(f, fieldnames=list(excluded[0]))
    w.writeheader()
    w.writerows(excluded)
print(len(rows), "decisions,", len({r["gov_id"] for r in rows}), "governments;", len(excluded), "excluded")
print(Counter(r["department_stated"] for r in rows))
for k, n in Counter(r["category"] for r in excluded).most_common():
    print(n, k)
