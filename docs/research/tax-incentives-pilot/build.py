"""Tax-incentives pilot: verify the hand-picked candidates and write evidence.csv + verify_log.csv.

Usage: WORK=dir python3 build.py
WORK holds the inputs (not committed; see README "Reproduce"):
  cc.json, leg.json   D1 export of the keyword hits (query.sql), one row per agenda item
  detail.json         D1 export: full title, documents, snapshot sha256, votes, per candidate
  snaps/<id>.json     ODW's stored raw platform answer for each item (GET
                      /admin/agenda-items/snapshot/<id>), re-hashed against source_snapshots
  ccfetch/            CivicClerk agenda PDFs re-fetched with check-fetch.mjs (fetch.json index)
  legfetch/           Legistar matters re-fetched live with check-fetch.mjs (20-item sample)
  stored.json         source_snapshots rows already holding those agenda PDFs (R2)
candidates.csv (this folder) is the hand triage: one row per item kept, with its class.
Read-only. No D1 writes, no LLM calls.
"""

import csv, hashlib, html, json, os, re, subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
W = os.environ["WORK"]
J = lambda f: json.load(open(os.path.join(W, f)))

rows = {str(r["id"]): dict(r, platform=p) for p, f in (("civicclerk", "cc.json"), ("legistar", "leg.json")) for r in J(f)}
det = J("detail.json")
stored = {s["source_url"]: s for s in J("stored.json") if s["source"] == "agenda_pdf_civicclerk"}
# Data-center companies: the data-center pilot's name list, plus DAMAC Digital (that pilot's
# Canton OH evidence row: up to four data-center buildings).
dc_names = ["damac digital"] + [r["name"].lower() for r in csv.DictReader(open(os.path.join(HERE, "..", "datacenter-pilot", "company_names.csv")))]


def norm(s):
    s = html.unescape(re.sub(r"<[^>]+>", " ", s or ""))
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9$]+", " ", (s or "").lower())).strip()


EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.]+")
PHONE = re.compile(r"\(?\b\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b")


def scrub(s):
    return PHONE.sub("[phone]", EMAIL.sub("[email]", s))


def quote_of(title):
    t = scrub(re.sub(r"\s+", " ", title).strip())
    if len(t) <= 320:
        return t
    return t[:320].rsplit(" ", 1)[0]


def trigram_share(q, text):
    w = q.split()
    if len(w) < 3:
        return 1.0 if q in text else 0.0
    tri = [" ".join(w[i : i + 3]) for i in range(len(w) - 2)]
    return sum(1 for t in tri if t in text) / len(tri)


# --- documents -------------------------------------------------------------------------------
def sha(path):
    return hashlib.sha256(open(path, "rb").read()).hexdigest()


pdf_text, pdf_meta = {}, {}
for f in json.load(open(os.path.join(W, "ccfetch", "fetch.json"))):
    if f.get("outcome") != "fetched":
        pdf_meta[f["url"]] = {"outcome": f.get("outcome")}
        continue
    p = os.path.join(W, "ccfetch", os.path.basename(f["file"]))
    txt = subprocess.run(["pdftotext", "-q", p, "-"], capture_output=True, text=True).stdout
    pdf_text[f["url"]] = norm(txt)
    pdf_meta[f["url"]] = {"outcome": "fetched", "sha256": sha(p), "bytes": os.path.getsize(p), "fetched_at": f.get("fetchedAt")}

plain = {}  # CivicClerk's own text rendering (plainText=true) of the same agenda file: reads scans
if os.path.exists(os.path.join(W, "ccplain", "fetch.json")):
    for f in json.load(open(os.path.join(W, "ccplain", "fetch.json"))):
        if f.get("outcome") == "fetched":
            p = os.path.join(W, "ccplain", os.path.basename(f["file"]))
            plain[f["url"].replace("plainText=true", "plainText=false")] = norm(open(p, errors="replace").read())

live = {}
legsample = J("leg_sample.json")
for f in json.load(open(os.path.join(W, "legfetch", "fetch.json"))):
    if f.get("outcome") == "fetched":
        p = os.path.join(W, "legfetch", os.path.basename(f["file"]))
        m = json.load(open(p))
        live[legsample[f["url"]]] = (f["url"], norm(" ".join(str(m.get(k) or "") for k in ("MatterTitle", "MatterName"))), sha(p))


def snapshot_text(sid):
    body = json.load(open(os.path.join(W, "snaps", f"{sid}.json")))
    out = []

    def walk(x):
        if isinstance(x, dict):
            for v in x.values():
                walk(v)
        elif isinstance(x, list):
            for v in x:
                walk(v)
        elif isinstance(x, str):
            out.append(x)

    walk(body)
    return norm(" ".join(out)), body


