# Skill: Public Site

Public site author. ALWAYS invoke this skill when changing the public site (`workers/site`), the public read routes (`workers/api/src/routes/public.ts`) or their logic (`core/src/public-site.ts`, `core/src/zip.ts`). Do not add a section, route or export column without this checklist — use this skill first so every public value keeps its source, its empty-state text and its privacy rule.

## Rules (Desk ruling odw-public-site-2026-12-14)

- Read-only, no key, every route rate-limited (`middleware/public-limit.ts`) and bounded (search ≤ 20 rows, one government per export).
- Search needs 3+ characters, is fuzzy, and lists governments with no website. It reads the name-token table `government_name_tokens` (migration 0032: one row per name word, kept in step by triggers, looked up as prefix ranges on the primary key) and falls back to a trigram scan for typos or when the table is missing. It is a plain table on purpose: an FTS5 virtual table would break D1 export/import and so the daily backup.
- Rate limits are Cloudflare Rate Limiting bindings (`[[ratelimits]]` in the api wrangler.toml, per location, approximate), with the in-isolate limiter as fallback.
- `GET /v1/coverage` feeds the home page line; it is cached in memory for an hour per isolate (`COVERAGE_CACHE_MS`; the counts read ~490,000 rows).
- The site is served at opendataworks.org (custom domain, workers.dev off) and deploys after the api (`deploy-site` job in deploy.yml).
- Every section carries `source` and `source_date`; an empty section says what was checked (`checked`), never a bare blank. Say what we do not know ("we have not linked a water system"), never a claim about the government ("it has none"). A missing amount is null and shows as "Not listed", never $0; a Census survey year is never called the fiscal year.
- Meetings: by board (`bodies`, names merged by `meetingBodyKey` in `core/src/meetings-summary.ts`), per source (`sources`: we hold N, read date, boards it went quiet on), a quiet-board warning (`quiet`: nothing in `QUIET_DAYS` while another board or source is current) and what is scheduled (`upcoming`); the full list is our own page `/g/<id>/meetings` (`GET /v1/governments/:id/meetings`: held meetings by board, newest first, only the next `UPCOMING_SHOWN` upcoming). The meetings shown first are held ones, never year-ahead placeholders. Far-future dates and same date+body duplicates are dropped at read time. "Lists N" (a platform's own count) is not shown: no loader stores one yet.
- "What we have, and from where" (`topics` on the profile, `profileTopics`) is derived from the sections, never typed: Read (we copied records), Linked only (a located page we have not read), Not found yet. Each section carries `holding` and, where a reader could mistake it, `not_from` (`SECTION_NOT_FROM`: Finance is the Census survey, not the budget).
- "The numbers" (`numbers` on the profile, `core/src/numbers.ts`, drawn by `public/numbers.js`): one card per dataset with one plain sentence, its period, its source file, a basis tag (`NUMBER_BASIS`) and cautions, then "Not here, and why". `NUMBER_DATASETS` is the registry: one entry holds the queries, the api section and the card. Cards keep the old section addresses (`#s-finance`, ...). Never show a missing amount as 0 or an unreported 0 as reported, and give the period the figures cover, not the survey or download date. A new EPA water file is refused until `EPA_WATER_AS_OF` (`core/src/epa-water.ts`) has its quarter; the refusal prints the line to add.
- Reports: every section, the top of the page and the meetings list have a Report button (`public/report.js`, kinds and sections from `core/src/reports.ts`, a site test checks they match). Reporter notes and links are never shown; the town page's Reports block and `/reports` show kind, section, status, response times and our `public_note`. Triage is in the ops-admin skill, "Reports".
- Officials: office titles only, never names, until a privacy ruling. No email addresses anywhere.
- Single export downloads at once: one CSV per section plus `government.json`, zipped. Bulk export and email are not built.
- The site worker forwards only the allow-listed paths (`PUBLIC_API_PATHS`: search, coverage, dictionary, one government, its export, its meetings, explore, reports; POST only to `POST_PATHS`) and never binds D1. It also serves the app shell for `/g/<id>`, `/g/<id>/meetings` and `/reports`; any other unknown path gets the real 404 page (`404.html`).
- Topic trackers (`/topics`) have their own skill, `topic-pages`: only topics with a passing check on their current file are served; `/sitemap.xml` passes through the worker to add them.
- Content pages (About, Data, Contact, Terms, Privacy, Accessibility) are static HTML in `workers/site/public`, with the header, footer and contact link added by `layout.js`/`pages.js`. The contact address is joined in JavaScript and must never appear literally in the source (a site test scans for it). Edit "Last updated" on Terms and Privacy when their text changes, and add a new page to `sitemap.xml` and the site test's page list.
- The Data page's routes, limits and field dictionary come from `GET /v1/dictionary` (`publicRouteDocs()` and `SECTION_DOCS` in core). Add a route or a section column there; a core test fails when `SECTION_DOCS` drifts from what the profile emits. "Bulk download" stays "Coming soon" until the principal specifies it.

## Adding a number dataset

1. As a draft: add its section id to `DRAFT_SECTION_IDS` and one entry to `NUMBER_DRAFTS` (queries, section, card), its holding and `not_from` words (`profile-section.ts`), and one entry to `NUMBER_CHECKS` (`core/src/numbers-check.ts`: which kinds of government to draw, what to ask, the publisher's rules). A draft is read only by `/admin/numbers-check`; the page and the public api never show it. Test the card with real edge rows (zero, missing, estimated) in `numbers.test.ts`.
2. Merge and deploy, then run the blind check (`scripts/numbers-check.mjs`; accuracy-check skill, "The numbers") and commit its record as `docs/audits/numbers-<name>/sample.json`.
3. To publish: move the id to `SECTION_IDS` and the entry to `NUMBER_DATASETS`, add its columns to `SECTION_DOCS` and its label to `REPORT_SECTIONS` and `report.js`. A test refuses a public dataset with no passing record. The page needs no change.

## Adding a section

1. Add its id to `SECTION_IDS` and its query to the batch in `governmentProfile` (latest snapshot only; join `source_snapshots` for the date).
2. Give it an empty-state `checked` sentence.
3. Cover it in `core/src/__tests__/public-site.test.ts` (data case and empty case; the export test enumerates `SECTION_IDS`).
4. Give it a `case` in `sectionBody` in `workers/site/public/app.js` (a site test checks).
5. Run it: serve the API on a seeded SQLite D1 (`migratedD1` + `seedGovernments`) with the static files in front, and screenshot the page. Tests never exercise `app.js`; the first run of this site showed `[object HTMLDivElement]` that no test caught.
