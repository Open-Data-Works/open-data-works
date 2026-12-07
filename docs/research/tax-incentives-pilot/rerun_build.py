"""Re-run after the 2026 backfill (2026-12-03): append the re-run's verified rows to evidence.csv
and verify_log.csv. The 289 first-pass rows pass through byte for byte (two first-pass privacy
fixes were made by hand in the same commit; see README, "Re-run").

    REDACT_FILE=names.txt EXPORT_DIR=dir python3 -I rerun_build.py

Inputs:
  rerun_triage.csv   (this folder) the hand triage of every new hit of query.sql: keep / drop /
                     repeat, the class, and the candidate item each kept hit is merged into.
  EXPORT_DIR         read-only exports, kept outside the repo because agenda titles can name
                     private people:
                       hits.json          rerun_search.sql's export (one row per new hit)
                       stored/<id>.body   each candidate's stored platform answer, read back with
                                          GET /admin/agenda-items/snapshot/:id (no platform request)
                       stored/stored.json read_stored.mjs's sha256 check of those answers
                       live/fetch.json    check-fetch.mjs's live re-fetch of the seeded sample,
                       live/sample.json   and {url: snapshot_id} for that sample
  REDACT_FILE        names of private persons found in the new rows (one per line), kept outside
                     the repo; each is replaced, as a whole word, by "[name removed]".

The new rows use build.py's own field logic (instrument, recipient, amount, term, jobs, secrecy
signal, data-center link, vote tally, evidence link), on the redacted title. A candidate is kept
only when its stored answer's sha256 equals source_snapshots and its quote is found word for word
in that answer (snapshot_exact); a sampled row whose live answer no longer holds the quote is
recorded as such. Read-only. No D1 writes, no LLM calls."""
import csv, hashlib, io, json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
if not os.environ.get("REDACT_FILE") or not os.environ.get("EXPORT_DIR"):
    sys.exit("set REDACT_FILE (names list, outside the repo) and EXPORT_DIR")
X = os.environ["EXPORT_DIR"]
NAMES = sorted({l.strip() for l in open(os.environ["REDACT_FILE"]) if l.strip() and not l.startswith("#")}, key=len, reverse=True)

# build.py's helpers, without running its first-pass inputs (it reads WORK at import).
src = open(os.path.join(HERE, "build.py")).read()
part = lambda a, b: src[src.index(a): src.index(b)]
ns = {"HERE": HERE, "csv": csv, "os": os, "re": re, "html": __import__("html"), "json": json, "hashlib": hashlib}
exec(part("def norm(", "# --- documents"), ns)
exec(part("# --- extraction", "# --- run"), ns)
ns["dc_names"] = ["damac digital"] + [r["name"].lower() for r in csv.DictReader(open(os.path.join(HERE, "..", "datacenter-pilot", "company_names.csv")))]
norm, quote_of, extract, tally = ns["norm"], ns["quote_of"], ns["extract"], ns["tally"]


def redact(s):
    for n in NAMES:
        s = re.sub(r"(?<![A-Za-z])" + re.escape(n) + r"(?![A-Za-z])", "[name removed]", s)
    return s


hits = {str(h["id"]): h for h in json.load(open(os.path.join(X, "hits.json")))}
tri = list(csv.DictReader(open(os.path.join(HERE, "rerun_triage.csv"))))
stored = {str(s["snapshot_id"]): s for s in json.load(open(os.path.join(X, "stored", "stored.json")))}
cands = [t for t in tri if t["decision"] == "keep" and t["candidate_item_id"] == t["agenda_item_id"]]

live = {}  # snapshot id -> (url, normalised text, sha256)
lf = os.path.join(X, "live", "fetch.json")
if os.path.exists(lf):
    sample = json.load(open(os.path.join(X, "live", "sample.json")))
    for f in json.load(open(lf)):
        if f["url"] in sample and f.get("outcome") == "fetched":
            p = os.path.join(X, "live", os.path.basename(f["file"]))
            b = open(p, "rb").read()
            live[str(sample[f["url"]])] = (f["url"], None, hashlib.sha256(b).hexdigest(), b)


def answer_text(raw):
    body = json.loads(raw)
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


