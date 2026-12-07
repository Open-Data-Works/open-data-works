"""Append the 2026-12-03 re-run's rows to evidence.csv; the first pass's rows pass through unchanged
except for the private-name fixes below.
Usage: REDACT_FILE=NAMES.txt FIRST_PASS_REDACT_FILE=OLD_NAMES.txt python3 -I rerun_build.py items.json \
           qc_stored.json qc_live.json live_shas.json stored.json
  items.json: export.sql's columns for the re-run's kept items (rerun_triage.csv decision `keep`,
  also appended to triage.csv). The other inputs are build.py's: the two quote checks, the live
  sha256s and read_stored.mjs's stored.json.
Both names lists stay outside the repository (see redact.txt). A line is a name, replaced as a whole
word wherever it appears, or `<scope>|<name>`, replaced only in that scope: a first-pass row_id
(hz-0123) in FIRST_PASS_REDACT_FILE, a platform tenant in REDACT_FILE.
build.py rebuilds every row and renumbers them, and its names lists for the first pass are not kept,
so this script copies hz-0001..hz-1129 line for line. A first-pass line changes only when
  1. a name in FIRST_PASS_REDACT_FILE (names the first pass left in place) is in its `quote` or
     `action`: it becomes `[name removed]`; or
  2. it is a CivicClerk / eScribe row whose `quote` holds `[name removed]`: build.py built its
     `matter_key` from the unredacted title, so the key is rebuilt the same way from the redacted
     quote (`name removed` takes the name's place; Legistar keys are matter ids and hold no title).
New rows are appended as hz-1130.. in build.py's order (state, government, date, id), with
build.py's column logic; their quote, action and matter_key are built from the redacted title."""
import csv, io, json, os, re, sys
from pathlib import Path

HERE = Path(__file__).parent
if not os.environ.get("REDACT_FILE") or not os.environ.get("FIRST_PASS_REDACT_FILE"):
    sys.exit("set REDACT_FILE and FIRST_PASS_REDACT_FILE to the names lists kept outside the "
             "repository (see redact.txt)")


def names_list(path):
    out = []
    for line in open(path, encoding="utf-8"):
        line = line.rstrip("\n")
        if not line.strip() or line.startswith("#"):
            continue
        scope, _, name = line.lstrip("@").rpartition("|")
        out.append((scope or None, name.strip()))
    return sorted(out, key=lambda x: len(x[1]), reverse=True)


NEW_NAMES = names_list(os.environ["REDACT_FILE"])
OLD_NAMES = names_list(os.environ["FIRST_PASS_REDACT_FILE"])


def word(name):
    return re.compile(r"(?<![A-Za-z])" + re.escape(name) + r"(?![A-Za-z])", re.I)


def redact(s, names, scope):
    for sc, name in names:
        if sc is None or sc == scope:
            s = word(name).sub("[name removed]", s)
    return re.sub(r"\s+", " ", s).strip()


# build.py writes evidence.csv when run; reuse its helpers without running it. Its names inputs
# (argv 6 and 7) get empty files: this script redacts with whole-word matching instead.
src = (HERE / "build.py").read_text()
head = src.split("rows = []", 1)[0]
argv = sys.argv[:6] + [os.devnull, os.devnull]
ns = {"__file__": str(HERE / "build.py"), "__name__": "build_helpers", "sys": sys}
saved, sys.argv = sys.argv, argv
exec(compile(head, "build.py", "exec"), ns)
sys.argv = saved

items, qc_stored, qc_live, live_shas, stored, triage = (ns[k] for k in (
    "items", "qc_stored", "qc_live", "live_shas", "stored", "triage"))
rerun = {r["agenda_item_id"]: r for r in csv.DictReader(open(HERE / "rerun_triage.csv"))}

old_text = (HERE / "evidence.csv").read_bytes().decode("utf-8")
old_lines = old_text.splitlines(keepends=True)
cols = next(csv.reader([old_lines[0]]))
old_ids = {r["agenda_item_id"] for r in csv.DictReader(io.StringIO(old_text))}
Q, A, K, ID, P = (cols.index(c) for c in ("quote", "action", "matter_key", "row_id", "platform"))


def key_from_quote(old_key, platform, quote):
    tenant = old_key.split(":")[1]
    return ns["matter_key"]({"platform": platform, "matter_id": None, "tenant": tenant, "title": quote})


def sub_names(s, scope):
    for sc, name in OLD_NAMES:
        if sc is None or sc == scope:
            s = word(name).sub("[name removed]", s)
    return s


def refix(line):
    row = next(csv.reader([line]))
    before = list(row)
    row[Q], row[A] = sub_names(row[Q], row[ID]), sub_names(row[A], row[ID])
    if row[P] != "legistar" and "[name removed]" in row[Q]:
        row[K] = key_from_quote(row[K], row[P], row[Q])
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
    title = redact(x["title"], NEW_NAMES, x["tenant"])
    rows.append({
        "state": x["st"], "government": x["gov"], "population": x["pop"], "gov_id": x["gid"],
        "platform": x["platform"], "topic": tr["topic"], "cls": tr["cls"], "direction": tr["direction"],
        "date": x["d"], "body": x["body"] or "", "item_number": x["num"] or "",
        "matter_file": x["matter_file"] or "", "matter_type": x["matter_type"] or "",
        "action": redact(x["action"] or "", NEW_NAMES, x["tenant"]), "outcome": x["outcome"] or "",
        "outcome_raw": x["outcome_raw"] or "", "votes": x["votes"] or "",
        "vote_attribution": x["vattr"] or "", "units": tr["units"], "acres": tr["acres"],
        "from_zone": tr["from_zone"], "to_zone": tr["to_zone"],
        # matter_key lowercases the title for CivicClerk / eScribe rows: build it from the redacted title.
        "matter_key": ns["matter_key"]({**x, "title": title}), "evidence": ns["evidence_url"](x),
        "source_file": x["snap_url"], "quote": title, "agenda_item_id": x["id"], "snapshot_row": sid,
        "snapshot_sha256": x["snap_sha"], "r2_key": x["r2_key"], "fetched_at": x["snap_at"],
        "stored_check": ("sha_match+" if stored[sid]["outcome"] == "sha_match" else "sha_differs+") + qc_stored[x["id"]],
        "live_check": "not_rechecked" if live == "no_body" else live,
        "live_sha256": ls[1] if ls else "", "live_same_bytes": ("yes" if ls[0] else "no") if ls else "",
    })
rows.sort(key=lambda r: (r["state"], r["government"], r["date"], int(r["agenda_item_id"])))
for i, r in enumerate(rows, n_old + 1):
    r["row_id"] = f"hz-{i:04d}"
buf = io.StringIO()
csv.DictWriter(buf, fieldnames=cols).writerows(rows)
if not old_text.endswith("\n"):
    old_text += "\r\n"
with open(HERE / "evidence.csv", "w", encoding="utf-8", newline="") as f:
    f.write(old_text + buf.getvalue())
print(n_old, "first-pass rows kept;", len(rows), "rows appended")
