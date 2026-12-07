"""Triage the new candidates of the 2026-12-03 re-run (after the 2026 agenda backfill).

  SNAP_DIR=... ESCRIBE_TITLES=... python3 -I rerun_triage.py   -> rerun_triage.csv

Input: rerun_hits.txt, one new candidate per line (agenda_items.id | snapshot_id | platform
initial | vendor item id | governments.id | meeting date): every live hit of candidates.sql whose
id is not one of the first pass's 980 (evidence.csv + excluded.csv). SNAP_DIR holds each stored
platform answer (GET /admin/agenda-items/snapshot/<snapshot_id>, saved as <id>.body). eScribe
answers are whole HTML pages, so their 16 titles come from D1 in ESCRIBE_TITLES (a JSON file kept
outside the repo: titles name private people).

The rules are build.py's (markers searched in the item's title, action, description and
attachment names); every title was then read by hand. KEEP and DROP below are the hand
decisions. rerun_triage.csv carries ids and decisions only, never titles.
"""
import csv, html, json, os, re, sys
from collections import Counter
from pathlib import Path

HERE = Path(__file__).parent
SNAP = os.environ["SNAP_DIR"]
ESC = {int(k): v for k, v in json.load(open(os.environ["ESCRIBE_TITLES"])).items()}

# agenda item id -> decision group (rerun_build.py turns each group into one evidence row)
KEEP = {
    790560: "galveston-1",
    852583: "yonkers-2", 852600: "yonkers-2",
    852673: "yonkers-3", 852720: "yonkers-3",
    684227: "larimer-1",
    919767: "lakecharles-1", 919817: "lakecharles-1",
    668908: "parker-1", 669147: "parker-1",
}
WC = "workers' compensation for a police officer; not a claim against the department"
KC_FUND = "money moved to the police department for legal settlements; no claim settled on the record"
KC_OVERAGE = "police budget-overage fund ordinance; not a claim settlement"
MKE_REPORT = "informational report on settlement payments; no claim settled on the record"
MDSA = "labour settlement with the deputy sheriffs' association; not a conduct claim"
FORFEIT = "forfeiture judgment in the sheriff's or constable's favour, not a claim against it"
CLOSED_CAT = "closed-session item that mentions police, sheriff or jail; no settlement on the record"
DROP = {
    724366: "sheriff's budget dispute with the county; not a conduct claim",
    724672: "sheriff's budget dispute with the county; not a conduct claim",
    736437: WC, 745456: WC, 907300: WC, 909709: WC, 910666: WC,
    569099: "civil-rights settlement; the record does not name police, a sheriff or a jail",
    569534: "civil-rights settlement; the record does not name police, a sheriff or a jail",
    873556: FORFEIT, 873558: FORFEIT, 873559: FORFEIT, 790956: FORFEIT,
    920074: "'Police Jury' is the parish governing body, not a police department",
    882911: KC_FUND, 882916: KC_FUND, 883099: KC_FUND, 883408: KC_FUND, 883700: KC_FUND,
    883761: KC_FUND,
    822417: MDSA, 822622: MDSA, 823608: MDSA,
    760786: "claim or lawsuit received; no settlement on the record",
    588973: CLOSED_CAT, 589798: CLOSED_CAT, 671161: CLOSED_CAT, 675106: CLOSED_CAT,
    675172: CLOSED_CAT, 849257: CLOSED_CAT, 887118: CLOSED_CAT,
}
for i in (875382, 877701, 878176, 878561, 879894, 881118, 881786, 882878, 883394, 883701,
          883768, 883769, 884079, 884305, 884595, 885173, 886241, 887350, 887825):
    DROP[i] = KC_OVERAGE
for i in (808962, 809312, 813227, 813433, 817059, 817303, 819112, 819203, 819995, 820034,
          822419, 822606):
    DROP[i] = MKE_REPORT

# build.py's rules, unchanged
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
DEPT_SENTENCE = re.compile(r"Settles a claim involving (?:the )?([^.]+)\.")


