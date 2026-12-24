# DO NOT RUN. Kept as the record of how this research was done. It asks other people's sites under an
# old name of ours, and without today's rules (robots.txt first, no site that refused us).
raise SystemExit("Do not run: kept as a record. Use projects/gap-map/scripts/check-fetch.mjs")

"""Re-fetch each reported item's official source and confirm the quoted text.
Usage: python3 verify.py cands.json out.json  (cands: [{key, cls, sel, conf?, label}])
Read-only; real UA; >= 2 s per host."""
import json, re, sys, time, urllib.request, urllib.parse

UA = "CivicLedger/1.0 opendataworks.org"
last = {}
def get(url, raw=False):
    host = urllib.parse.urlparse(url).netloc
    w = last.get(host, 0) + 2.0 - time.time()
    if w > 0: time.sleep(w)
    last[host] = time.time()
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=90) as r:
            b = r.read()
            return b if raw else b.decode("utf-8", "replace")
    except Exception as e:
        return None

hits = [json.loads(l) for l in open("hits.jsonl")]
cands = json.load(open(sys.argv[1]))
out = []
DC = r"data[\s-]?cent(?:er|re)s?|hyper-?scale|datacent"
for c in cands:
    sel = re.compile(c["sel"], re.I)
    conf = re.compile(c.get("conf", c["sel"]), re.I)
    pool = []
    for h in hits:
        if f'{h["platform"]}:{h["src"]["tenant"]}' != c["key"]:
            continue
        if h["platform"] == "legistar":
            t = h["m"]["MatterTitle"] or ""
            if sel.search(t):
                pool.append((h["m"].get("MatterAgendaDate") or h["m"]["MatterIntroDate"] or "", h))
        else:
            t = " ".join(x for m in h["matched"] for x in ([m["name"]] + m["text"]))
            if sel.search(re.sub(r"\s+", " ", t)):
                pool.append((h["event"]["date"], h))
    if not pool:
        out.append(dict(c, ok=False, why="no hit matched sel")); continue
    pool.sort(key=lambda x: x[0], reverse=c.get("earliest") is not True)
    tried = 0
    res = None
    for date, h in pool[:3]:
        tenant = h["src"]["tenant"]
        if h["platform"] == "legistar":
            mid = h["m"]["MatterId"]
            j = get(f"https://webapi.legistar.com/v1/{tenant}/matters/{mid}")
            if not j: continue
            m = json.loads(j)
            text = (m.get("MatterTitle") or "") + " " + (m.get("MatterName") or "")
            mm = conf.search(text)
            if mm:
                res = dict(c, ok=True, date=date[:10], status=m.get("MatterStatusName"), type=m.get("MatterTypeName"),
                           passed=(m.get("MatterPassedDate") or "")[:10], file=m.get("MatterFile"),
                           link=f"https://{tenant}.legistar.com/gateway.aspx?M=L&ID={mid}",
                           api=f"https://webapi.legistar.com/v1/{tenant}/matters/{mid}",
                           ctx=text[:400])
                break
        else:
            ev = h["event"]
            files = sorted(ev["files"], key=lambda f: {"Agenda": 0, "Minutes": 1}.get(f["type"], 2))
            for f in files:
                t = get(f"https://{tenant}.api.civicclerk.com/v1/Meetings/GetMeetingFileStream(fileId={f['fileId']},plainText=true)")
                if not t: continue
                t = re.sub(r"\s+", " ", t)
                mm = conf.search(t)
                if mm:
                    a = max(0, mm.start() - 250)
                    res = dict(c, ok=True, date=date[:10], meeting=ev["name"], file=f["type"],
                               link=f"https://{tenant}.portal.civicclerk.com/event/{ev['resourceId']}/files",
                               api=f"https://{tenant}.api.civicclerk.com/v1/Meetings/GetMeetingFileStream(fileId={f['fileId']},plainText=false)",
                               ctx=t[a:mm.end() + 250])
                    break
            if res: break
    out.append(res or dict(c, ok=False, why="source fetched but quote not found"))
    r = out[-1]
    print(("OK " if r["ok"] else "XX ") + c["key"], r.get("date", ""), r.get("status", r.get("file", "")), "|", (r.get("ctx") or r.get("why"))[:300].replace("\n", " "), flush=True)
json.dump(out, open(sys.argv[2], "w"), indent=1)
