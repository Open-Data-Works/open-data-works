"""Legistar person ids in stored items answers (no vendor traffic).

Reads stored agenda_items_legistar answers (GET /admin/agenda-items/snapshot/<id>, saved as
SNAP_DIR/<id>.json), checks each body's sha256 against SHA_JSON (snapshot id -> sha256 from
source_snapshots) when given, and collects every (client, EventItemMoverId, EventItemMover) and
(client, EventItemSeconderId, EventItemSeconder) pair. Reports, per Legistar client, ids that carry
more than one name spelling and names that carry more than one id, and writes every
(client, person id, name) triple so pilot.sql Q4 can be filled from the output.

  python3 person_ids.py SNAP_DIR OUT_JSON [SHA_JSON]
"""
import collections, glob, hashlib, json, re, sys

snap_dir, out_path = sys.argv[1], sys.argv[2]
shas = json.load(open(sys.argv[3])) if len(sys.argv) > 3 else {}
id_names = collections.defaultdict(lambda: collections.defaultdict(collections.Counter))
name_ids = collections.defaultdict(lambda: collections.defaultdict(set))
answers, sha_ok, sha_bad, items_with_mover = 0, 0, 0, 0
for path in sorted(glob.glob(f"{snap_dir}/*.json")):
    s = json.load(open(path))
    if "body" not in s:
        continue
    sid = str(s["snapshot_id"])
    if sid in shas:
        ok = hashlib.sha256(s["body"].encode()).hexdigest() == shas[sid]
        sha_ok, sha_bad = sha_ok + ok, sha_bad + (not ok)
    m = re.search(r"/v1/([^/]+)/", s["source_url"])
    client = m.group(1) if m else "?"
    try:
        items = json.loads(s["body"])
    except ValueError:
        continue
    if not isinstance(items, list):
        continue
    answers += 1
    for it in items:
        if not isinstance(it, dict):
            continue
        for role in ("Mover", "Seconder"):
            pid, name = it.get(f"EventItem{role}Id"), it.get(f"EventItem{role}")
            if pid is None or not name:
                continue
            if role == "Mover":
                items_with_mover += 1
            id_names[client][pid][name.strip()] += 1
            name_ids[client][name.strip()].add(pid)

out = {
    "answers": answers,
    "sha_checked": sha_ok + sha_bad,
    "sha_equal": sha_ok,
    "clients": len(id_names),
    "items_with_mover": items_with_mover,
    "person_ids": sum(len(v) for v in id_names.values()),
    "pairs": sorted(
        [c, pid, n] for c, ids in id_names.items() for pid, names in ids.items() for n in names
    ),
    "ids_with_several_spellings": [
        {"client": c, "id": pid, "names": dict(n)}
        for c, ids in id_names.items() for pid, n in ids.items() if len(n) > 1
    ],
    "names_with_several_ids": [
        {"client": c, "name": n, "ids": sorted(ids)}
        for c, names in name_ids.items() for n, ids in names.items() if len(ids) > 1
    ],
}
json.dump(out, open(out_path, "w"), indent=1)
print({k: (len(v) if isinstance(v, list) else v) for k, v in out.items()})
