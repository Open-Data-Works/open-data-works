"""Candidate items from stored CivicClerk / eScribe answers (claims pass).  python3 -I claims_extract.py SNAPDIR OUT.json"""
import json, re, sys, glob, html, os
KW = re.compile(r"claim|settle|judgment|judgement|litigation|lawsuit", re.I)
AP = re.compile(r"(approv\w*|pay\w*|list|docket|bills?|vouchers?|accounts|warrants?|disbursements?|payroll|register|audit\w*|review)\W+(?:\w+\W+){0,4}claims\b|claims\W+(list|docket|register|vouchers?|and accounts|& accounts|payable)|^\W*claims\W*$|bills\s*(&|and)\s*claims|construction claims|wildlife|unclaimed|claims? submitted by|claim with state comptroller|insurance claims? (for|on) (city|county) property", re.I)
POLICE = re.compile(r"police|sheriff|deputy|deputies|jail|detention|inmate|correction(al|s) officer|officer[- ]involved|excessive force|civil rights|1983|false arrest|wrongful arrest|wrongful death|malicious prosecution|law enforcement|\bPD\b|\bSO\b|taser|use of force|K-?9|patrol", re.I)
def strip(s): return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", s or ""))).strip()
out = []
for f in sorted(glob.glob(os.path.join(sys.argv[1], "*.json"))):
    d = json.load(open(f)); src = d["source"]
    if src == "agenda_items_civicclerk":
        b = json.loads(d["body"])
        def walk(o):
            if isinstance(o, dict):
                if "agendaObjectItemName" in o and not o.get("isSection"):
                    yield o
                for v in o.values(): yield from walk(v)
            elif isinstance(o, list):
                for x in o: yield from walk(x)
        for it in walk(b.get("items", [])):
            title = strip(it.get("agendaObjectItemName"))
            if not KW.search(title): continue
            text = strip(it.get("agendaObjectItemDescription")) + " " + strip(it.get("agendaObjectItemHtmlContent"))
            atts = [{"id": a["id"], "name": a.get("fileName"), "size": a.get("fileSize"),
                     "path": (a.get("pdfVersionFullPath") or a.get("mediaFullPath") or "").split("?")[0]}
                    for a in it.get("attachmentsList") or []]
            out.append({"snap": d["snapshot_id"], "src": "civicclerk", "meeting_url": d["source_url"], "vi": it["id"],
                        "title": title, "text": text[:4000], "atts": atts,
                        "ap": bool(AP.search(title)) and not re.search(r"settle|lawsuit|litigation|damage|injur", title, re.I),
                        "police": bool(POLICE.search(title + " " + text + " " + " ".join(a["name"] or "" for a in atts)))})
    elif src == "agenda_items_escribe":
        body = d["body"]
        # eScribe agenda items: blocks with class AgendaItem...; split on item containers
        parts = re.split(r"<DIV class='AgendaItemTitle'[^>]*>", body, flags=re.I)
        for chunk in parts[1:]:
            mt = re.match(r"\s*(.*?)</DIV>", chunk, re.S | re.I)
            title = strip(mt.group(1)) if mt else ""
            if not KW.search(title): continue
            rest = chunk[mt.end():] if mt else chunk
            atts = [{"id": x, "name": strip(n), "path": "FileStream.ashx?DocumentId=" + x}
                    for x, n in re.findall(r'FileStream\.ashx\?DocumentId=(\d+)[^>]*>(.*?)</a>', rest[:30000], re.S | re.I)]
            text = strip(rest[:30000])[:4000]
            out.append({"snap": d["snapshot_id"], "src": "escribe", "meeting_url": d["source_url"], "vi": None,
                        "title": title, "text": text, "atts": atts, "ap": bool(AP.search(title)),
                        "police": bool(POLICE.search(title + " " + text))})
json.dump(out, open(sys.argv[2], "w"), indent=0)
import collections
print(len(out), collections.Counter((o["src"], o["ap"], o["police"], bool(o["atts"])) for o in out))
