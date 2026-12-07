"""Triage the new candidates of the 2026-12-03 re-run (after the 2026 agenda backfill).

  SNAP_DIR=... ESCRIBE_TITLES=... python3 -I rerun_triage.py   -> rerun_triage.csv

Input: rerun_hits.txt, one new candidate per line (agenda_items.id | snapshot_id | platform
initial | vendor item id | governments.id | meeting date | matter id): every live hit of
candidates.sql whose id is not one of the first pass's 386 (evidence.csv + excluded.csv).
SNAP_DIR holds each stored platform answer as <snapshot_id>.json (GET
/admin/agenda-items/snapshot/<snapshot_id>). eScribe answers are whole HTML pages, so their 4
titles come from D1 in ESCRIBE_TITLES (a JSON file kept outside the repo).

The rules are build.py's, unchanged: items are grouped into decisions by build.py's key (same
Legistar matter, else the same title at the same government), the scope rule (opioid mention
and a settlement marker in the item's title, action, description or attachment names) and the
class rules come from classify.py. Every new title was then read by hand; the hand decisions
are below. rerun_triage.csv carries ids and decisions only, never titles.
"""
import csv, hashlib, html, json, os, re, sys
from collections import Counter, defaultdict
from pathlib import Path

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE))
from classify import SETTLEMENT, NOT_SETTLEMENT, NOISE, OPIOID, RULES  # noqa: E402

SNAP = os.environ["SNAP_DIR"]
ESC = {int(k): v for k, v in json.load(open(os.environ["ESCRIBE_TITLES"])).items()}

LIT = "litigation"
# Hand classes (agenda item id of any item in the decision -> class). Where the rules would
# have set the decision aside, the class also keeps it; the reason is given.
CLASS = {
    853988: "report", 855503: "participation", 856928: "plan", 688037: "allocation",
    # Closed sessions on the opioid litigation or settlement. The rules set them aside because
    # NOT_SETTLEMENT's "conference" (meant for opioid conferences, an event) also matches
    # "conference with legal counsel"; like the first pass's Oklahoma County sessions they are
    # kept as litigation.
    564376: LIT, 692883: LIT, 558410: LIT, 676537: LIT,
    # "Opioid Litigation Funds Plan": litigation funds are the settlement proceeds.
    688471: "plan",
    # Funds from the McKinsey opioid litigation (a settling company) assigned to the county fund.
    712491: "allocation",
    865722: "participation", 671893: "participation", 677824: "report", 676992: LIT,
    729296: "funds_in", 645036: "participation", 721483: "committee", 723169: "plan",
    788100: "plan", 793072: "plan", 748511: "participation", 749228: "participation",
    846557: "participation", 889257: "plan", 793345: "report", 708204: "participation",
    711217: "allocation", 706210: "report", 699209: "allocation", 896095: "allocation",
    711858: "report", 758417: "report", 758298: "allocation", 758299: "plan",
    758397: "committee", 758658: "committee", 758659: "allocation", 808797: "participation",
    818551: "allocation", 818412: "plan", 818481: "report", 818709: "report",
    807676: "participation", 918247: "report", 918268: "report", 807975: "plan",
    638269: "funds_in", 594894: LIT, 849209: "funds_in", 849141: LIT, 850391: "plan",
    846710: "funds_in", 752052: "report", 753183: "report", 905193: LIT, 623856: "report",
    623857: "report", 637521: "allocation", 638013: "allocation", 819992: "report",
    626037: "report", 591595: "plan", 657294: LIT,
}
DROP = {
    727937: "list of the county's budget funds; the opioid settlement fund is one line, no decision on it",
}
# New items of a decision the first pass already has (same Legistar matter): the first-pass row
# stays byte for byte as it was; these earlier meetings are not added to it.
OLD_ROW = {667691: "os-0062", 610187: "os-0203"}


def walk(o):
    if isinstance(o, dict):
        yield o
        for v in o.values():
            yield from walk(v)
    elif isinstance(o, list):
        for v in o:
            yield from walk(v)


def norm(s):  # verify_snapshots.py
    s = html.unescape(s or "")
    s = re.sub(r"<[^>]+>", " ", s)
    return re.sub(r"[^a-z0-9$.]+", " ", s.lower()).strip()


def one_line(s):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", s or ""))).strip()


def cls_for(title):  # build.py
    for cls, pat in RULES:
        if re.search(pat, title, re.I):
            return cls
    return "other"


