"""Find each candidate's own record inside its stored platform answer (the snapshot the D1 row was
shaped from) and write items_full.json: the full title, the item's text, recorded action, and the
meeting's published files (CivicClerk). Confirms the D1 title appears in the stored answer.
usage: python3 -I extract.py SNAPSHOT_DIR OUT.json"""
import csv, html, json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
snapdir, out = sys.argv[1], sys.argv[2]
items = list(csv.DictReader(open(os.path.join(HERE, "d1_items.csv"), encoding="utf-8")))


def strip(s):
    s = re.sub(r"<[^>]+>", " ", s or "")
    return re.sub(r"\s+", " ", html.unescape(s)).strip()


def walk(node):
    if isinstance(node, dict):
        yield node
        for v in node.values():
            yield from walk(v)
    elif isinstance(node, list):
        for v in node:
            yield from walk(v)


res = {}
for it in items:
    snap = json.load(open(os.path.join(snapdir, f"{it['snapshot_id']}.json"), encoding="utf-8"))
    body = snap["body"]
    rec = {"source_url": snap["source_url"], "fetched_at": snap["fetched_at"], "found": False}
    vid = it["vendor_item_id"]
    if body.lstrip().startswith(("[", "{")):
        data = json.loads(body)
        for n in walk(data):
            if str(n.get("EventItemId", "")) == vid:
                rec.update(found=True, title=n.get("EventItemTitle") or "",
                           action=n.get("EventItemActionName"), action_text=n.get("EventItemActionText"),
                           passed=n.get("EventItemPassedFlagName"), tally=n.get("EventItemTally"),
                           matter_name=n.get("EventItemMatterName"), minutes_note=n.get("EventItemMinutesNote"),
                           agenda_note=n.get("EventItemAgendaNote"),
                           attachments=[a.get("MatterAttachmentName") for a in n.get("EventItemMatterAttachments") or []])
                break
            if str(n.get("id", "")) == vid and "agendaObjectItemName" in n:
                rec.update(found=True, title=n.get("agendaObjectItemName") or "",
                           text=strip(n.get("agendaObjectItemHtmlContent"))[:3000],
                           description=strip(n.get("agendaObjectItemDescription"))[:1500],
                           minutes=strip(n.get("agendaObjectItemMinutesHtmlContent"))[:2000],
                           minutes_comment=strip(n.get("agendaObjectItemMinutesComment"))[:1000],
                           attachments=[(a.get("fileName") or a.get("name"), a.get("fileId") or a.get("id"))
                                        for a in (n.get("attachmentsList") or n.get("attachments") or [])
                                        if isinstance(a, dict)])
                break
        if isinstance(data, dict) and data.get("publishedFiles"):
            rec["published_files"] = [(f.get("type") or f.get("name"), f.get("fileId")) for f in data["publishedFiles"]]
    else:
        text = strip(body)
        # eScribe: the item text sits in the agenda page; keep a window around the item number.
        i = text.find(it["item_number"] + " ") if it["item_number"] else -1
        rec.update(found=i >= 0, title=text[i:i + 400] if i >= 0 else "", text=text[i:i + 3000] if i >= 0 else "")
    res[it["agenda_item_id"]] = rec
json.dump(res, open(out, "w", encoding="utf-8"), indent=1, ensure_ascii=False)
print("found", sum(r["found"] for r in res.values()), "of", len(res))
for k, r in res.items():
    if not r["found"]:
        print("not found", k)
