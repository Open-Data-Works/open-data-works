# Release checklist

How a versioned public release of the directory is made, from the v1 release plan (Desk note
`odw-release-plan`, 2026-12-01). Releases are quarterly and named by month: `2026.12`, `2027.03`,
… A preview build adds a suffix (`2026.12-preview`).

Nothing in this checklist runs automatically. Every step that makes something public is done by
the maintainer, not by an agent.

## The files

`scripts/export-release.mjs` writes three files (read-only; it pages
`GET /admin/export/page`):

| File                      | What                                                                    |
| ------------------------- | ----------------------------------------------------------------------- |
| `odw-governments.csv`     | One row per government, RFC 4180, UTF-8, empty cell = null              |
| `odw-governments.parquet` | The same rows, typed (`population`, `is_active` are integers)           |
| `manifest.json`           | Version, schema version, columns, counts, warnings, sha256 of each file |

Columns (`RELEASE_COLUMNS` in `projects/gap-map/core/src/release-export.ts` is the source of
truth; the manifest lists them):

- The government: `government_id` (Census id), `census_gid`, `name`, `gov_type`, `state`,
  `county_name`, `fips_state`, `fips_county`, `fips_place`, `population`, `is_active`.
- The website: `website_status` (`found`, `none_found`, `confirmed_none`, `unresolved`),
  `website_url`, `website_source`, `website_last_verified`. URL, source and date are set only
  when `found`.
- For each essential (`meetings`, `budget_finance`, `ordinances_code`, `elections`,
  `permits_licensing`, `public_records`, `notices_news`): `<category>_status`, `<category>_url`,
  `<category>_last_verified`. Empty when the government has no found website. Only rows mapped on
  the government's current website count; anything else is `unresolved`. URL and date are set
  only when `found` (a confirmed location).

Left out on purpose: candidate and location ids, `source_ref` (an AI candidate's is a private
session link), evidence keys, and all personal data. Every exported URL must be plain http(s)
with no user info, or the export fails.

Schema stability: within a schema version, columns are only added at the end. Renaming or
removing a column bumps `RELEASE_SCHEMA_VERSION` and is announced one release ahead.

## Phase 0: prep (nothing public)

- [ ] Accuracy audit: hand-check a random sample. Bar: websites ≥ 97% correct, each essential
      category ≥ 95%. A category below the bar ships marked **beta** in the data card.
- [ ] Merge the export PR; confirm the deploy is green so `GET /admin/export/page` is live.
- [ ] Write the api url once per session (ops-admin skill, "Status at a glance"), build core,
      then run the export:
      `pnpm turbo build --filter=@gap-map/core` then
      `ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/export-release.mjs --version 2026.12-preview --expect <SELECT COUNT(*) FROM governments>`
- [ ] Read `manifest.json`. `counts.governments` is every government; `website_status` and
      `essentials` count active governments only (`is_active = 1`). The essentials counts match
      `20-essentials-coverage`; `01-coverage` counts inactive units too, so compare
      `website_status` with it plus `is_active = 1`. Both `warnings` are 0 (or each id is
      explained); `sha256sum` of each file matches the manifest.
- [ ] Spot-check 10 rows in the CSV against the live sites.
- [ ] v1 meetings index (`release/v1/README.md`): after the export-v1 endpoints are deployed, run
      `export-v1.mjs --dry-run`, then the export into a folder (`--out export/v1`); then run
      `export-release.mjs --version <v> --out export/v1` into the **same folder, after it**
      (it adds the directory and its coverage to `manifest-v1.json`; the other order loses it).
      Copy that `manifest-v1.json` to `release/v1/` before regenerating the docs below.
- [ ] Regenerate the generated docs and check them in:
      `node projects/gap-map/scripts/release-v1-docs.mjs` (`--check` fails when stale). Add each
      new hand check to `docs/benchmarks/` as an `"kind": "accuracy"` file first.
- [ ] Maintainer picks the data license (`release/v1/LICENSE-DATA.draft` vs today's
      `DATA-LICENSE.md` split).
- [ ] Refresh `docs/data-card.md` with the release's counts and the audit result.
- [ ] Changelog entry: coverage and accuracy, and the difference from the previous release.
- [ ] Issue templates, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md` in place (this PR).
- [ ] Draft the landing page (download, coverage, how to cite, corrections).
- [ ] Crawl policy page: robots.txt respected, vendor walls not bypassed.

## Phase 1: private preview (target ~2026-12-18)

- [ ] Maintainer picks 3 to 5 preview users and sends them the files and the data card.
- [ ] Collect feedback: would they use it, what is missing, what is wrong.
- [ ] Fix what blocks use; re-export.

## Phase 2: public v1 (target January 2027)

Maintainer decisions first (each is the maintainer's call, not an agent's):

- [ ] Make `open-data-works` public, or create a separate public data-only repository.
- [x] Domain and one contact alias on it (never a personal address); add the alias to
      `CONTRIBUTING.md` and `CODE_OF_CONDUCT.md` and remove their draft notes.
- [ ] Confirm the support promise in `CONTRIBUTING.md` (weekly triage, reply within 7 days).
- [ ] Landing page host.
- [ ] Go-live of the corrections form (needs a `report` candidate source, verified like any
      other candidate, and a privacy note on the form).
- [ ] Announcement channels.

Then:

- [ ] Rebuild core and re-run the export with the final version (`--version 2027.01` or as decided); re-check the
      manifest.
- [ ] Create the GitHub release on the public repository with the three files, the data card
      and the changelog.
- [ ] Mint the Zenodo DOI from the release; add "how to cite" to the README and landing page.
- [ ] Publish the landing page; announce.

## Every release after v1

- [ ] Quarterly: re-verify all websites (link rot) and re-crawl essentials before exporting.
- [ ] Export, check the manifest, update the data card and changelog, release, DOI.
- [ ] Corrections triaged weekly; accepted ones land in the next release.
- [ ] Watch job-failure alerts; D1 backups run daily (`gap-map-backup.yml`).
- [ ] Tell funders plainly: the bus factor is 1 (the maintainer, with AI assistance).
