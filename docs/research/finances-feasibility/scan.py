# DO NOT RUN. Kept as the record of how this research was done. It asks other people's sites under an
# old name of ours, and without today's rules (robots.txt first, no site that refused us).
raise SystemExit("Do not run: kept as a record. Use projects/gap-map/scripts/check-fetch.mjs")

"""Find where each sampled government publishes its annual financial report and adopted budget.

Read-only, robots.txt honoured, one request per host every 1.5 s, our real User-Agent.
Reads the homepage, the known budget page, then up to 8 same-site pages whose link text or
address mentions finance/budget/audit/financial report/transparency. Records every link whose
text or address looks like an ACFR/audit/financial statement or a budget document, plus links
to state finance portals and MSRB EMMA. Nothing is downloaded beyond HTML pages.
Usage: python3 -I scan.py sample.csv out.json
"""
import concurrent.futures, csv, json, re, sys, threading, time, ssl
import urllib.parse, urllib.request, urllib.robotparser, urllib.error

UA = "OpenDataWorks/1.0 (+https://opendataworks.org)"
CTX = ssl.create_default_context(cafile="/root/.ccr/ca-bundle.crt")
FOLLOW = re.compile(r"financ|budget|audit|acfr|cafr|annual report|transparen|treasurer|clerk|auditor|fiscal|document", re.I)
ACFR = re.compile(r"\bacfr\b|\bcafr\b|comprehensive annual financial|annual comprehensive financial|"
                  r"annual financial (?:report|statement)|audit(?:ed)? (?:report|financial)|financial statements?|"
                  r"\baudits?\b|single audit|financial report", re.I)
BUDGET = re.compile(r"budget", re.I)
ADOPTED = re.compile(r"adopted|approved|final|enacted|appropriation", re.I)
NOT_ADOPTED = re.compile(r"proposed|recommended|draft|tentative|preliminary|requested|hearing|presentation|workshop", re.I)
YEAR = re.compile(r"(?<!\d)(20[0-3]\d)(?:\s*[-/–]\s*(20[0-3]\d|[0-3]\d))?(?!\d)|\bFY\s?'?([0-3]\d)(?:\s*[-/–]\s*([0-3]\d))?\b", re.I)
PORTALS = {
    "emma": r"emma\.msrb\.org",
    "fac": r"fac\.gov",
    "in_gateway": r"gateway\.ifionline\.org",
    "il_comptroller": r"illinoiscomptroller\.gov|ilcomptroller",
    "ny_osc": r"osc\.(?:state\.)?ny\.(?:gov|us)",
    "ca_sco": r"bythenumbers\.sco\.ca\.gov|sco\.ca\.gov",
    "oh_auditor": r"ohioauditor\.gov|ohiocheckbook",
    "tx_comptroller": r"comptroller\.texas\.gov",
    "pa_dced": r"dced\.pa\.gov|munstats",
    "nj_dlgs": r"nj\.gov/dca/(?:divisions/)?dlgs",
    "va_apa": r"apa\.virginia\.gov",
    "nc_lgc": r"nctreasurer\.com|lgc",
    "mn_osa": r"osa\.state\.mn\.us|auditor\.state\.mn\.us",
    "mi_treasury": r"michigan\.gov/treasury|munifacts",
    "wi_dor": r"revenue\.wi\.gov",
    "ia_auditor": r"auditor\.iowa\.gov",
    "ks_mbs": r"admin\.ks\.gov",
    "opengov": r"opengov\.com",
    "cleargov": r"cleargov\.com",
    "socrata_finance": r"(?:checkbook|transparency|budget)[a-z]*\.[a-z.]+(?:gov|org)",
}
PORTAL_RES = {k: re.compile(v, re.I) for k, v in PORTALS.items()}
LINK = re.compile(r"<a\b[^>]*href=[\"']([^\"'#]+)[\"'][^>]*>(.*?)</a>", re.I | re.S)
robots, last, LOCK = {}, {}, threading.Lock()