cache = {}
log, ev = [], []
for c in cands:
    i = c["agenda_item_id"]
    h = hits[i]
    sid = str(h["snap"])
    if sid not in cache:
        cache[sid] = answer_text(open(os.path.join(X, "stored", f"{sid}.body"), "rb").read())
    stext, body = cache[sid]
    q = quote_of(h["title"])
    nq = norm(q)
    checks = []
    sha_ok = stored.get(sid, {}).get("outcome") == "sha_match"
    if sha_ok and nq in stext:
        checks.append("snapshot_exact")
    doc_url = doc_sha = ""
    if sid in live:
        url, _, lsha, raw = live[sid]
        try:
            ltext = answer_text(raw)[0]
        except ValueError:
            ltext = norm(raw.decode("utf-8", "replace"))
        checks.append(f"{h['platform']}_live_{'exact' if nq in ltext else 'missing'}")
        doc_url, doc_sha = url, lsha
    ok = "snapshot_exact" in checks
    rq = redact(q)
    log.append({"agenda_item_id": i, "cls": c["cls"], "platform": h["platform"], "government": h["gov"], "date": h["d"],
                "verified": "yes" if ok else "no", "checks": " ".join(checks) or ("sha_differs" if not sha_ok else "quote_not_found"),
                "quote": rq[:160]})
    if not ok:
        continue
    instr, recip, amount, term, jobs, sec, dc = extract(redact(h["title"]))
    d = {"platform": h["platform"], "votes": h["votes"] or ""}
    official = h["det"] or ""
    if h["platform"] == "legistar" and h.get("mid"):
        official = f"https://{h['tenant']}.legistar.com/gateway.aspx?M=L&ID={h['mid']}"
    ev.append({
        "state": h["st"], "government": h["gov"], "population": h["pop"], "gov_id": h["gid"], "platform": h["platform"],
        "cls": c["cls"], "instrument": instr, "recipient": recip, "amount_stated": amount, "term_stated": term,
        "jobs_stated": jobs, "secrecy_signal": sec, "datacenter_link": "yes" if dc else "", "date": h["d"],
        "body": h["body"] or "", "outcome": h["outcome"] or "", "vote_tally": tally(d, body, h["vi"]),
        "evidence": official, "source_document": doc_url, "source_document_sha256": doc_sha,
        "source_document_snapshot_row": "", "quote": rq, "agenda_item_id": i, "item_snapshot_row": sid,
        "item_snapshot_sha256": h["sha256"], "item_snapshot_r2_key": h["r2_key"], "quote_check": " ".join(checks),
    })

old_text = open(os.path.join(HERE, "evidence.csv"), encoding="utf-8", newline="").read()
old_rows = list(csv.DictReader(io.StringIO(old_text)))
cols = next(csv.reader(io.StringIO(old_text)))
assert len(old_rows) == 289 and not {e["agenda_item_id"] for e in ev} & {r["agenda_item_id"] for r in old_rows}
ev.sort(key=lambda e: (e["state"], e["government"], e["date"], int(e["agenda_item_id"])))
for n, e in enumerate(ev, len(old_rows) + 1):
    e["row_id"] = f"ti-{n:04d}"
nl = "\r\n" if "\r\n" in old_text else "\n"
buf = io.StringIO()
csv.DictWriter(buf, cols, lineterminator=nl).writerows(ev)
with open(os.path.join(HERE, "evidence.csv"), "w", encoding="utf-8", newline="") as f:
    f.write(old_text + buf.getvalue())

lt = open(os.path.join(HERE, "verify_log.csv"), encoding="utf-8", newline="").read()
lcols = next(csv.reader(io.StringIO(lt)))
assert len(list(csv.DictReader(io.StringIO(lt)))) == 301
buf = io.StringIO()
csv.DictWriter(buf, lcols, lineterminator="\r\n" if "\r\n" in lt else "\n").writerows(log)
with open(os.path.join(HERE, "verify_log.csv"), "w", encoding="utf-8", newline="") as f:
    f.write(lt + buf.getvalue())
print(f"candidates={len(cands)} verified={len(ev)} failed={len(cands) - len(ev)} live_checked={sum(1 for e in ev if e['source_document'])}")