# --- extraction ------------------------------------------------------------------------------
INSTR = [
    ("pilot", r"\bpilot\b|payment[s]? in lieu of (ad valorem )?tax|fee[- ]in[- ]lieu of (ad valorem )?tax"),
    ("ch380_381", r"chapter 38[01]|\b38[01] (economic development )?(grant |loan |performance |mural )?agreement|\b381 agreement"),
    ("abatement", r"abatement|chapter 312|chapter 353|phase-in"),
    ("tif", r"tax increment|\btif\b|\btirz\b|\btid\b|reinvestment zone|brownfield plan|tax incremental"),
    ("cra_exemption", r"community reinvestment area|tax exemption|industrial facilities exemption|neighborhood empowerment zone|tax increment exemption"),
    ("revenue_bond", r"revenue bond|industrial development plan|chapter 100"),
    ("enterprise_zone", r"enterprise zone"),
    ("nmtc", r"new markets tax credit"),
    ("grant_or_agreement", r"incentive|grant|development agreement|performance agreement|economic development agreement"),
]
WORDNUM = {w: i for i, w in enumerate("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty".split())}
WORDNUM.update({"twenty-five": 25, "thirty": 30, "forty": 40, "fifty": 50})
CO = r"(?:LLC|L\.L\.C\.|Inc\.?|Incorporated|Corporation|Corp\.?|Company|L\.?P\.?|Ltd\.?|Foundation|Partners|Development Group)"
RECIP = re.compile(r"(?:with|to|for|between [^,]{0,80}? and)\s+((?:the\s+)?[A-Z0-9][\w&.,'’\- ]{1,80}?,?\s" + CO + r")(?=[\s,;.()]|$)")
SECRECY = re.compile(r"confidential (company|corporation|client|project)|551\.087|551\.071|executive session|closed session|non-?disclosure", re.I)
# A code name: Project "X", Project X or PROJECT X, where X is a capitalised word that is not a
# common noun of agenda prose ("Project Area", "Project Plan").
CODENAME = re.compile(r"\b(?:Project|PROJECT)\s+[\"“”']?([A-Z][A-Za-z]{2,})[\"“”']?")
NOT_CODE = set("area areas plan plans update updates and tax located information site file at for in account consisting proposed cost costs budget implementation manager management agreement agreements fund funds financing improvements improvement no number list priorities under property labor village".split())
JOBS = re.compile(r"(\d[\d,]*)\s+(?:new\s+|full[- ]time\s+|primary\s+|permanent\s+)*(?:jobs|positions|employees|FTEs?)\b", re.I)
TERM = re.compile(r"\b(\d{1,2}|" + "|".join(sorted(WORDNUM, key=len, reverse=True)) + r")\s*(?:\(\d{1,2}\)\s*)?[- ]?years?\b", re.I)
MONEY = re.compile(r"\$\s?\d[\d,]*(?:\.\d+)?(?:\s?(?:million|billion))?", re.I)


def money_val(s):
    v = float(re.sub(r"[^\d.]", "", s.split()[0] if " " in s.strip("$ ") else s) or 0)
    if "million" in s.lower():
        v *= 1e6
    if "billion" in s.lower():
        v *= 1e9
    return v


def extract(title):
    t = re.sub(r"\s+", " ", title)
    lo = t.lower()
    instr = next((k for k, rx in INSTR if re.search(rx, lo)), "")
    m = RECIP.search(t)
    recip = m.group(1).strip(" ,") if m else ""
    # The pattern can start at an earlier "to"/"for" ("Resolution to Authorize a TIF Agreement with
    # X LLC"): keep only what follows the last "with"/"to"/"for" inside the match.
    recip = re.split(r"\b(?:with|to|for|and)\s+(?=[A-Z0-9])", recip)[-1]
    recip = re.sub(r"^(the|a)\s+", "", recip, flags=re.I)
    if re.search(r"agreement|authoriz|approv|resolution|ordinance", recip, re.I):
        recip = ""
    amts = MONEY.findall(t)
    amount = max(amts, key=money_val).replace(" ", "") if amts else ""
    j = JOBS.search(t)
    tm = TERM.search(t)
    term = ""
    if tm:
        n = tm.group(1).lower()
        term = f"{WORDNUM.get(n, n)} years"
    sec = SECRECY.search(t)
    code = next((m for m in CODENAME.finditer(t) if m.group(1).lower() not in NOT_CODE), None)
    dc = bool(re.search(r"data[\s-]?cent(er|re)|hyperscale", lo)) or any(n and len(n) > 4 and n in lo for n in dc_names)
    return instr, recip, amount, term, (j.group(1) if j else ""), "; ".join(x for x in ((sec.group(0) if sec else ""), (code.group(0).strip("\"“”' ") if code else "")) if x), dc


