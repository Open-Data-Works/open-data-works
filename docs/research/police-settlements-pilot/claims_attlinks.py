"""Fresh CivicClerk attachment links for the selected items.  python3 -I attlinks.py sel.json m1 OUT_urls.txt OUT_map.json"""
import json, sys, os
sel = json.load(open(sys.argv[1])); md = sys.argv[2]
want = {}
for o in sel:
    if o["src"] == "civicclerk":
        want.setdefault(o["meeting_url"], set()).add(o["vi"])
fetched = {x["url"]: x for x in json.load(open(os.path.join(md, "fetch.json")))}
urls, amap, missing = [], {}, []
for mu, vis in want.items():
    x = fetched.get(mu)
    if not x or x["outcome"] != "fetched":
        missing.append(mu); continue
    b = json.load(open(os.path.join(md, os.path.basename(x["file"]))))
    def walk(o):
        if isinstance(o, dict):
            if o.get("id") in vis and "attachmentsList" in o:
                for a in o.get("attachmentsList") or []:
                    u = a.get("pdfVersionFullPath") or ""
                    if not u.startswith("http"): continue
                    if (a.get("fileSize") or 0) > 30_000_000: continue
                    urls.append(u)
                    amap[u] = {"meeting_url": mu, "vi": o["id"], "att_id": a["id"], "name": a.get("fileName"), "blob": u.split("?")[0]}
            for v in o.values(): walk(v)
        elif isinstance(o, list):
            for v in o: walk(v)
    walk(b)
open(sys.argv[3], "w").write("\n".join(dict.fromkeys(urls)) + "\n")
json.dump(amap, open(sys.argv[4], "w"))
print(len(set(urls)), "links;", len(missing), "meetings not re-read")
