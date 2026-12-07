"""Live re-check helpers around projects/gap-map/scripts/check-fetch.mjs.
  python3 -I live_check.py urls items.json URLS.txt          every CivicClerk / eScribe answer plus a
                                                             seeded random 20 Legistar answers
  python3 -I live_check.py collect items.json FETCH_DIR LIVE_DIR live_shas.json
       copies each fetched body to LIVE_DIR/<snapshot_id>.body and writes
       {snapshot_id: [same_bytes_as_stored, sha256]} for quote_check.py and build.py."""
import hashlib, json, random, shutil, sys
from pathlib import Path

def snaps(items_file):
    out = {}
    for r in json.load(open(items_file))[0]["results"]:
        out.setdefault(str(r["snapshot_id"]), r)
    return out

if sys.argv[1] == "urls":
    s = snaps(sys.argv[2])
    other = [r["snap_url"] for r in s.values() if r["platform"] != "legistar"]
    leg = sorted(r["snap_url"] for r in s.values() if r["platform"] == "legistar")
    random.Random(20261203).shuffle(leg)
    urls = sorted(set(other)) + leg[:20]
    Path(sys.argv[3]).write_text("\n".join(urls) + "\n")
    print(f"{len(other)} civicclerk/escribe + {min(20, len(leg))} of {len(leg)} legistar")
else:
    s = snaps(sys.argv[2])
    fetch_dir, live_dir = Path(sys.argv[3]), Path(sys.argv[4])
    live_dir.mkdir(parents=True, exist_ok=True)
    by_url = {}
    for sid, r in s.items():
        by_url.setdefault(r["snap_url"], []).append(sid)
    shas, outcomes = {}, {}
    for f in json.load(open(fetch_dir / "fetch.json")):
        outcomes[f["outcome"]] = outcomes.get(f["outcome"], 0) + 1
        if f["outcome"] != "fetched":
            continue
        body = (fetch_dir / f["file"]).read_bytes() if not Path(f["file"]).is_absolute() else Path(f["file"]).read_bytes()
        sha = hashlib.sha256(body).hexdigest()
        for sid in by_url.get(f["url"], []):
            shutil.copyfile(fetch_dir / f["file"], live_dir / f"{sid}.body")
            shas[sid] = [sha == s[sid]["snap_sha"], sha]
    json.dump(shas, open(sys.argv[5], "w"), indent=1)
    print("fetch outcomes", outcomes, "snapshots with a live body", len(shas))