def tally(d, body, vid):
    if d["platform"] == "legistar":
        for it in body if isinstance(body, list) else []:
            if str(it.get("EventItemId")) == str(vid):
                return (it.get("EventItemTally") or "").strip()
        return ""
    v = d.get("votes") or ""
    c = {k: len(re.findall(k, v)) for k in ("yes", "no", "abstain", "absent", "recused")}
    return f"{c['yes']}-{c['no']}" + (f" ({c['abstain']} abstain)" if c["abstain"] else "") if v else ""


# --- run -------------------------------------------------------------------------------------
cands = list(csv.DictReader(open(os.path.join(HERE, "candidates.csv"))))
log, ev = [], []
for c in cands:
    i = c["agenda_item_id"]
    r, d = rows[i], det[i]
    d["platform"] = r["platform"]
    title = d["full_title"]
    q = quote_of(title)
    nq = norm(q)
    stext, body = snapshot_text(r["snap"])
    snap_ok = nq in stext
    checks, doc_url, doc_sha, doc_snap = [], "", "", ""
    if snap_ok:
        checks.append("snapshot_exact")
    if r["platform"] == "civicclerk" and d["ag"]:
        doc_url = d["ag"]
        meta = pdf_meta.get(doc_url, {})
        if meta.get("outcome") == "fetched":
            doc_sha = meta["sha256"]
            text = pdf_text[doc_url]
            if nq[:200] in text:
                checks.append("agenda_pdf_exact")
            elif trigram_share(nq[:400], text) >= 0.85:
                checks.append("agenda_pdf_fuzzy")
            elif doc_url in plain and nq[:200] in plain[doc_url]:
                checks.append("civicclerk_text")
            s = stored.get(doc_url)
            if s:
                doc_snap = f"{s['id']}" + ("" if s["sha256"] == doc_sha else " (changed upstream since stored)")
        else:
            checks.append("agenda_" + str(meta.get("outcome", "not_fetched")))
    if i in live:
        url, ltext, lsha = live[i]
        checks.append("legistar_live_exact" if nq[:200] in ltext or ltext[:150] in nq else "legistar_live_miss")
        doc_url, doc_sha = url, lsha
    if r["platform"] == "civicclerk":
        ok = snap_ok and any(x.startswith("agenda_pdf") or x == "civicclerk_text" for x in checks)
    else:
        ok = snap_ok and "legistar_live_miss" not in checks
    log.append({"agenda_item_id": i, "cls": c["cls"], "platform": r["platform"], "government": r["gov"], "date": r["d"], "verified": "yes" if ok else "no", "checks": " ".join(checks), "quote": q[:160]})
    if not ok:
        continue
    instr, recip, amount, term, jobs, sec, dc = extract(title)
    official = d["det"] or ""
    if r["platform"] == "legistar" and r.get("mid"):
        official = f"https://{d['tenant']}.legistar.com/gateway.aspx?M=L&ID={r['mid']}"
    ev.append(
        {
            "state": r["st"],
            "government": r["gov"],
            "population": d["pop"],
            "gov_id": r["gid"],
            "platform": r["platform"],
            "cls": c["cls"],
            "instrument": instr,
            "recipient": recip,
            "amount_stated": amount,
            "term_stated": term,
            "jobs_stated": jobs,
            "secrecy_signal": sec,
            "datacenter_link": "yes" if dc else "",
            "date": r["d"],
            "body": r["body"] or "",
            "outcome": r["outcome"] or "",
            "vote_tally": tally(d, body, d["vid"]),
            "evidence": official,
            "source_document": doc_url,
            "source_document_sha256": doc_sha,
            "source_document_snapshot_row": doc_snap,
            "quote": q,
            "agenda_item_id": i,
            "item_snapshot_row": r["snap"],
            "item_snapshot_sha256": d["sha256"],
            "item_snapshot_r2_key": d["r2_key"],
            "quote_check": " ".join(checks),
        }
    )

ev.sort(key=lambda e: (e["state"], e["government"], e["date"], e["agenda_item_id"]))
for n, e in enumerate(ev, 1):
    e["row_id"] = f"ti-{n:04d}"
cols = ["row_id"] + [k for k in ev[0] if k != "row_id"]
with open(os.path.join(HERE, "evidence.csv"), "w", newline="") as f:
    w = csv.DictWriter(f, cols)
    w.writeheader()
    w.writerows(ev)
with open(os.path.join(HERE, "verify_log.csv"), "w", newline="") as f:
    w = csv.DictWriter(f, list(log[0]))
    w.writeheader()
    w.writerows(log)
print(f"candidates={len(cands)} verified={len(ev)} failed={len(cands) - len(ev)}")
