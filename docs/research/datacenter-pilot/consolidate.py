"""Merge the pilot and company-name evidence into one file, snapshot every source, re-check every quote.

usage: python3 consolidate.py FETCH_DIR [FETCH_DIR ...]
  Each FETCH_DIR is the output of projects/gap-map/scripts/check-fetch.mjs (robots obeyed,
  >= 2 s per host, walls recorded, never worked around) run over the rows' source_file URLs.

Writes (next to this script):
  datacenter_evidence.csv  one row per verified item (schema in README.md, "Combined dataset")
  snapshots.csv            one row per fetched source document: sha256 and size of the raw bytes
  snapshots/<id>.txt       the passage around each quote, emails and phone numbers removed
"""
import csv, gzip, hashlib, json, os, re, subprocess, sys, tempfile, datetime as dt

HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.environ.get("TEXT_CACHE", os.path.join(tempfile.gettempdir(), "dc-text-cache"))
os.makedirs(CACHE, exist_ok=True)

# Decisions taken while consolidating (2026-12-02). Keyed by (evidence link, item prefix).
EXCLUDE = {
    # Title names an incentive agreement with Riot Platforms but never a data center; Riot's
    # headquarters is in the county, and the staff report sits on legistar1.com, whose robots.txt
    # disallows crawlers. Not a data-center item on the record we may read.
    "https://douglascounty.legistar.com/gateway.aspx?M=L&ID=4701",
}
CC = "https://{}.api.civicclerk.com/v1/Meetings/GetMeetingFileStream(fileId={},plainText=false)"
OVERRIDE = {
    # Pilot rows whose quote came from search-result text and carried no file link: point them at
    # the document that holds the quote (found with the CivicClerk search API, then re-fetched).
    "https://amarillotx.portal.civicclerk.com/event/2440/files": dict(source_file=CC.format("amarillotx", 5583)),  # 2025-09-23 agenda
    "https://amarillotx.portal.civicclerk.com/event/2465/files": dict(source_file=CC.format("amarillotx", 5884), record_status="minutes"),  # 2025-10-28 minutes
    # The pilot's quote was a paraphrase; quote the agenda caption and the plat's owner block.
    "https://redoaktx.portal.civicclerk.com/event/605/files": dict(
        quote="Consider approving a Replat for Lot(s) ... of the Project Cardinal addition, a commercial development on "
              "approximately 82.482 acres ... COMPASS DATA CENTERS DFW IIIE, LLC"),
    # Not a resident's request: staff and the planning commission discussed a training article.
    "https://marquettemi.portal.civicclerk.com/event/2249/files": dict(
        item="Mention only: planning commission discussed a training article on data-center moratoriums and master plans",
        quote="Training: article from Moratoriums to Master Plans: Local Strategies for Data Center Development"),
    # The pilot classed this 'approved' although the item records the motion was defeated.
    "https://brazoriacountytx.legistar.com/gateway.aspx?M=L&ID=4445": dict(cls="rejected"),
    "https://cowetacoga.portal.civicclerk.com/event/1069/files": dict(source_file=CC.format("cowetacoga", 3332)),  # 2026-04-07 minutes

    # The withdrawal is in the June 11 minutes; the data-center use is in the Dec 11 2025 minutes
    # (added in additions.csv). Cite the minutes, not the packet.
    "https://washingtonmi.portal.civicclerk.com/event/580/files": dict(
        cls="withdrawn",
        item="Prologis withdraws 32 Mile Technical Campus rezoning (data-center use: see the 2025-12-11 row)",
        record_status="minutes",
        source_file="https://washingtonmi.api.civicclerk.com/v1/Meetings/GetMeetingFileStream(fileId=4880,plainText=false)",
        quote="ACCEPT the REZONING WITHDRAW REQUEST from the applicant for the 32 Mile Road Technical Campus Rezoning",
    ),
}

EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
PHONE = re.compile(r"\(?\b\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b")


def redact(s):
    return PHONE.sub("[phone]", EMAIL.sub("[email]", s))


def norm(s):
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9]+", " ", s.lower())).strip()


def load_fetches(dirs):
    out = {}
    for d in dirs:
        for r in json.load(open(os.path.join(d, "fetch.json"))):
            if r.get("outcome") == "fetched" and out.get(r["url"], {}).get("outcome") != "fetched":
                out[r["url"]] = dict(r, path=os.path.join(d, r["file"]))
            elif r["url"] not in out:
                out.setdefault(r["url"], r)
    return out


