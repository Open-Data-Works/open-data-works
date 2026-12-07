"""Confirm each kept candidate against the stored platform answer it was loaded from.

Reads the answers read_stored.mjs saved (SNAP_DIR/<snapshot_id>.body, already sha-checked against
source_snapshots in SNAP_DIR/stored.json), finds the item by its vendor id, confirms the title word
for word, and pulls the item's full record text (action text, description, attachment names),
which is where a justification is usually stated.

  python3 verify_snapshots.py CANDS_JSON GROUPS_JSON SNAP_DIR OUT_JSON
"""
import html, json, re, sys

cands = {r["id"]: r for r in json.load(open(sys.argv[1]))}
groups = json.load(open(sys.argv[2]))
snap_dir, out_path = sys.argv[3], sys.argv[4]
stored = {s["snapshot_id"]: s for s in json.load(open(f"{snap_dir}/stored.json"))}

def clean(s):
    s = html.unescape(s or "")
    s = re.sub(r"<[^>]+>", " ", s)
    return re.sub(r"\s+", " ", s).strip()

def norm(s):
    return re.sub(r"[^a-z0-9$.]+", " ", clean(s).lower()).strip()

def walk(o):
    if isinstance(o, dict):
        yield o
        for v in o.values():
            yield from walk(v)
    elif isinstance(o, list):
        for v in o:
            yield from walk(v)

cache = {}
def load(sid):
    if sid not in cache:
        body = open(f"{snap_dir}/{sid}.body", encoding="utf-8", errors="replace").read()
        try:
            parsed = json.loads(body)
        except ValueError:
            parsed = None
        text = body if parsed is None else " ".join(
            str(v) for o in walk(parsed) for v in o.values() if isinstance(v, str))
        cache[sid] = (parsed, norm(text))
    return cache[sid]

out = {}
for g in groups:
    if not g["route"]:
        continue
    for iid in g["ids"]:
        c = cands[iid]
        sid = str(c["snapshot_id"])
        st = stored.get(sid, {})
        rec = {"id": iid, "sha_ok": st.get("outcome") == "sha_match", "item_found": False,
               "record": "", "tally": None, "attachments": []}
        if not rec["sha_ok"]:
            out[iid] = rec
            continue
        parsed, nbody = load(sid)
        it = None
        if c["platform"] == "legistar" and isinstance(parsed, list):
            it = next((i for i in parsed if str(i.get("EventItemId")) == str(c["vi"])), None)
            if it:
                rec["record"] = " | ".join(clean(str(it.get(k) or "")) for k in
                    ("EventItemTitle", "EventItemActionName", "EventItemActionText",
                     "EventItemMatterName", "EventItemAgendaNote", "EventItemMinutesNote") if it.get(k))
                rec["tally"] = it.get("EventItemTally")
                rec["attachments"] = [a.get("MatterAttachmentName", "") for a in
                                      (it.get("EventItemMatterAttachments") or [])]
        elif c["platform"] == "civicclerk" and parsed is not None:
            it = next((i for i in walk(parsed) if str(i.get("id")) == str(c["vi"])
                       and "agendaObjectItemName" in i), None)
            if it:
                rec["record"] = " | ".join(clean(str(it.get(k) or "")) for k in
                    ("agendaObjectItemName", "agendaObjectItemDescription",
                     "agendaObjectItemHtmlContent", "fiscalImpactSummary",
                     "agendaObjItemStatusName") if it.get(k))
                rec["attachments"] = [a.get("fileName") or a.get("name") or "" for a in
                                      (it.get("attachmentsList") or it.get("attachments") or [])
                                      if isinstance(a, dict)]
        elif parsed is not None:  # eScribe: find the item by its id anywhere in the answer
            it = next((i for i in walk(parsed) if str(i.get("Id") or i.get("id")) == str(c["vi"])), None)
            if it:
                rec["record"] = " | ".join(clean(str(v)) for v in it.values() if isinstance(v, str))
        rec["item_found"] = it is not None
        t = norm(c["title"])
        rec["quote_check"] = "exact" if t and t in nbody else ("prefix" if t[:80] in nbody else "missing")
        if not rec["record"]:
            rec["record"] = clean(c["title"])
        out[iid] = rec

json.dump(out, open(out_path, "w"))
from collections import Counter
print(Counter((r["sha_ok"], r["item_found"], r.get("quote_check")) for r in out.values()))
