#!/usr/bin/env python3
"""Load the Census of Governments general-purpose units into civic-directory.

Provenance chain (see .claude/rules/sources.md):
  1. Ask the API to download the official file and store it raw in R2
     (POST /admin/sources/census_gus/snapshot). The API returns the snapshot's sha256.
  2. Download the same file here and refuse to continue unless its sha256 matches, so
     the rows we load provably come from the stored snapshot.
  3. Parse the "General Purpose" sheet and upsert in batches of 500
     (POST /admin/governments/upsert). The API validates every row.
  4. Record the row count on the snapshot (POST /admin/sources/snapshots/<id>/loaded).

The parse runs here rather than in a Worker because the workbook is an 11 MB XLSX.
Requires: Python 3.10+, openpyxl. Usage:
  ADMIN_SECRET=... python3 load_census_gus.py [--api https://gap-map-api.<sub>.workers.dev]
The api url is read from --api, $GAPMAP_API_URL or ~/.config/gap-map/api_url (first found),
as the Node scripts do (scripts/lib/admin.mjs).
"""
import argparse
import hashlib
import io
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import urllib.robotparser
import zipfile

import openpyxl

CENSUS_URL = "https://www2.census.gov/programs-surveys/gus/datasets/2022/govt_units_2022.ZIP"
SHEET = "General Purpose"
WORKBOOK = "Govt_Units_2022_Final.xlsx"
UNIT_TYPES = {"1 - COUNTY": "county", "2 - MUNICIPAL": "municipal", "3 - TOWNSHIP": "township"}
BATCH = 500
USER_AGENT = "CivicDirectory/1.0 (+https://github.com/Open-Data-Works/open-data-works)"


def api(base, secret, path, body=None):
    req = urllib.request.Request(
        base + path,
        data=json.dumps(body).encode() if body is not None else None,
        method="POST" if body is not None else "GET",
        headers={"Authorization": f"Bearer {secret}", "Content-Type": "application/json",
                 "User-Agent": "civic-directory-loader/1.0"},
    )
    with urllib.request.urlopen(req, timeout=120) as res:
        return json.loads(res.read())


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect is an error: the next address has a robots.txt of its own."""

    def redirect_request(self, *args):
        return None


def download(url):
    """The file, if the site's robots.txt allows it under every name we use or used."""
    opener = urllib.request.build_opener(NoRedirect)
    opener.addheaders = [("User-Agent", USER_AGENT)]
    robots = urllib.robotparser.RobotFileParser()
    try:
        with opener.open(urllib.parse.urljoin(url, "/robots.txt"), timeout=60) as res:
            robots.parse(res.read().decode("utf-8-sig", "replace").splitlines())
    except urllib.error.HTTPError as e:
        if e.code not in (404, 410):
            sys.exit(f"robots.txt answered HTTP {e.code}; nothing downloaded")
        robots.allow_all = True
    names = ("OpenDataWorks", "CivicLedger", "CivicLedgerBot", "CivicDirectory",
             "civic-directory-loader", "gapmap")
    if not all(robots.can_fetch(n, url) for n in names):
        sys.exit(f"robots.txt does not allow {url}; nothing downloaded")
    delay = max([2.0] + [float(robots.crawl_delay(n) or 0) for n in names])
    if delay > 30:
        sys.exit(f"robots.txt asks for {delay:.0f} s between requests; nothing downloaded")
    time.sleep(delay)
    with opener.open(url, timeout=300) as res:
        return res.read()


def text(v):
    if v is None:
        return None
    s = str(v).strip()
    return s or None


def to_row(h, r):
    unit_type = text(r[h["UNIT_TYPE"]])
    gov_type = UNIT_TYPES.get(unit_type)
    if gov_type is None:
        raise ValueError(f"unknown UNIT_TYPE {unit_type!r} for {r[h['CENSUS_ID_PID6']]}")
    return {
        "id": str(r[h["CENSUS_ID_PID6"]]).strip().zfill(6),
        "census_gid": text(r[h["CENSUS_ID_GIDID"]]),
        "name": text(r[h["UNIT_NAME"]]),
        "gov_type": gov_type,
        "state": text(r[h["STATE"]]),
        "fips_state": text(r[h["FIPS_STATE"]]),
        "fips_county": text(r[h["FIPS_COUNTY"]]),
        "fips_place": text(r[h["FIPS_PLACE"]]),
        "county_name": text(r[h["COUNTY_AREA_NAME"]]),
        "population": r[h["POPULATION"]] if isinstance(r[h["POPULATION"]], int) else None,
        "census_website": text(r[h["WEB_ADDRESS"]]),
        "is_active": text(r[h["IS_ACTIVE"]]) == "Y",
    }


def api_base(flag):
    configured = flag or os.environ.get("GAPMAP_API_URL")
    if not configured:
        try:
            with open(os.path.expanduser("~/.config/gap-map/api_url")) as f:
                configured = f.read()
        except OSError:
            configured = None
    api = (configured or "").strip().rstrip("/")
    if not api:
        sys.exit("api url not found: put it in ~/.config/gap-map/api_url, set $GAPMAP_API_URL, "
                 "or pass --api (https://gap-map-api.<subdomain>.workers.dev)")
    return api


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--api", default=None)
    ap.add_argument("--file", help="local copy of the ZIP (still verified against the snapshot)")
    args = ap.parse_args()
    args.api = api_base(args.api)
    secret = os.environ.get("ADMIN_SECRET")
    if not secret:
        sys.exit("ADMIN_SECRET is required")

    snap = api(args.api, secret, "/admin/sources/census_gus/snapshot", {})
    print(f"snapshot {snap['snapshotId']} sha256={snap['sha256'][:12]} bytes={snap['bytes']} "
          f"duplicate={snap['duplicate']} key={snap['r2Key']}")

    if args.file:
        data = open(args.file, "rb").read()
    else:
        data = download(CENSUS_URL)
    local_sha = hashlib.sha256(data).hexdigest()
    if local_sha != snap["sha256"]:
        sys.exit(f"sha256 mismatch: local {local_sha} != snapshot {snap['sha256']}; refusing to load")

    with zipfile.ZipFile(io.BytesIO(data)) as z:
        wb = openpyxl.load_workbook(io.BytesIO(z.read(WORKBOOK)), read_only=True)
    rows = wb[SHEET].iter_rows(values_only=True)
    header = {name: i for i, name in enumerate(next(rows))}

    batch, total, candidates = [], 0, 0
    for r in rows:
        batch.append(to_row(header, r))
        if len(batch) == BATCH:
            res = api(args.api, secret, "/admin/governments/upsert", {"snapshot_id": snap["snapshotId"], "rows": batch})
            total += res["upserted"]; candidates += res["candidates"]; batch = []
            print(f"  {total} rows", end="\r", flush=True)
    if batch:
        res = api(args.api, secret, "/admin/governments/upsert", {"snapshot_id": snap["snapshotId"], "rows": batch})
        total += res["upserted"]; candidates += res["candidates"]

    api(args.api, secret, f"/admin/sources/snapshots/{snap['snapshotId']}/loaded", {"row_count": total})
    print(f"\nloaded {total} governments, seeded {candidates} census website candidates")


if __name__ == "__main__":
    main()
