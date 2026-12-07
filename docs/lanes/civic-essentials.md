# Lane B brief — civic essentials

You are starting lane B of Goal 1 (read `docs/lanes.md` first, then `CLAUDE.md`, `AGENTS.md`,
`.claude/rules/`). Lane A keeps finding governments' websites; you build on the ones found.

## Goal

For every active government with a found website, record **where each civic essential lives**,
with provenance: the URL of the page (on the government's site, or a vendor portal linked from
it) that serves that category, the evidence for it, and when it was checked. The categories
are the keys of `VENDOR_FINGERPRINTS` (`core/src/vendors.ts`): `meetings`, `budget_finance`,
`ordinances_code`, `elections`, `permits_licensing`, `public_records`, `notices_news`. Like
websites, a category can also be confirmed absent (many townships publish no budget online).
Milestones mirror Goal 1's (25 → 50 → … → 100%), by count and by population, per category.

## What you start with

- ~25,000 governments with a verified website (contract in `docs/lanes.md`).
- `core/src/vendors.ts`: vendor URL fingerprints per category (Legistar, CivicClerk, Granicus,
  Municode, eCode360, …) — one detection can place a category for many governments at once.
- `core/src/html.ts` (link extraction, `matchVendor`), `core/src/sitemap-scan.ts` (sitemaps,
  ~45% of sites have one), `packages/robots` (crawl etiquette), the R2 evidence pattern in
  `core/src/website-verify.ts`, the flow-runs log (`core/src/flow-runs.ts`).
- Lessons from lane A (ops-admin and website-research skills): calibrate on a hand-checked
  sample before scaling; a stronger model spot-checks every batch; store sources raw first;
  re-check old verdicts on a schedule; never trust a page you could not read (proxy errors,
  captchas, off-site redirects — `cleanLandingUrl`, `staysOnSite`, `network:proxy_error`).

## How to begin

1. **Pilot, before any schema.** Take ~50 governments across types, sizes and states (include
   CivicPlus, Granicus, WordPress and county-hosted township pages). For each, find by hand
   (fetch + read, the `gapmap_fetch_url` MCP tool when the container cannot reach a site)
   where each category lives or that it is absent. Record what signals would have found it:
   vendor link on the homepage, nav label ("Agendas & Minutes"), sitemap path, a county or
   state page. That sample is your ground truth and test fixture.
2. **Design from the pilot.** Propose the tables (migration 0006) — likely one row per
   (government, website_candidate_id, category) with url, method, evidence key, verdict,
   checked_at; plus absences — and **ask the user before applying it** (CLAUDE.md).
3. **Automate the cheap layers first, measured against the pilot:** vendor links on the
   homepage and one level down; nav-label matching; sitemap paths. Report recall and
   precision per category before scaling; scale state by state with spot-checks.
4. **Research agents for the rest** (Haiku is validated for web research with a
   stronger-model spot-check; see the website-research skill), recorded through an api route
   that stores the request raw like `research.mjs propose`.
5. **Write the `civic-essentials` skill** alongside the code (golden-path rule) and keep your
   handoff section in `docs/lanes.md` current.

## Constraints

- Never write lane A's tables; report suspected wrong websites as an open request.
- Every fact traces to a stored source (R2 + `source_snapshots`, or evidence keyed in R2).
- Crawl politely: robots.txt, a per-host delay, our real User-Agent (never spoof one to get past
  a block — a blocked site is recorded as blocked).
- No D1 migration without the user's approval; no real resource ids in git; no model ids in
  commits; PRs merged only on green CI (see `.claude/rules/deploy-and-provision.md`).
- The admin key is a proxy network secret (ops-admin skill, "Admin keys"); if admin calls get
  401, work on the pilot and code, and say so.

## First report to the user

The pilot's findings (how many categories found per government, which signals worked, vendor
share per category), the proposed schema, and the plan to scale — then wait for the migration
approval.