def read_items():
    """Each new hit read from its stored answer, as verify_snapshots.py does."""
    cache, out = {}, []
    for line in open(HERE / "rerun_hits.txt"):
        if not line.strip():
            continue
        iid, sid, p, vi, gid, d, mid = line.strip().split("|")
        iid = int(iid)
        if sid not in cache:
            s = json.load(open(f"{SNAP}/{sid}.json"))
            try:
                parsed = json.loads(s["body"])
            except ValueError:
                parsed = None
            text = s["body"] if parsed is None else " ".join(
                str(v) for o in walk(parsed) for v in o.values() if isinstance(v, str))
            cache[sid] = (hashlib.sha256(s["body"].encode()).hexdigest(), parsed, norm(text))
        sha, parsed, nbody = cache[sid]
        r = {"id": iid, "sid": int(sid), "p": p, "vi": vi, "gid": int(gid), "d": d, "mid": mid,
             "sha": sha, "found": False, "title": "", "action": "", "extra": "", "att": []}
        if p == "l" and isinstance(parsed, list):
            it = next((i for i in parsed if str(i.get("EventItemId")) == vi), None)
            if it:
                r.update(found=True, title=it.get("EventItemTitle") or "")
                r["action"] = " ".join(str(it.get(k) or "") for k in
                                       ("EventItemActionName", "EventItemPassedFlagName")).strip()
                r["extra"] = " ".join(str(it.get(k) or "") for k in
                                      ("EventItemActionText", "EventItemMatterName",
                                       "EventItemAgendaNote", "EventItemMinutesNote"))
                r["att"] = [a.get("MatterAttachmentName", "") for a in
                            (it.get("EventItemMatterAttachments") or [])]
        elif p == "c" and parsed is not None:
            it = next((i for i in walk(parsed) if str(i.get("id")) == vi and "agendaObjectItemName" in i), None)
            if it:
                r.update(found=True, title=one_line(it.get("agendaObjectItemName")))
                r["action"] = it.get("agendaObjItemStatusName") or ""
                r["extra"] = " ".join(str(it.get(k) or "") for k in
                                      ("agendaObjectItemDescription", "agendaObjectItemHtmlContent",
                                       "fiscalImpactSummary"))
                r["att"] = [a.get("fileName") or a.get("name") or "" for a in
                            (it.get("attachmentsList") or it.get("attachments") or []) if isinstance(a, dict)]
        else:
            r["title"] = ESC[iid]
            r["found"] = norm(r["title"])[:60] in nbody
        t = norm(r["title"])
        r["quote_check"] = "exact" if t and t in nbody else ("prefix" if t[:80] in nbody else "missing")
        r["extra"] = one_line(r["extra"])
        out.append(r)
    return out


def triage(items):
    groups = defaultdict(list)
    for c in items:
        groups[(c["gid"], c["mid"] or re.sub(r"\W+", " ", c["title"].lower())[:120])].append(c)
    out = []
    for its in groups.values():
        its.sort(key=lambda c: (c["d"], c["id"]))
        ids = {c["id"] for c in its}
        main = its[-1]  # build.py cites the latest passed meeting; the class rule reads its title
        title = re.sub(r"\s+", " ", main["title"]).strip()
        ctx = " ".join([main["extra"]] + main["att"])
        if NOISE.search(title):
            reason = "noise"
        elif NOT_SETTLEMENT.search(title):
            reason = "other opioid funding (state/federal grant, donation, event)"
        elif not OPIOID.search(title + " " + ctx):
            reason = "no opioid mention (matched another abatement or settlement)"
        elif not (SETTLEMENT.search(title) or SETTLEMENT.search(ctx)):
            reason = "opioid item; record does not say the money is settlement money"
        else:
            reason = ""
        hand = next((CLASS[i] for i in ids if i in CLASS), None)
        old = next((OLD_ROW[i] for i in ids if i in OLD_ROW), None)
        drop = next((DROP[i] for i in ids if i in DROP), None)
        if old:
            dec, cat = "first_pass_row", f"same decision as {old} (same matter); that row unchanged"
        elif drop:
            dec, cat = "drop", drop
        elif hand:
            dec, cat = "keep", hand
        elif reason:
            dec, cat = "drop", reason
        else:
            dec, cat = "keep", cls_for(title)
        assert cat != "other", main["id"]
        for c in its:
            out.append({"agenda_item_id": c["id"], "platform": {"l": "legistar", "c": "civicclerk",
                        "e": "escribe"}[c["p"]], "gov_id": c["gid"], "date": c["d"],
                        "snapshot_row": c["sid"], "item_found_in_stored_answer": c["found"],
                        "quote_check": c["quote_check"], "decision_group": its[0]["id"],
                        "decision": dec, "category": cat})
    return out


if __name__ == "__main__":
    items = read_items()
    out = triage(items)
    out.sort(key=lambda r: (r["decision_group"], r["agenda_item_id"]))
    with open(HERE / "rerun_triage.csv", "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(out[0]))
        w.writeheader()
        w.writerows(out)
    grp = {r["decision_group"]: r for r in out}
    print(len(out), "items,", len(grp), "decisions;", Counter(r["decision"] for r in out),
          Counter(r["quote_check"] for r in out))
    print("decisions:", Counter(r["decision"] for r in grp.values()))
    for k, n in Counter(r["category"] for r in grp.values()).most_common():
        print(n, k)
    used = {r["agenda_item_id"] for r in out}
    print("hand ids not in hits:", (set(CLASS) | set(DROP) | set(OLD_ROW)) - used)
