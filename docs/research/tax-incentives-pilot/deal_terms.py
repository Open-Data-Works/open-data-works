#!/usr/bin/env python3
"""Write deal_terms.csv and deal_sources.csv from the reading pass over the deal rows' documents.

Input (WORK, default /tmp/claude-0/w), built by the session that ran this follow-up:
  items.json            the deal rows' stored item records (from the api snapshot route)
  cc_att.json           CivicClerk item attachments, with the fresh signed link each was fetched by
  f1/, f2/              check-fetch output: CivicClerk meeting records + packets (f1), attachments (f2)
  lgt.chunk.*.d/        check-fetch output: Legistar matter texts (webapi)
  out/<row>.json        one reader's extraction per row (fields with value, verbatim quote, doc, page)
  handcheck.json        the seeded 30-row hand check
Every stated value's quote was checked verbatim on its page by tools/verify.py before this ran.

  WORK=dir python3 deal_terms.py
"""
import csv
import glob
import hashlib
import json
import os
import re
import urllib.parse

WORK = os.environ.get("WORK", "/tmp/claude-0/w")
HERE = os.path.dirname(os.path.abspath(__file__))
FIELDS = ["recipient", "project", "incentive_type", "amount", "abatement_pct", "term_years",
          "jobs", "wages", "capital_investment", "clawback"]
EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
PHONE = re.compile(r"\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b")


def scrub(s):
    s = re.sub(r"\s+", " ", s or "").strip()
    return PHONE.sub("[phone]", EMAIL.sub("[email]", s))