def text_of(path, sha, ocr=False):
    key = os.path.join(CACHE, sha + (".ocr" if ocr else ".txt"))
    if os.path.exists(key):
        return open(key, encoding="utf-8").read()
    raw = open(path, "rb").read()
    if raw[:1] in (b"{", b"["):
        m = json.loads(raw)
        t = " ".join(str(v) for v in m.values() if isinstance(v, str)) if isinstance(m, dict) else ""
    elif raw[:4] != b"%PDF":
        t = re.sub(r"<[^>]+>", " ", raw.decode("utf-8", "replace"))
    elif not ocr:
        t = subprocess.run(["pdftotext", "-layout", path, "-"], capture_output=True).stdout.decode("utf-8", "replace")
    else:
        # OCR only the pages pdftotext found (nearly) empty: scanned pages inside a text packet.
        pages = text_of(path, sha).rstrip("\f").split("\f")
        todo = [i + 1 for i, pg in enumerate(pages) if len(pg.strip()) < 100]

        def ocr_page(n):
            with tempfile.TemporaryDirectory() as td:
                subprocess.run(["pdftoppm", "-r", "200", "-scale-to", "2400", "-gray", "-png", "-f", str(n), "-l", str(n), path, os.path.join(td, "p")], check=False)
                out = ""
                for f in sorted(os.listdir(td)):
                    try:
                        out += subprocess.run(["tesseract", os.path.join(td, f), "-"], capture_output=True, timeout=180,
                                              env=dict(os.environ, OMP_THREAD_LIMIT="1")).stdout.decode("utf-8", "replace")
                    except subprocess.TimeoutExpired:
                        pass  # a page OCR cannot read in 3 minutes stays unread
                return out

        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(os.cpu_count() or 2) as ex:
            got = dict(zip(todo, ex.map(ocr_page, todo)))
        t = "\f".join(got.get(i + 1, pg) for i, pg in enumerate(pages))
    open(key, "w", encoding="utf-8").write(t)
    return t


def find(quote, text):
    """Return (start, end) in norm(text) of the quote, or None. Pilot quotes may start and end
    mid-word and join passages with '...': each fragment must be present, edge words dropped."""
    nt = norm(text)
    spans = []
    for frag in re.split(r"\.\.\.|…", quote):
        toks = norm(frag).split()
        if len(toks) > 6:
            toks = toks[1:-1]
        if not toks:
            continue
        i = nt.find(" ".join(toks))
        if i < 0:
            return None
        spans.append((i, i + len(" ".join(toks))))
    return (spans[0][0], spans[-1][1]) if spans else None


def fields(quote, text):
    """Legistar records: the pilot joined a matter's title and its other fields into one quote.
    Accept when the quote splits into at most 3 runs of 3+ words, each present in the record."""
    q, t = norm(quote).split(), norm(text)
    i, runs, first = 0, 0, None
    while i < len(q):
        j = len(q)
        while j > i and " ".join(q[i:j]) not in t:
            j -= 1
        if j - i < 3 and not (j == len(q) and j - i >= 1 and runs):
            return None
        if first is None:
            first = t.find(" ".join(q[i:j]))
        runs, i = runs + 1, j
    return (first, first + len(" ".join(q))) if runs <= 3 else None


PLACEHOLDER = "[public comment; see source]"
NEAR = re.compile(r"moratori\w*(?:\W+\w+){0,12}?\W+data cent\w*|data cent\w*(?:\W+\w+){0,12}?\W+moratori\w*")


def keyword(text):
    """Rows whose quote the pilot withheld (a resident's public comment): confirm the record has
    'moratorium' within 12 words of 'data center'. Only that phrase goes into the snapshot excerpt."""
    m = NEAR.search(norm(text))
    return (m.start(), m.end()) if m else None


def fuzzy(quote, text):
    """OCR fallback: 85% of the quote's word 3-grams appear in the text."""
    q, t = norm(quote).split(), norm(text)
    grams = [" ".join(q[i:i + 3]) for i in range(max(1, len(q) - 2))]
    hit = [g for g in grams if g in t]
    if grams and len(hit) / len(grams) >= 0.85:
        i = t.find(hit[0])
        return (i, i + len(norm(quote)))
    return None


