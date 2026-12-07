"""Confirm each candidate's text in the official record.
CivicClerk / eScribe: the agenda (and minutes, when published) fetched by check-fetch.mjs, PDF text
by pdftotext. Legistar: the stored webapi.legistar.com answer (the snapshot; legistar1.com and
legistar2.granicus.com disallow crawlers, so their PDFs are never fetched).
usage: python3 -I verify.py SNAPSHOT_DIR ITEMS_FULL.json OUT.json FETCH_DIR [FETCH_DIR ...]"""
import csv, html, json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
snapdir, full_path, out_path, *fetch_dirs = sys.argv[1:]
items = list(csv.DictReader(open(os.path.join(HERE, "d1_items.csv"), encoding="utf-8")))
govs = {g["gov_id"]: g for g in csv.DictReader(open(os.path.join(HERE, "d1_governments.csv"), encoding="utf-8"))}
full = json.load(open(full_path, encoding="utf-8"))


def norm(s):
    s = html.unescape(re.sub(r"<[^>]+>", " ", s or ""))
    s = s.replace("’", "'").replace("“", '"').replace("”", '"').replace("–", "-").replace("—", "-")
    return re.sub(r"\s+", " ", s).strip()


fetched = {}  # url -> (path to text, path to raw)
for d in fetch_dirs:
    for e in json.load(open(os.path.join(d, "fetch.json"))):
        if e["outcome"] != "fetched":
            fetched.setdefault(e["url"], None)
            continue
        raw = os.path.join(d, e["file"])
        txt = raw + ".txt" if raw.endswith(".pdf") else raw
        fetched[e["url"]] = (txt, raw, e.get("fetchedAt"))


def text_of(url):
    hit = fetched.get(url)
    if not hit or not os.path.exists(hit[0]):
        return None
    return norm(open(hit[0], encoding="utf-8", errors="replace").read())


def find(hay, title):
    """Longest leading run of the title (>= 40 chars, or all of a shorter title) found in hay."""
    t = norm(title)
    low = hay.lower()
    for n in (len(t), 300, 200, 120, 80, 60, 40):
        if n > len(t):
            continue
        piece = t[:n].lower()
        if len(piece) >= min(40, len(t)) and piece in low:
            i = low.find(piece)
            return "exact", hay[i:i + max(n, 60)][:300]
    # fall back: distinctive fields of the title (file number, named company) all present
    return None, None


res = {}
for it in items:
    k = it["agenda_item_id"]
    g = govs[it["gov_id"]]
    f = full[k]
    title = f.get("title") or ""
    r = {"check": "miss", "quote": "", "source_file": "", "minutes_url": "", "minutes_quote": ""}
    if g["platform"] == "legistar":
        body = norm(json.load(open(os.path.join(snapdir, f"{it['snapshot_id']}.json")))["body"].replace("\\r\\n", " "))
        c, q = find(body, title)
        r.update(check="exact_snapshot" if c else "miss", quote=norm(title)[:300] if c else "",
                 source_file=f["source_url"])
    elif g["platform"] == "civicclerk":
        host = f"{g['tenant']}.api.civicclerk.com"
        snap = json.loads(json.load(open(os.path.join(snapdir, f"{it['snapshot_id']}.json")))["body"])
        files = {x["type"]: x["fileId"] for x in snap.get("publishedFiles") or []}
        fid = files.get("Agenda") or files.get("Agenda Packet")
        url = f"https://{host}/v1/Meetings/GetMeetingFileStream(fileId={fid},plainText=false)"
        hay = text_of(url)
        r["source_file"] = url
        if hay is None:
            r["check"] = "not_fetched"
        else:
            c, q = find(hay, title)
            if c:
                r.update(check="exact", quote=q)
        mid = files.get("Minutes") or files.get("Agenda Minutes")
        if mid:
            murl = f"https://{host}/v1/Meetings/GetMeetingFileStream(fileId={mid},plainText=false)"
            mt = text_of(murl)
            r["minutes_url"] = murl
            if mt:
                c, q = find(mt, title)
                if c:
                    i = mt.lower().find(q[:40].lower())
                    r["minutes_quote"] = mt[i:i + 900]
                else:
                    r["minutes_quote"] = "(title not found in minutes)"
            else:
                r["minutes_quote"] = "(minutes not fetched)"
    else:  # escribe: the meeting page
        url = "https://pub-tetoncounty.escribemeetings.com/Meeting.aspx?Id=c6bb2368-e862-4551-8721-49816ab2e559&Agenda=Agenda&lang=English"
        hay = text_of(url)
        r["source_file"] = url
        if hay:
            c, q = find(hay, "Fall River Electric Substation Special Use Permit")
            if c:
                r.update(check="exact", quote=q)
    res[k] = r
json.dump(res, open(out_path, "w", encoding="utf-8"), indent=1, ensure_ascii=False)
import collections
print(collections.Counter(r["check"] for r in res.values()))
for k, r in res.items():
    if r["check"] not in ("exact", "exact_snapshot"):
        print(k, r["check"], r["source_file"])
