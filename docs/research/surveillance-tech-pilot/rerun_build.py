"""Append the 2026-12-03 re-run's rows to evidence.csv; the first pass's rows pass through unchanged.
Usage: REDACT_FILE=NAMES.txt FIRST_PASS_REDACT_FILE=OLD_NAMES.txt python3 -I rerun_build.py items.json qc_stored.json qc_live.json \
           live_shas.json stored.json
  items.json: export.sql's columns for the re-run's kept items (rerun_triage.csv decision `keep`,
  also appended to triage.csv). The other inputs are build.py's: the two quote checks, the live
  sha256s and read_stored.mjs's stored.json.
build.py rebuilds every row and renumbers them, and its names list for the first pass is not kept;
this script keeps st-0001..st-0343 byte for byte (the lines are copied, not re-parsed) with one
exception: a private name listed in FIRST_PASS_REDACT_FILE (outside the repo; names the first pass
left in place) that is still inside a first-pass `quote` or `matter_key` is replaced, as a whole
word, by `[name removed]` (`name removed` in the lowercased key). The new rows are appended as
st-0344.. in build.py's order (state, government, date, id), with build.py's column logic. Private
names in the new rows are replaced from REDACT_FILE (outside the repo)."""
import csv, io, os, re, sys
from pathlib import Path

HERE = Path(__file__).parent
if not os.environ.get("REDACT_FILE") or not os.environ.get("FIRST_PASS_REDACT_FILE"):
    sys.exit("set REDACT_FILE and FIRST_PASS_REDACT_FILE to the names lists kept outside the "
             "repository (see redact.txt)")
OLD_NAMES = [l.strip() for l in open(os.environ["FIRST_PASS_REDACT_FILE"])
             if l.strip() and not l.startswith("#")]

# build.py writes evidence.csv when run; reuse its helpers without running it.
src = (HERE / "build.py").read_text()
head = src.split("rows = []", 1)[0]
ns = {"__file__": str(HERE / "build.py"), "__name__": "build_helpers"}
exec(compile(head, "build.py", "exec"), ns)

items, qc_stored, qc_live, live_shas, stored, triage = (ns[k] for k in (
    "items", "qc_stored", "qc_live", "live_shas", "stored", "triage"))
rerun = {r["agenda_item_id"]: r for r in csv.DictReader(open(HERE / "rerun_triage.csv"))}

old_text = (HERE / "evidence.csv").read_bytes().decode("utf-8")  # keeps the \r\n line ends
old_lines = old_text.splitlines(keepends=True)
cols = next(csv.reader([old_lines[0]]))
old_ids = {r["agenda_item_id"] for r in csv.DictReader(io.StringIO(old_text))}


def word(name):
    return re.compile(r"(?<![A-Za-z])" + re.escape(name) + r"(?![A-Za-z])")


def refix(line):
    """First-pass rows: replace any private name in OLD_NAMES left in `quote` (as written) or in
    `matter_key` (lowercased, punctuation folded, as matter_key() builds it). Every other byte of
    the line stays; a line with no listed name is returned unchanged."""
    row = next(csv.reader([line]))
    q, k = cols.index("quote"), cols.index("matter_key")
    before = list(row)
    for name in OLD_NAMES:
        row[q] = word(name).sub("[name removed]", row[q])
        key_name = re.sub(r"[^a-z0-9]+", " ", name.lower()).strip()
        if key_name:
            row[k] = re.sub(r"(?<![a-z0-9])" + re.escape(key_name) + r"(?![a-z0-9])",
                            "name removed", row[k])
    if row == before:
        return line
    out = io.StringIO()
    csv.writer(out).writerow(row)
    return out.getvalue()


old_lines = old_lines[:1] + [refix(l) for l in old_lines[1:]]
old_text = "".join(old_lines)
n_old = len(old_lines) - 1

rows = []
for x in items:
    sid, aid = str(x["snapshot_id"]), str(x["id"])
    if aid in old_ids:
        continue
    assert rerun[aid]["decision"] == "keep", aid
    tr = triage[aid]
    ls = live_shas.get(sid)
    live = qc_live.get(x["id"], "not_rechecked")
    rows.append({
        "state": x["st"], "government": x["gov"], "population": x["pop"], "gov_id": x["gid"],
        "platform": x["platform"], "tech": tr["tech"], "cls": tr["cls"],
        "date": x["d"], "body": x["body"] or "", "item_number": x["num"] or "",
        "matter_file": x["matter_file"] or "", "matter_type": x["matter_type"] or "",
        "action": ns["redact"](x["action"] or ""), "outcome": x["outcome"] or "",
        "outcome_raw": x["outcome_raw"] or "", "votes": x["votes"] or "",
        "vote_attribution": x["vattr"] or "", "amount": ns["amount"](x["title"]),
        "vendor": ns["vendor"](x["title"]),
        # matter_key lowercases the title, so build it from the redacted title (no names in keys).
        "matter_key": ns["matter_key"]({**x, "title": ns["redact"](x["title"])}),
        "evidence": ns["evidence_url"](x), "source_file": x["snap_url"],
        "quote": ns["redact"](x["title"]), "agenda_item_id": x["id"], "snapshot_row": sid,
        "snapshot_sha256": x["snap_sha"], "r2_key": x["r2_key"], "fetched_at": x["snap_at"],
        "stored_check": ("sha_match+" if stored[sid]["outcome"] == "sha_match" else "sha_differs+") + qc_stored[x["id"]],
        "live_check": "not_rechecked" if live == "no_body" else live,
        "live_sha256": ls[1] if ls else "", "live_same_bytes": ("yes" if ls[0] else "no") if ls else "",
    })
rows.sort(key=lambda r: (r["state"], r["government"], r["date"], int(r["agenda_item_id"])))
for i, r in enumerate(rows, n_old + 1):
    r["row_id"] = f"st-{i:04d}"
buf = io.StringIO()
csv.DictWriter(buf, fieldnames=cols).writerows(rows)
if not old_text.endswith("\n"):
    old_text += "\r\n"
with open(HERE / "evidence.csv", "w", encoding="utf-8", newline="") as f:
    f.write(old_text + buf.getvalue())
print(n_old, "first-pass rows kept;", len(rows), "rows appended")
