---
name: civic-essentials
description: Civic-essentials mapper (lane B, layer 2). ALWAYS invoke this skill when finding where a government's meetings, budget, ordinances, elections, permits, public records or notices live on its website, when crawling found websites for them, or when reporting essentials coverage. Do not crawl ad hoc, write essential_* rows with SQL, or treat a detector guess as a fact — use this skill first so every location traces to a stored page and passes verification.
---

# Skill: Civic essentials (where each category lives)

Layer 2 of Goal 1. For every government with a found website (layer 1), record the page that
serves each category in `ESSENTIAL_CATEGORIES` (`core/src/essentials-detect.ts`), or that it
is absent. Pilot and measured accuracy: `docs/lanes/civic-essentials-pilot.md`.

## The layer rule (user, 2026-10-14)

Lane B is the only writer of `essential_crawls`, `essential_locations`, `essential_absences`
and `government_essentials` (migration 0006). It reads layer 1 (the current website and its
`website_candidate_id`) and never writes it. Every row carries `government_id` and
`website_candidate_id`; when lane A changes a website, the old rows go stale by construction
and the government re-enters the crawl queue (see "When lane A withdraws or replaces a website"). A website that looks wrong is reported to lane A
(`docs/lanes.md`, "Open requests"), never edited.

## Open only the page you need

This guide is short on purpose. Read the one page for the job, and grep it before reading it whole
(`grep -n "<name>" .claude/skills/civic-essentials/*.md` finds any rule by its name).
Add a new rule to its page, never here, unless every job needs it.

| Job                                                                                             | Page                       |
| ----------------------------------------------------------------------------------------------- | -------------------------- |
| Verify locations; why one was confirmed or rejected; guards                                     | `verification.md`          |
| Crawl, waves, the cron drain, re-crawl, a moved or replaced website, redetect, county elections | `crawl-runs.md`            |
| Change a fetcher, the detector or its penalties                                                 | `etiquette-and-scoring.md` |
| "Not found after a standard check"; prove an absence (Research)                                 | `research.md`              |
| Load or reload meetings, run marker, held meetings, platform quirks, platform moves, Discovery  | `meetings-load.md`         |
| Meetings read from own websites, labelled rows, link rechecks, document-text and hand checks    | `meetings-own-pages.md`    |
| Agenda items: load, AgendaCenter PDFs, what is kept, files, topics, cross-check                 | `agenda-items.md`          |
| Outcomes, votes, roll calls, officials, reshape after a parser fix, daily re-read               | `agenda-votes.md`          |

## Rules that hold on every page

Short form; `etiquette-and-scoring.md` has the full text, and is required reading before any change
to code that fetches.

- Our real User-Agent only. robots.txt first, its Crawl-delay honoured, at least 2 s per host and server.
- A wall or a refusal (401/403/429, a challenge) ends the asking: no other agent, proxy, cache or archive.
- No answer (timeout, DNS, our proxy's 503) is not the site's answer and never an absence.
- One long run at a time (the run marker, exit 3).

## The flow

```
node projects/gap-map/scripts/essentials-crawl.mjs [--state OH] [--limit 50]
   → GET  /admin/essentials/queue   (found websites not crawled for their current candidate,
                                     most populous first; --retry-partial: sites whose crawls were
                                     all partial/unreachable, up to 3 tries; --random: a sample)
   → crawl each site politely (below)
   → POST /admin/essentials/crawls  (≤ MAX_CRAWL_REPORTS reports per request)
```

The api stores every page raw in R2 `civic-sources` under
`essentials/<government>/<candidate>/<crawled_at>/<sha>.html`, logs an `essential_crawls`
row and a `flow_runs` row (flow `essentials_crawl`, status = site access), and runs
`detectCrawl`: the best guess per category becomes an `essential_locations` row with
verdict `pending`; on a fully read site (`ok`) a category with no guess gets a `crawl`
absence (but a crawl that found nothing at all, e.g. a scripted site, records none). `government_essentials` is re-derived (`refreshEssentials`): only a **confirmed**
location makes a category `found`; a crawl absence alone is `none_found`; `confirmed_none`
needs a research absence plus another publisher, with no proposed page still pending or
unreadable (`LIVE_LOCATION_VERDICTS`). See "Research" below.

Dry run without the admin key: `--sites file.tsv --out crawl.json` (id, candidate, url per
line); nothing is posted.

## Reporting (the layer 2 scoreboard)

Without D1: `node projects/gap-map/scripts/essentials-status.mjs [--by state] [--json]` (admin key
only; `GET /admin/essentials/status`). Per category, over the governments with a found website: how
many are `found` (a confirmed location) by count and by population, and why the others are not
yet: `pending` (awaiting verification), `unreadable`, `rejected`, `blocked` (bot wall or
robots.txt, recorded), `not_crawled`, `none_found` (crawled, nothing proposed), `unresolved`
(partial or unreachable crawl), `confirmed_none` (the crawl and research both say there is none),
`not_found` (the standard check ran in full and found nothing that holds up). Also the
crawls by site access and the locations by verdict. With D1: the ops queries below.

`node projects/gap-map/ops/render.mjs <name>` prints the SQL to run with the D1 tool:
`essentials-coverage` (per category: found, % and population-weighted %, confirmed_none,
none_found, unresolved, over governments with a found website), `essentials-by-state`
(websites, crawled, average categories found) and `essentials-pipeline` (sites awaiting a first
crawl, crawls by site access, locations by verdict, why verification ruled as it did) and
`essentials-research` (what research can settle, per category). Rows keyed to
a website lane A has since changed count as unresolved. A test runs all three on the real migrations
and checks the category list against `ESSENTIAL_CATEGORIES`. Milestones (25 → 50 → … → 100%) read
`found_pct` and `found_pop_pct`.

## What not to do

- Do not mark a location confirmed from the detector: it measured recall 0.61 / precision
  0.66 on the pilot. Verification (fetch the target, check its content) confirms it.
- Do not read "rejected" as "the category is absent": it rejects one proposed page only.
- Do not record an absence from a blocked or partial crawl.
- Do not treat a crawl absence as proof, or record a research "none" without searching the site:
  `confirmed_none` is a claim the directory publishes.
- Do not change detector rules without running `essentials-pilot.test.ts`; raise its floor
  when accuracy improves, never lower it to make a change pass.
