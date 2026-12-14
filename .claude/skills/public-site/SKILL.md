# Skill: Public Site

Public site author. ALWAYS invoke this skill when changing the public site (`workers/site`), the public read routes (`workers/api/src/routes/public.ts`) or their logic (`core/src/public-site.ts`, `core/src/zip.ts`). Do not add a section, route or export column without this checklist — use this skill first so every public value keeps its source, its empty-state text and its privacy rule.

## Rules (Desk ruling odw-public-site-2026-12-14)

- Read-only, no key, every route rate-limited (`middleware/public-limit.ts`) and bounded (search ≤ 20 rows, one government per export).
- Search needs 3+ characters, is fuzzy, and lists governments with no website. It reads the name-token table `government_name_tokens` (migration 0032: one row per name word, kept in step by triggers, looked up as prefix ranges on the primary key) and falls back to a trigram scan for typos or when the table is missing. It is a plain table on purpose: an FTS5 virtual table would break D1 export/import and so the daily backup.
- Rate limits are Cloudflare Rate Limiting bindings (`[[ratelimits]]` in the api wrangler.toml, per location, approximate), with the in-isolate limiter as fallback.
- `GET /v1/coverage` feeds the home page line; it is cached in memory for 15 minutes.
- The site is served at opendataworks.org (custom domain, workers.dev off) and deploys after the api (`deploy-site` job in deploy.yml).
- Every section carries `source` and `source_date`; an empty section says what was checked (`checked`), never a bare blank.
- Meetings: last 5 plus the total and a link to all; far-future dates and same date+body duplicates are dropped at read time.
- Officials: office titles only, never names, until a privacy ruling. No email addresses anywhere.
- Single export downloads at once: one CSV per section plus `government.json`, zipped. Bulk export and email are not built.
- The site worker forwards only the four allow-listed paths (`PUBLIC_API_PATHS`) and never binds D1.

## Adding a section

1. Add its id to `SECTION_IDS` and its query to the batch in `governmentProfile` (latest snapshot only; join `source_snapshots` for the date).
2. Give it an empty-state `checked` sentence.
3. Cover it in `core/src/__tests__/public-site.test.ts` (data case and empty case; the export test enumerates `SECTION_IDS`).
4. Add its labels to `LABELS` in `workers/site/public/app.js` if a column name is not self-explanatory.
5. Run it: serve the API on a seeded SQLite D1 (`migratedD1` + `seedGovernments`) with the static files in front, and screenshot the page. Tests never exercise `app.js`; the first run of this site showed `[object HTMLDivElement]` that no test caught.