def sha(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def pages(path):
    t = path.rsplit(".", 1)[0] + ".txt"
    return open(t, errors="ignore").read().count("\f") + 1 if os.path.exists(t) else ""


evidence = {r["row_id"]: r for r in csv.DictReader(open(os.path.join(HERE, "evidence.csv")))}
items = json.load(open(f"{WORK}/items.json"))
att = json.load(open(f"{WORK}/cc_att.json"))
f1 = {x["url"]: (x, "f1") for x in json.load(open(f"{WORK}/f1/fetch.json"))}
f2 = {x["url"]: (x, "f2") for x in json.load(open(f"{WORK}/f2/fetch.json"))}
lgt = {}
for fj in glob.glob(f"{WORK}/lgt.chunk.*.d/fetch.json"):
    for x in json.load(open(fj)):
        lgt[x["url"]] = (x, os.path.relpath(os.path.dirname(fj), WORK))
scanned = set(open(f"{WORK}/scans.txt").read().split()) if os.path.exists(f"{WORK}/scans.txt") else set()
hc = json.load(open(f"{WORK}/handcheck.json")) if os.path.exists(f"{WORK}/handcheck.json") else {}
# Archive: sha256 -> (source_snapshots id, R2 key), from snapshots.csv + archive.csv (research-snapshots.mjs)
_sid = {r["snapshot_id"]: r["sha256"] for r in csv.DictReader(open(os.path.join(HERE, "snapshots.csv")))}
archived = {_sid[r["snapshot_id"]]: (r["snapshot_row"], r["r2_key"])
            for r in csv.DictReader(open(os.path.join(HERE, "archive.csv"))) if r["snapshot_row"]}


def doc_list(row):
    """Documents in the order the reading tool numbered them: [(label, public_url, fetch, dir)]."""
    v, ev = items[row], evidence[row]
    out = []
    if v["platform"] == "civicclerk":
        i = v["item"]
        if any((i.get(k) or "").strip() for k in
               ("agendaObjectItemDescription", "agendaObjectItemHtmlContent", "fiscalImpactSummary")):
            out.append(("item text in the stored CivicClerk record", ev["evidence"], None, None))
        mine = [a for a in att if a["row"] == row]
        for a in mine:
            fx, d = f2[a["url"]]
            out.append((f"attachment {a['id']}: {a['name']}", ev["evidence"], fx, d))
        if not mine:
            base = v["meeting_url"].split("/v1/")[0]
            for f in v.get("publishedFiles") or []:
                if "packet" in (f.get("type") or "").lower():
                    u = f"{base}/v1/Meetings/GetMeetingFileStream(fileId={f['fileId']},plainText=false)"
                    fx, d = f1[u]
                    out.append((f"agenda packet {f['fileId']}: {f.get('name') or ''}".strip(), u, fx, d))
    else:
        i = v["item"]
        if (i.get("EventItemActionText") or "").strip():
            out.append(("action text in the stored Legistar record", ev["evidence"], None, None))
        t = re.search(r"/v1/([^/]+)/", v["source_url"]).group(1)
        for u, (fx, d) in lgt.items():
            if u.startswith(f"https://webapi.legistar.com/v1/{t}/matters/{v['matter_id']}/texts/"):
                out.append((f"Legistar matter {v['matter_id']} text (staff report)", u, fx, d))
    return out


def legistar_skipped(row):
    v = items[row]
    if v["platform"] != "legistar":
        return 0, 0
    robots = nolink = 0
    for a in v["item"].get("EventItemMatterAttachments") or []:
        h = urllib.parse.urlparse(a.get("MatterAttachmentHyperlink") or "").netloc
        if "legistar" in h or "granicus" in h:
            robots += 1
        else:
            nolink += 1
    return robots, nolink


terms_cols = ["row_id", "state", "government", "platform", "date", "cls", "agenda_title"]
for k in FIELDS:
    terms_cols += [k, f"{k}_quote", f"{k}_source", f"{k}_page"]
terms_cols += ["documents_read", "attachments_skipped_robots", "attachments_no_link", "notes",
               "hand_check"]
src_cols = ["row_id", "doc", "label", "url", "outcome", "sha256", "bytes", "pages", "ocr", "stored",
            "snapshot_row", "r2_key"]

trows, srows = [], []
for row in sorted(items):
    ev = evidence[row]
    docs = doc_list(row)
    for n, (label, url, fx, d) in enumerate(docs):
        rec = {"row_id": row, "doc": n, "label": scrub(label), "url": url, "stored": "no"}
        if fx is None:
            rec.update(outcome="stored_record", sha256=ev["item_snapshot_sha256"],
                       stored=f"yes ({ev['item_snapshot_r2_key']})")
        else:
            rec["outcome"] = fx["outcome"]
            if fx["outcome"] == "fetched":
                p = f"{WORK}/{d}/" + os.path.basename(fx["file"])
                rec.update(sha256=sha(p), bytes=os.path.getsize(p), pages=pages(p),
                           ocr="yes" if f"{d}/{os.path.basename(p)}" in scanned else "")
                if rec["sha256"] in archived:
                    rec["snapshot_row"], rec["r2_key"] = archived[rec["sha256"]]
                    rec["stored"] = "yes"
        srows.append(rec)
    o = json.load(open(f"{WORK}/out/{row}.json")) if os.path.exists(f"{WORK}/out/{row}.json") else None
    rob, nol = legistar_skipped(row)
    t = {"row_id": row, "state": ev["state"], "government": ev["government"],
         "platform": ev["platform"], "date": ev["date"], "cls": ev["cls"],
         "agenda_title": scrub(ev["quote"])[:200],
         "documents_read": sum(1 for _, _, fx, _ in docs if fx is None or fx["outcome"] == "fetched"),
         "attachments_skipped_robots": rob, "attachments_no_link": nol,
         "notes": scrub(o["notes"]) if o else "not read", "hand_check": hc.get(row, "")}
    for k in FIELDS:
        f = (o or {}).get("fields", {}).get(k) if o else None
        if f and f.get("value") not in (None, ""):
            t[k] = scrub(str(f["value"]))
            t[f"{k}_quote"] = scrub(f["quote"])
            t[f"{k}_source"] = f"{scrub(docs[f['doc']][0])} <{docs[f['doc']][1]}>"
            t[f"{k}_page"] = f["page"]
    trows.append(t)

with open(os.path.join(HERE, "deal_terms.csv"), "w", newline="") as f:
    w = csv.DictWriter(f, terms_cols)
    w.writeheader()
    w.writerows(trows)
with open(os.path.join(HERE, "deal_sources.csv"), "w", newline="") as f:
    w = csv.DictWriter(f, src_cols)
    w.writeheader()
    w.writerows(srows)
print(len(trows), "rows,", len(srows), "documents")