def walk(o):
    if isinstance(o, dict):
        yield o
        for v in o.values():
            yield from walk(v)
    elif isinstance(o, list):
        for v in o:
            yield from walk(v)


def one_line(s):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", s or ""))).strip()


cache, out = {}, []
for line in open(HERE / "rerun_hits.txt"):
    if not line.strip():
        continue
    iid, sid, p, vi, gid, d = line.strip().split("|")
    iid = int(iid)
    if sid not in cache:
        try:
            cache[sid] = json.loads(open(f"{SNAP}/{sid}.body", encoding="utf-8").read())
        except ValueError:
            cache[sid] = None
    parsed, title, action, extra, att, found = cache[sid], "", "", "", [], False
    if p == "l" and isinstance(parsed, list):
        it = next((i for i in parsed if str(i.get("EventItemId")) == vi), None)
        if it:
            found, title = True, it.get("EventItemTitle") or ""
            action = " ".join(str(it.get(k) or "") for k in ("EventItemActionName", "EventItemPassedFlagName"))
            extra = " ".join(str(it.get(k) or "") for k in ("EventItemActionText", "EventItemMatterName",
                                                             "EventItemAgendaNote", "EventItemMinutesNote"))
            att = [a.get("MatterAttachmentName", "") for a in (it.get("EventItemMatterAttachments") or [])]
    elif p == "c" and parsed is not None:
        it = next((i for i in walk(parsed) if str(i.get("id")) == vi and "agendaObjectItemName" in i), None)
        if it:
            found, title = True, it.get("agendaObjectItemName") or ""
            action = it.get("agendaObjItemStatusName") or ""
            extra = " ".join(str(it.get(k) or "") for k in ("agendaObjectItemDescription",
                                                             "agendaObjectItemHtmlContent", "fiscalImpactSummary"))
            att = [a.get("fileName") or a.get("name") or "" for a in
                   (it.get("attachmentsList") or it.get("attachments") or []) if isinstance(a, dict)]
    elif p == "e":
        title = ESC[iid]
        found = re.sub(r"\W+", "", title[:40]).lower() in re.sub(r"\W+", "", html.unescape(
            open(f"{SNAP}/{sid}.body", encoding="utf-8").read())).lower()
    t, text = one_line(title), one_line(" ".join([title, action, extra] + att))
    dept_m = DEPT_SENTENCE.search(t)
    if iid in KEEP:
        dec, cat = "keep", KEEP[iid]
    elif iid in DROP:
        dec, cat = "drop", DROP[iid]
    elif dept_m and "liability claims" in t:
        dec, cat = "drop", "settlement of a claim against another department (stated in the record)"
    elif not POL.search(text):
        dec, cat = "drop", "settlement or judgment; no police, sheriff or jail marker in the item's record"
    elif CLOSED.search(t):
        dec, cat = "drop", CLOSED_CAT
    elif COUNSEL.search(t):
        dec, cat = "drop", "counsel, defence or experts; mentions police, sheriff or jail; no settlement"
    elif CLAIM_FILED.search(t):
        dec, cat = "drop", "claim or lawsuit received; no settlement on the record"
    elif SETTLE.search(t):
        dec, cat = "drop", "settlement with a vendor or other party; not a conduct claim"
    else:
        dec, cat = "drop", "mentions police, sheriff or jail; not a claim settlement"
    out.append({"agenda_item_id": iid, "platform": {"l": "legistar", "c": "civicclerk", "e": "escribe"}[p],
                "gov_id": gid, "date": d, "snapshot_row": sid, "item_found_in_stored_answer": found,
                "decision": dec, "category": cat})

with open(HERE / "rerun_triage.csv", "w", newline="") as f:
    w = csv.DictWriter(f, fieldnames=list(out[0]))
    w.writeheader()
    w.writerows(out)
print(len(out), Counter(r["decision"] for r in out), Counter(r["item_found_in_stored_answer"] for r in out))
for k, n in Counter(r["category"] for r in out if r["decision"] == "drop").most_common():
    print(n, k)
missing = set(KEEP) | set(DROP)
print("hand ids not in hits:", missing - {r["agenda_item_id"] for r in out})
