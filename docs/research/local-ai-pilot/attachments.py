"""Build attachments.csv: outcome, vendor, product, amount, term and policy scope read from
attachments, minutes and Legistar matter histories for local AI rows, each with a quote.

Usage (from this folder):
    REDACT_FILE=NAMES.txt python3 -I attachments.py TXT_DIR
TXT_DIR holds the text of each stored file as <key>.txt (pdftotext -layout, the OCR of
attachments_ocr.py for scanned PDFs, tag-stripped HTML for eScribe, raw JSON for Legistar).
Inputs: attachments_findings.jsonl (one hand-read finding per line, written with
attachments_add.py), attachments_files.json (key -> stored file), archive.csv (R2 rows).
Refuses to run without the names list, and fails if a quote is not in its file's text or holds a
listed name (rulings/odw-no-private-names)."""
import csv, json, os, re, sys
from pathlib import Path

HERE = Path(__file__).parent
names_file = os.environ.get("REDACT_FILE")
if not names_file:
    sys.exit("set REDACT_FILE to the names list kept outside the repository (see redact.txt)")
NAMES = [l.strip() for l in open(names_file) if l.strip() and not l.startswith("#")]
txt_dir = Path(sys.argv[1])

def norm(s):
    return re.sub(r"\s+", " ", re.sub(r"[​⁠­]", "", s)).strip()

files = json.load(open(HERE / "attachments_files.json"))
archive = {r["snapshot_id"]: r for r in csv.DictReader(open(HERE / "archive.csv"))}
ev = {r["row_id"]: r for r in csv.DictReader(open(HERE / "evidence.csv"))}
FIELDS = ["outcome", "vendor", "product", "amount", "term", "policy_scope"]
out, errors = [], []
for line in open(HERE / "attachments_findings.jsonl"):
    f = json.loads(line)
    src = files[f["file"]]
    text = norm(open(txt_dir / f"{f['file']}.txt", errors="replace").read())
    if f["quote"] not in text:
        errors.append(f"{f['row']} {f['field']}: quote not in {f['file']}")
    for n in NAMES:
        if n.lower() in (f["quote"] + f["value"]).lower():
            errors.append(f"{f['row']} {f['field']}: private name in quote or value")
    if f["field"] not in FIELDS:
        errors.append(f"{f['row']}: unknown field {f['field']}")
    a = archive[src["snapshot_id"]]
    e = ev[f["row"]]
    out.append({
        "row_id": f["row"], "state": e["state"], "government": e["government"],
        "field": f["field"], "value": f["value"], "quote": f["quote"],
        "source_url": src["source_file"], "text_method": src["text_method"],
        "sha256": src["sha256"], "snapshot_row": a["snapshot_row"], "r2_key": a["r2_key"],
        "evidence_outcome": e["outcome"],
    })
if errors:
    sys.exit("\n".join(errors))
out.sort(key=lambda r: (r["row_id"], FIELDS.index(r["field"]), r["source_url"]))
with open(HERE / "attachments.csv", "w", newline="") as fh:
    w = csv.DictWriter(fh, fieldnames=list(out[0]))
    w.writeheader()
    w.writerows(out)
print(f"{len(out)} findings in {len({r['row_id'] for r in out})} rows -> attachments.csv")
