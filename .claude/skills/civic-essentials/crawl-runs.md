# Crawl and verify runs: cron, waves, re-crawls, moved websites

Part of the civic-essentials skill. The layer rule and the etiquette rules in `SKILL.md` apply here too. A name this page does not explain is in the table there.

## The cron drain (no agent loop)

The api worker's cron also verifies layer 2 locations (`verifyEssentialsBatch`,
`core/src/essentials-verify-job.ts`; chief's ruling `odw-maintenance-cap-10pct`): on every odd minute
`ESSENTIALS_VERIFY_BATCH` pending locations (wrangler.toml `[vars]`; `"0"` or unset pauses it; at
most 40), one per host, so ticks a minute apart keep every host's delay. Sites on one server (a /24 range,
`tickServers`, `core/src/server-lookup.ts`) take turns, 2 s apart, in the website job too; sites whose
look-up fails share one such turn (`serverLookupsFailed` in the tick's log). Same etiquette and the same
`recordVerifications` path as `essentials-verify.mjs` (flow `essentials_verify`, method `cron`):
honest User-Agent, robots.txt of every host a redirect leads to (`PoliteGetter`) with Crawl-delay (≤ 30 s waited before the page; over 30 s is `blocked_robots`; a Cloudflare 52x page is no answer, so an incident trips the outage guard; the homepage and tenant-probe checks are skipped when the delay is over 6 s), 60 s per location, aborted at its end, a 3 MB cap per page and no body read for a document, walls
recorded and never worked around, no answer an attempt (three make it unreadable), a tick where
over 80% (and ≥ 10) got no answer reports nothing, the tenant probe and the homepage-echo check.
It never renders: a budget page a guard would reject on its HTML is left pending, logged
`render_held` once, and the cron leaves it alone until `essentials-verify.mjs` (which has a
browser) judges it. Logs `essentials verify tick` (`checked`, `confirmed`, `rejected`,
`unreadable`, `held`, `noAnswer`, `blockedByRobots`, `robotsUnreachable`: robots.txt gave a server
error, so no page was asked for) in Workers Logs. Requeue in chunks of a few thousand, not all at
once: the queue sorts every pending row.

## The cron refills its own queue (no feeder agent)

`ESSENTIALS_AUTO_REQUEUE` (api `wrangler.toml` `[vars]`, now `"100"`; `"0"` pauses it, unset is off, max 100 per tick) lets
the api cron send pre-guard confirmed locations back to `pending` (`autoRequeueEssentials`,
`core/src/essentials-auto-requeue.ts`). On minute :x4 of every ten (that minute's website job is
skipped, as for the stale sweep), when fewer than `AUTO_REQUEUE_THRESHOLD` (200) locations are
pending (the ones the cron could serve: current website, active government, not render-held), it
takes the next rows of the cohorts in order and requeues them through `requeueLocations`, the code
of `essentials-requeue.mjs` (flow `essentials_requeue`, method = the reason). Cohorts: notices
(ops 27, `notices-guards-2026-12`), permits (ops 26, `permits-guards-2026-12`), budget (ops 29,
confirmed before 2026-12-02, `budget-guards-2026-12`), strict (ops 28, elections, meetings, ordinances and records
confirmed before 2026-12-16, `strict-guards-2026-12`), with News Flash listings (ops 31,
`newsflash-2026-12`) drained before strict. A cohort row on a host that blocks the Worker
(CivicClerk, Legistar: `WORKER_BLOCKED_HOST_RE`) is logged `skipped_worker_blocked` and never
sent to the cron, nor to a session: a refusal is final for every reader (`core/src/site-refusals.ts`). A location already requeued under the cohort's
reason, by hand or by the cron, is not listed again; an address verification refuses is logged
`skipped_refused` under the same reason and left alone. A cohort found empty is not read again for
`COHORT_RECHECK_HOURS` (24; flow `essentials_requeue_cohort`): each read costs the whole category. It logs `essentials auto-requeue tick`
(`pending`, `requeued`, `skippedRefused`, `cohorts`, `exhausted`). The cohort SQL is a verbatim copy
of the ops queries (a test compares them): to add a cohort (e.g. a new rule's ops query), add its
file and a `REQUEUE_COHORTS` entry, never a second copy by hand. Turn it on by setting the var to
e.g. `"100"` in a PR (CI deploys); `"0"` stops it, and `exhausted: true` in the log means every
cohort is done.

## When a website moves to a new domain

`core/src/website-moves.ts`, on the api cron once an hour at :08 (`WEBSITE_MOVES` in `wrangler.toml`,
now `"20"` governments per run; `"0"` pauses it). No step writes a website or a verdict.

1. **Seen early.** A civic page on the website's own host, or its AgendaCenter
   (`redirected_off_tenant`), that answers from another host is logged `website_forwarded`. The job
   re-checks that website once (`website_forward_recheck`; again only after 30 days), through the
   usual verifier with the day's cap on withdrawals. A site that refused us is not asked.
2. **Followed through.** A check that accepts the current website on another host logs
   `website_moved`; the job proposes the same paths on the new host for every confirmed link on the
   old one, `pending`, `source_ref` `website_move:<move>:<location>`, and logs
   `website_move_followed`. Once a page is confirmed there, it is the one shown.
3. **Meetings.** When the new AgendaCenter link is confirmed, the existing `meeting_sources` row takes
   the new address (`meeting_source_moved`), so no meeting or document is listed twice. Never add a
   second AgendaCenter source by hand for a website that moved. A new site may number its agendas
   anew: a listed number that a stored meeting of the old address has, with another date, is stored
   as `<number>@<host>` and the old meeting stays as it was (`renumbered` in the `meetings_load` run).
   Two limits, accepted by the chief on 2026-12-25: a meeting whose date the site changed between our
   last load and the move is stored twice, once per date (the reload's summary names it, "may show
   twice after the site moved"); and a reused number that falls on the old meeting's own date still
   updates the old row.

**A `.gov` beside an older address** (`core/src/gov-switch.ts`). Never switch one with SQL.

1. `node projects/gap-map/scripts/gov-switches.mjs --out FILE` judges every pair from its two stored
   front pages and changes nothing. Only `same_site` is a switch: 70% of the text and 70% of the links
   in common, and a `.gov` page that does not call the old address its own. Two pages read months
   apart differ by their news: re-check both candidates (`POST /admin/websites/verify`) before
   reading `different_site` as a second site.
2. A person looks at the list. Then `--apply ids.txt` switches those `.gov` candidates; the api judges
   each again. The links, absences and meeting sources move along under their own ids, and a
   `website_moved` row hands the rest to the hourly job: same AgendaCenter source, new address.
3. `--undo governments.txt` puts the last switch back (`website_gov_switch` in `flow_runs`).

Limit: when the verifier itself replaces a website by a better-named candidate (`websiteRank`), nobody
compared the two sites (the old one can be the county's), so nothing moves: the new site is crawled as
usual and its AgendaCenter is added as a second source. Check for a pair before loading it.

A move onto a hosting vendor's own address (`isVendorHost`) is never followed. For a website that
moved before 2026-12-24: `POST /admin/websites/moves {government_ids}` logs the move from the checks
on record, and the job does the rest.

## Validation run (the lead runs the admin calls)

From a checkout of `main` in a session whose environment injects the admin key (ops-admin skill,
"Admin keys"; scripts use the placeholder `proxy-injected`, and the api url in
`~/.config/gap-map/api_url`, ops-admin "Status at a glance"):

```
pnpm install --frozen-lockfile && pnpm turbo build --filter=@gap-map/core
node projects/gap-map/scripts/essentials-crawl.mjs --random --limit 50   # prints {crawls,stale,locations,absences}
node projects/gap-map/scripts/essentials-verify.mjs --limit 200          # run twice (≤ 350 pending locations)
node projects/gap-map/scripts/essentials-verify.mjs --limit 200          # prints {checked,skipped,confirmed,rejected,unreadable}
```

`--random` draws a representative sample (the default order is most populous first, which is
mostly large WAF-protected sites). Nothing needs committing back: lane B reads the results from D1
(`essential_crawls`, `essential_locations`, `flow_runs`) and the pages from R2. The run is polite
by construction (6 hosts in parallel, ≥ 2 s per host, ≤ 8 pages + 3 probes per site); rerunning it is
harmless: crawled sites leave the queue, judged locations leave the verify queue.

What one crawl reads (round 2 audit, Nov 2026): the homepage; its frames (`framedPages`: a
frameset, an own-host menu iframe, or the iframe of a shell page that moved to another host — that
host's own robots.txt is honoured); up to 7 hub pages labelled Government, Departments, Clerk… from
the homepage and its frames; and up to 4 sitemaps (robots-listed, else or after a dead listing
`/sitemap.xml`; an index's children pages first, then posts; CDATA locs read); then, when none of
that named the budget, up to 3 probes of its usual addresses (`PROBE_PATHS`: `/budget`, `/finance`,
`/transparency` under the website's prefix, robots honoured). A probe that answers 200 on an address
that still names the category, and is not the homepage again (`isHomepageEcho`), is the budget's
guess (`url_path`, found on itself). A page over 300 KB is
compacted, not sliced: script, style and SVG bodies are emptied and attribute-bulk tags slimmed
(`compactHtml`). A JavaScript-only menu (React/Vue shell, GovStax) needs a headless browser and stays
out of scope.

## Crawling a website again (after a crawl-scope or crawler fix)

The crawl queue serves a website once (plus `--retry-partial` for sites it could not read), so a
fix to `crawlScope` or the crawler does not reach sites already read under the old rules. Ask for
those sites again:

```
node projects/gap-map/ops/render.mjs essentials-recrawl-scope   # ids the #181/#183 fixes changed (or your own list)
node projects/gap-map/scripts/essentials-recrawl.mjs IDS_FILE --reason <slug>
   → POST /admin/essentials/recrawl {reason, government_ids ≤ 200}   (the script batches)
node projects/gap-map/scripts/essentials-crawl.mjs --recrawl --limit 200
   → GET  /admin/essentials/queue?retry=recrawl
node projects/gap-map/scripts/essentials-wave.mjs --round-passes 0   # verify what it proposed
```

A request (`requestRecrawl`, `core/src/essentials-crawl.ts`) is for a found website already crawled
for its current candidate; each government is logged as flow `essentials_recrawl`
(`RECRAWL_STATUSES`: requested / already_requested / not_crawled / no_website), detail
`{website_candidate_id, after_crawl_id, superseded_absences}`. The site is served until a crawl
after the request reads it (anything but partial/unreachable), at most `MAX_CRAWL_TRIES` crawls
after it; when lane A changes the website the request lapses (the new website is a first crawl).
Re-sending ids whose request is still open changes nothing.

Earlier crawl absences are withdrawn at the request, never deleted: each `crawl` absence of that
website is renamed `crawl_superseded:<its id>` with `[superseded <time>: recrawl <reason>]` appended
to its note. Only `ABSENCE_PUBLISHERS` count (`refreshEssentials`), and the research and
county-elections queues read `crawl` only, so until the re-crawl reports, a category only that crawl
spoke for is `unresolved`: it leaves the research queue and a research "none" cannot pair with a
reading made under the wrong scope. They stay withdrawn when the re-crawl meets a wall or runs out
of tries: the site then holds no crawl reading, like any walled site (research reads it through
search results). `essentials-recrawl-scope` lists only sites never requested for their current
website, so re-running it after a batch never re-sends (and re-supersedes) finished sites. The re-crawl records its own guesses and absences like any
crawl; earlier locations keep their verdicts (a URL already proposed is not proposed twice).

**Links are read from the page's `<base href>`** (`pageBaseUrl`, `core/src/html.ts`, 2026-12-24). Until
then the crawler read them from the page's own folder, so on sites that declare a base (Revize) every
link of a page below the root was a 404 (`/townships/evart/new_residents/…`). Sites to crawl again: those
with a rejected `.php` location found on a page below the root. Never resolve a page's links with
`new URL(href, pageUrl)`.

A fix SQL cannot see needs its list built another way. For the page-size cut (`compactHtml`,
Nov 2026: a page over `MAX_PAGE_CHARS` used to lose every link behind a huge inline `<head>`), the
list was the zero-category crawls whose homepage, fetched again, is over 300K characters with links
past the cut. For a `crawlScope` change, compare the old and new scope of every crawled non-root
website and send those that differ.

## When lane A withdraws or replaces a website

Every reader joins `government_essentials` on the government's current found candidate, so rows of
an old website never count. The table is still made to say so, so a reader that forgets the join
cannot count a withdrawn site's `found` cells:

```
node projects/gap-map/scripts/essentials-stale.mjs --reason <slug>   # essentials-wave.mjs runs it first
   → POST /admin/essentials/stale {reason, limit ≤ 200}   (repeat while `more`; the script loops)
```

`supersedeStaleEssentials` (`core/src/essentials-crawl.ts`) sets `status = 'stale'` on every row
whose `website_candidate_id` is not the government's current found website (withdrawn, replaced,
or no website row). Never deleted, never re-keyed: the candidate and `location_id` stay as
provenance, and each government is logged as flow `essentials_stale` (`STALE_FLOW_STATUSES`),
detail `{website_candidate_id, current_candidate_id, website_status, cells, found, previous}` —
`previous` holds the statuses the rows had. A replaced website never crawled before needs nothing
more: the first-crawl queue is keyed on the new candidate, and its crawl's `refreshEssentials`
overwrites the stale rows. A current website that already has a crawl, location or absence on
record (lane A put it back, or switched back to it after another site was crawled) is never served
by that queue again, so the sweep re-derives it from what is on record and logs `restored`.
Idempotent: a second sweep changes nothing. The api cron runs it once a day (`STALE_SWEEP_UTC`,
`workers/api/src/index.ts`; reason `daily-cron`, `STALE_SWEEP_MAX_PAGES` × `STALE_SWEEP_PAGE` governments, in place of that
minute's verify tick, also while website verification is paused). Until a sweep runs, a put-back website's cells are `stale` and
count nowhere: after a lane A batch that re-accepts websites, run the script rather than wait.

## The next-best page after a rejection (redetect)

A crawl stores every page it read in R2 but records one guess per category. When verification
rejects it (a treasurer's staff page for the budget, a BS&A tax lookup), the same pages often link a
better one. `node projects/gap-map/scripts/essentials-redetect.mjs --reason <slug> [--dry-run]`
(`POST /admin/essentials/redetect`, `core/src/essentials-redetect.ts`) re-reads the crawl's stored
pages (no fetch) for every category whose proposals on the current website were all rejected, runs
the current detector, and proposes the best hit not yet proposed as `pending` (method as detected,
`source_ref` `redetect:<reason>`, `flow_runs` flow `essentials_redetect`: proposed / exhausted /
no_pages). At most `MAX_CRAWL_PROPOSALS` (3) crawl guesses per category; a hit under
`MIN_REDETECT_SCORE` (0.45: an item link, a download) is not proposed. A pair the reason found
nothing more for is not read again; use a new reason after a detector change. Sitemaps are not
stored, so sitemap-only paths are not re-proposed. Run verify after it. `--dry-run` prints the
proposals and writes nothing: run it first to size a pass.

## Elections on the county's site

In most states the county runs every election held in its towns, and a town's own site often says
nothing about elections. `node projects/gap-map/scripts/essentials-county.mjs --reason <slug>`
(`POST /admin/essentials/county-elections`, `core/src/essentials-county.ts`) proposes the county's
confirmed elections page for a municipality or township when: its own site's crawl recorded an elections
absence (read in full, nothing proposed; a blank scripted crawl records none); it has no
live elections location (pending, confirmed or unreadable); its state is not one where towns run
elections (`TOWN_RUN_ELECTION_STATES`: New England, MI, WI, and AK/DE where the state does); and the
county page is the office's own page on the county's site (`isCountyOfficePage`: not one event, one
year's results, early voting, a form or a map — a county page goes to every town in it). The proposal
is `pending`, method `county_office`, host `other_site`, score 0 (any own-site page outranks it),
`source_ref` = the county's location; `flow_runs` flow `essentials_county`. Verification judges it
like any location. Idempotent and paged; rerun after crawl and verify passes. Sized on 2026-11-25:
2,045 towns, 9.6M people, in 615 counties.

## Waves (many sites, no round trips)

`node projects/gap-map/scripts/essentials-wave.mjs [--states OH,PA,…] [--concurrency 24]
[--max-hours 1.8] [--round-passes 5] [--retry-passes 1] [--log wave.log]` works in rounds per unit:
up to 5 crawl passes (200 sites each), then verify until nothing is pending, then again; when the
crawl queue is empty, a `--retry-partial` pass and a last verify. `--round-passes 0` is verify only
(drain a backlog before crawling more). (Crawling a whole queue first left
~4 locations per site unverified for hours: block 1 crawled 3,200 sites and verified 482 locations.)
A unit is a state, or without `--states` the whole queue most populous first (the population
milestone moves fastest that way; read the per-state picture afterwards with `essentials-by-state`). Strictly sequential: crawl and verify
never overlap (both at 24 through one proxy made sites time out). Resumable, because every step
reads its work from the queue: just run it again. `--max-hours` ends the run cleanly between passes
(a background job here is capped at 2 h, hence the default 1.8); `touch essentials-wave.stop` stops it
before the next pass. It prints and logs one JSON line per pass and one `unit done` line per unit
(sums of the totals, with the reason each step ended); an error that would repeat in every unit
(missing key, api down, failed batches) stops the wave. Speed measured alone at 24: about 25 sites a
minute to crawl and 66 locations a minute to verify (about 3.6 locations a site), so roughly 95
minutes per 1,000 sites. `--dry-run` prints the commands without running anything.

Watchdog: crawl and verify beat over IPC every 10 s. A pass silent for `--stall-secs` (180) has a
blocked event loop (synchronous work, which no timeout inside the script can interrupt) and is
killed. Verify reports the locations it had in flight: the pass is rerun without them
(`--hold-ids`, nothing reported), then those suspects are probed one at a time (`--only-ids`,
concurrency 1). Alone, a stall names the stuck location exactly: it is recorded `no_answer`
(`--skip-ids`: an attempt; three make it `unreadable`) and the healthy suspects are verified as
usual. After ten reruns of a pass, or with nothing new to leave out (crawl reports nothing in
flight), the step ends as `stalled` and the wave goes on to the next unit; so does a pass killed at 90 min (`pass-timeout`). Each verify
location also has a deadline (`--location-deadline`, 120 s) and each request a timeout
(`--request-timeout`, 20 s).