def main(dirs):
    rows = []
    for f, origin in [("evidence.csv", "pilot"), ("evidence_company_names.csv", "company_names"), ("additions.csv", "consolidate")]:
        for r in csv.DictReader(open(os.path.join(HERE, f), encoding="utf-8")):
            if r["evidence"] in EXCLUDE:
                continue
            r.update(OVERRIDE.get(r["evidence"], {}))
            r["origin"] = origin
            rows.append(r)
    fetches = load_fetches(dirs)
    os.makedirs(os.path.join(HERE, "snapshots"), exist_ok=True)
    snaps, out, misses = {}, [], []
    for r in rows:
        fr = fetches.get(r["source_file"])
        if (not fr or fr.get("outcome") != "fetched") and "plainText=false" in r["source_file"]:
            # Packets over 200 MB: take CivicClerk's own text rendering of the same file instead.
            fr = fetches.get(r["source_file"].replace("plainText=false", "plainText=true"), fr)
        if not fr or fr.get("outcome") != "fetched":
            misses.append((r["government"], r["item"], fr.get("outcome") if fr else "not_fetched"))
            continue
        raw = open(fr["path"], "rb").read()
        sha = hashlib.sha256(raw).hexdigest()
        sid = sha[:16]
        method = "json" if raw[:1] in (b"{", b"[") else ("pdftotext" if raw[:4] == b"%PDF" else "civicclerk_text")
        text = text_of(fr["path"], sha)
        span = find(r["quote"], text)
        check = "exact"
        if not span and r["quote"] == PLACEHOLDER:
            span, check = keyword(text), "keyword"
        if not span and method == "json":
            span, check = fields(r["quote"], text), "exact_fields"
        alt = fetches.get(r["source_file"].replace("plainText=false", "plainText=true"))
        if not span and method == "pdftotext" and alt and alt.get("outcome") == "fetched":
            # CivicClerk's own text rendering of the same file (it OCRs scans); the pilot quoted from it.
            araw = open(alt["path"], "rb").read()
            atext = text_of(alt["path"], hashlib.sha256(araw).hexdigest())
            if find(r["quote"], atext):
                text, span, check = atext, find(r["quote"], atext), "civicclerk_text"
        if not span and method == "pdftotext" and sum(len(p.strip()) < 100 for p in text.split("\f")) <= 40:
            text = text_of(fr["path"], sha, ocr=True)
            check = "ocr"
            span = find(r["quote"], text) or fuzzy(r["quote"], text)
        if not span:
            misses.append((r["government"], r["item"], "quote_not_found"))
            continue
        nt = norm(redact(text))
        if check == "keyword":
            span = keyword(redact(text)) or span
            excerpt = norm(r["quote"])
        else:
            span = find(r["quote"], redact(text)) or fields(r["quote"], redact(text)) or fuzzy(r["quote"], redact(text)) or span
            excerpt = nt[span[0]: span[1]]  # never the text around it: it can name speakers
        if sid not in snaps:
            snaps[sid] = dict(
                snapshot_id=sid, source_file=fr["url"], sha256=sha, bytes=len(raw),
                fetched_at=dt.datetime.fromtimestamp(os.path.getmtime(fr["path"]), dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                text_method=method if check == "exact" else check, excerpts=[],
            )
        snaps[sid]["excerpts"].append(excerpt)
        r.update(
            snapshot_url=fr["url"], quote=redact(r["quote"]), snapshot_id=sid, snapshot_sha256=sha,
            snapshot_excerpt=f"snapshots/{sid}.txt", quote_check=check,
        )
        out.append(r)
    out.sort(key=lambda r: (r["state"], r["government"], r["date"], r["item"]))
    for i, r in enumerate(out, 1):
        r["row_id"] = f"dc-{i:04d}"
    cols = ["row_id", "state", "government", "population", "gov_id", "platform", "cls", "item", "date",
            "record_status", "evidence", "source_file", "quote", "origin", "snapshot_url", "snapshot_id", "snapshot_sha256",
            "snapshot_excerpt", "quote_check"]
    with open(os.path.join(HERE, "datacenter_evidence.csv"), "w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=cols, extrasaction="ignore")
        w.writeheader()
        w.writerows(out)
    with open(os.path.join(HERE, "snapshots.csv"), "w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=["snapshot_id", "source_file", "sha256", "bytes", "fetched_at", "text_method"], extrasaction="ignore")
        w.writeheader()
        for s in sorted(snaps.values(), key=lambda s: s["snapshot_id"]):
            w.writerow(s)
            with open(os.path.join(HERE, "snapshots", s["snapshot_id"] + ".txt"), "w", encoding="utf-8") as tf:
                tf.write(f"source_file: {s['source_file']}\nsha256: {s['sha256']}\nbytes: {s['bytes']}\nfetched_at: {s['fetched_at']}\n"
                         f"text_method: {s['text_method']}\n(normalized text: lower case, punctuation removed; the quoted passage only)\n")
                for e in dict.fromkeys(s["excerpts"]):
                    tf.write("\n---\n" + e + "\n")
    print(f"rows in: {len(rows)}  verified: {len(out)}  snapshots: {len(snaps)}  misses: {len(misses)}")
    for m in misses:
        print("MISS", *m)


if __name__ == "__main__":
    main(sys.argv[1:])
