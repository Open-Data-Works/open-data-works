# Skill: Nightly Export

Public files operator. ALWAYS invoke this skill when changing or troubleshooting the nightly public data files (`scripts/nightly-export.mjs`, `core/src/nightly-fingerprint.ts`, `/data/*` in `workers/site`), the monthly Zenodo deposit (`scripts/zenodo-deposit.mjs`), or when adding a table to the public files. Do not upload to `civic-exports` or Zenodo by hand, and do not add a published table without a pack — use this skill first so the change check, hashes and retention stay true.

## How it works

- `.github/workflows/nightly-export.yml` runs 04:45 UTC (after the 04:00 backup). It needs secrets `CF_API_TOKEN`, `CF_ACCOUNT_ID`, `ODW_ADMIN_KEY` and variable `CF_WORKERS_SUBDOMAIN` (the api URL is derived from it, as in deploy.yml); without them it logs a warning and skips.
- Change check: `GET /admin/export-nightly/fingerprint` (row counts + latest timestamps of every table a published row reads) against `state.json` in R2. Unchanged → exit. The fingerprint errs toward rebuilding; the content hash catches a rebuild that changed nothing.
- Build: `export-v1.mjs` (meetings pack, finance) + `export-release.mjs` (directory) into a fresh folder, then 3 packs × {csv, parquet} zips (`NIGHTLY_PACKS`), each with `VERSION.txt` (schema version, build date) and `DATA-DICTIONARY.md`, plus `manifest.json` (rows, bytes, sha256, `content_sha256` per file).
- Upload is skipped when every `content_sha256` equals the latest build's. Otherwise `<date>/<files>`, manifest last, then `latest.json`, `state.json`, `index.json`; folders past the newest 30 are deleted.
- Site: `/data/latest/<file>` (via `latest.json`) and `/data/<YYYY-MM-DD>/<file>`, only names in `NIGHTLY_FILE_NAMES`; `/data/zenodo.json` carries the DOIs.
- Zenodo: `zenodo.yml` on the 1st, 08:17 UTC. One concept record, a new version only when the data hash differs from the last deposit. No `ZENODO_TOKEN` → logs a skip, exits 0. A failed run leaves a Zenodo draft: delete it on Zenodo before re-running.

## Adding a table to the public files

Add it to `V1_TABLES`/`V1_SQL_TABLES` (gate in `V1_SQL`), to a pack in `NIGHTLY_PACKS`, and its source tables to `NIGHTLY_FINGERPRINT_SOURCES` (a missing source means a change is never noticed). The tests check each of these. Regenerate `release/v1/DATA-DICTIONARY.md` with `node projects/gap-map/scripts/release-v1-docs.mjs`. Bump `NIGHTLY_SCHEMA_VERSION` when a column is renamed or removed.

## Troubleshooting

`node projects/gap-map/scripts/nightly-export.mjs --build-only` builds without uploading; `--force` ignores the change check and the upload skip; `--store-dir DIR` uses a folder instead of R2.

## First run

After merging, start `Nightly public data files` by hand (workflow_dispatch, `force` on), then check `https://opendataworks.org/data/latest/manifest.json` and the Data page's bulk table. For the Zenodo deposit, rehearse once against the sandbox (`--zenodo-api https://sandbox.zenodo.org/api` with a sandbox token and `--dry-run` first) before setting the real `ZENODO_TOKEN`.