def allowed(url):
    p = urllib.parse.urlsplit(url); base = f"{p.scheme}://{p.netloc}"
    with LOCK:
        rp = robots.get(base)
    if rp is None:
        rp = urllib.robotparser.RobotFileParser()
        try:
            with urllib.request.urlopen(urllib.request.Request(base + "/robots.txt", headers={"User-Agent": UA}), timeout=15, context=CTX) as r:
                rp.parse(r.read().decode("utf-8", "replace").splitlines())
        except urllib.error.HTTPError as e:
            rp.allow_all = e.code in (404, 410); rp.disallow_all = e.code in (401, 403)
        except Exception:
            rp.allow_all = True
        with LOCK:
            robots[base] = rp
    return rp.can_fetch(UA, url)

def get(url):
    if not allowed(url):
        return None, "robots"
    host = urllib.parse.urlsplit(url).netloc
    with LOCK:
        slot = max(time.time(), last.get(host, 0) + 1.5); last[host] = slot
    if slot > time.time():
        time.sleep(slot - time.time())
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/html"}), timeout=20, context=CTX) as r:
            if "html" not in (r.headers.get("Content-Type") or "html"):
                return None, "not_html"
            return r.read(3_000_000).decode("utf-8", "replace"), "ok"
    except urllib.error.HTTPError as e:
        return None, f"http_{e.code}"
    except Exception as e:
        return None, type(e).__name__

def years(s):
    out = []
    for a, b, c, d in YEAR.findall(s):
        if a:
            y = int(a)
            if b:
                y = int(b) if len(b) == 4 else 2000 + int(b)  # FY range ends in the later year
            out.append(y)
        elif c:
            out.append(2000 + int(d or c))
    return [y for y in out if 2005 <= y <= 2028]

def scan_one(row):
    site = row["website_url"]
    res = {"government_id": row["government_id"], "name": row["name"], "band": row["band"], "state": row["state"],
           "pages": {}, "acfr_links": [], "budget_links": [], "portals": {}}
    if not site:
        return res
    host = urllib.parse.urlsplit(site).netloc.replace("www.", "")
    queue = [site] + ([row["budget_page"]] if row["budget_page"] else [])
    seen, followed = set(), 0
    while queue:
        url = queue.pop(0)
        if url in seen:
            continue
        seen.add(url)
        body, st = get(url)
        res["pages"][url] = st
        if not body:
            continue
        for href, text in LINK.findall(body):
            u = urllib.parse.urljoin(url, href.strip())
            if not u.startswith("http"):
                continue
            label = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", text)).strip()[:160]
            hay = label + " " + urllib.parse.unquote(u)
            for k, rx in PORTAL_RES.items():
                if rx.search(u):
                    res["portals"].setdefault(k, u[:200])
            doc = re.search(r"\.pdf($|\?)|documentcenter|/archive|/docs?/|filestorage|uploads|showdocument|/files?/", u, re.I)
            ys = years(hay)
            if ACFR.search(hay) and not BUDGET.search(label):
                res["acfr_links"].append({"url": u[:300], "text": label, "years": ys, "doc": bool(doc), "on": url})
            elif BUDGET.search(hay):
                res["budget_links"].append({"url": u[:300], "text": label, "years": ys, "doc": bool(doc), "on": url,
                                            "adopted": bool(ADOPTED.search(hay)), "not_adopted": bool(NOT_ADOPTED.search(hay))})
            same = host in urllib.parse.urlsplit(u).netloc
            if same and followed < 8 and u not in seen and FOLLOW.search(hay) and not doc and not re.search(r"\.(docx?|xlsx?|jpg|png)$", u, re.I):
                queue.append(u); followed += 1
    print(row["band"], row["name"], len(res["acfr_links"]), len(res["budget_links"]), sorted(res["portals"]), file=sys.stderr, flush=True)
    return res

if __name__ == "__main__":
    rows = list(csv.DictReader(open(sys.argv[1])))
    with concurrent.futures.ThreadPoolExecutor(10) as ex:
        out = list(ex.map(scan_one, rows))
    json.dump(out, open(sys.argv[2], "w"), indent=1)
