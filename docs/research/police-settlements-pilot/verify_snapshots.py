"""Confirm each candidate against the stored platform answer it was loaded from.

The agenda-items loader stored every Legistar/CivicClerk/eScribe answer raw in R2 and registered
it in source_snapshots. This script reads those answers back (GET /admin/agenda-items/snapshot/:id,
saved as SNAP_DIR/<id>.json), checks the sha256 against the one D1 recorded, finds the item, and
confirms the title word for word in the raw answer. It also pulls the item's action text,
description and attachment names, which can name the department the claim involves.

  python3 verify_snapshots.py CANDS_JSON SNAP_DIR OUT_JSON
"""
import hashlib, html, json, re, sys

cands = json.load(open(sys.argv[1]))
snap_dir, out_path = sys.argv[2], sys.argv[3]

def norm(s):
    s = html.unescape(s or "")
    s = re.sub(r"<[^>]+>", " ", s)
    return re.sub(r"[^a-z0-9$.]+", " ", s.lower()).strip()

def walk(o):
    if isinstance(o, dict):
        yield o
        for v in o.values():
            yield from walk(v)
    elif isinstance(o, list):
        for v in o:
            yield from walk(v)

cache = {}
out = []
for c in cands:
    sid = c["snapshot_id"]
    if sid not in cache:
        s = json.load(open(f"{snap_dir}/{sid}.json"))
        sha = hashlib.sha256(s["body"].encode()).hexdigest()
        try:
            parsed = json.loads(s["body"])
        except ValueError:
            parsed = None
        # Search the decoded text: JSON answers escape line breaks and non-ASCII characters.
        text = s["body"] if parsed is None else " ".join(
            str(v) for o in walk(parsed) for v in o.values() if isinstance(v, str))
        cache[sid] = (s, sha, parsed, norm(text))
    s, sha, parsed, nbody = cache[sid]
    rec = {"id": c["id"], "sha_ok": sha == c["snap_sha"], "item_found": False, "extra": "",
           "action": "", "attachments": []}
    if c["platform"] == "legistar" and isinstance(parsed, list):
        it = next((i for i in parsed if str(i.get("EventItemId")) == c["vi"]), None)
        if it:
            rec["item_found"] = True
            rec["action"] = " ".join(str(it.get(k) or "") for k in
                                     ("EventItemActionName", "EventItemPassedFlagName")).strip()
            rec["extra"] = " ".join(str(it.get(k) or "") for k in
                                    ("EventItemActionText", "EventItemMatterName", "EventItemAgendaNote",
                                     "EventItemMinutesNote"))
            rec["attachments"] = [a.get("MatterAttachmentName", "") for a in
                                  (it.get("EventItemMatterAttachments") or [])]
            rec["tally"] = it.get("EventItemTally")
    elif c["platform"] == "civicclerk" and parsed is not None:
        it = next((i for i in walk(parsed) if str(i.get("id")) == c["vi"] and "agendaObjectItemName" in i), None)
        if it:
            rec["item_found"] = True
            rec["action"] = it.get("agendaObjItemStatusName") or ""
            rec["extra"] = " ".join(str(it.get(k) or "") for k in
                                    ("agendaObjectItemDescription", "agendaObjectItemHtmlContent",
                                     "fiscalImpactSummary"))
            rec["attachments"] = [a.get("fileName") or a.get("name") or "" for a in
                                  (it.get("attachmentsList") or it.get("attachments") or [])
                                  if isinstance(a, dict)]
    else:
        rec["item_found"] = norm(c["title"])[:60] in nbody
    t = norm(c["title"])
    rec["quote_check"] = "exact" if t and t in nbody else ("prefix" if t[:80] in nbody else "missing")
    rec["extra"] = re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", rec["extra"]))).strip()
    out.append(rec)

json.dump(out, open(out_path, "w"))
from collections import Counter
print(Counter((r["sha_ok"], r["item_found"], r["quote_check"]) for r in out))
