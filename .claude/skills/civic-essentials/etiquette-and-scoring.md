# Crawl etiquette in full, and which link wins

Part of the civic-essentials skill. The layer rule and the etiquette rules in `SKILL.md` apply here too. A name this page does not explain is in the table there.

## Crawl etiquette (never relaxed)

- Our real User-Agent (`USER_AGENT` in `core/src/polite-get.ts`, one for all readers). Never another one.
- robots.txt: our token's group, else `*`; wildcards; Crawl-delay honoured, ≥ 2 s per host.
  A Revize site's robots.txt allows search engines only — record `blocked_robots`.
- Crawl and verify also keep ≥ 2 s between requests to one **server**, which many small sites can
  share (`paceByServer`, `scripts/lib/polite.mjs`), and read one of its sites at a time. In a crawl,
  once two of its sites refuse us the rest are not asked and stay queued.
- A robots.txt Crawl-delay above 30 s (`MAX_CRAWL_DELAY_MS`) asks crawlers to go slower than any run
  can honour: the site is not crawled and is recorded `blocked_robots`. Each site also has a
  wall-clock budget (`--site-deadline`, 120 s): when it runs out the pages read so far are reported
  as `partial` (no absences), or `unreachable` if the home page never came. Verification has the
  same cap per host (`--host-deadline`, 300 s; the rest stay pending). Both scripts post every 5
  (crawl) or 25 (verify) finished items, so killing a run loses at most one unposted batch. The printed totals line adds
  `failedAttempts` (api attempts that failed and were retried; each logs one `label: attempt n/4 failed:
<status and message>` line to stderr) and `failedBatches` (batches given up on; exit code 1).
- Every network wait is bounded by a hard deadline on a normal timer (`withDeadline`,
  `scripts/lib/retry.mjs`): a promise that never settles, with nothing else alive, ends Node with
  exit 13 ("unsettled top-level await") and loses the pass's totals. Seen once in 17 crawl passes
  (the fetch's own abort timer is unref'd, so it cannot keep the process alive). A script that ends
  abnormally prints `exit N at stage "…" (k/n sites), failed api attempts so far: m`; the wave
  driver reruns a pass once on exit 13.
- Never match site-supplied text with a regex built from it. robots.txt rules go through
  `robotsAllowsPath` (core `robots-match.ts`, linear time): a weather.weatherbug.com rule of 88 `*`
  compiled to `.*.*…` froze verify for hours on the 598 locations left pending in Nov 2026.
- Node's built-in fetch ignores `HTTPS_PROXY` unless `NODE_USE_ENV_PROXY=1` is set at startup (a 503
  for every site and api call behind an egress proxy). `scripts/lib/polite.mjs` re-runs the script
  once with the flag when a proxy is configured and the flag is not, so no one has to remember it.
- At most `MAX_CRAWL_PAGES` (8) pages per site per crawl: the homepage and hub pages
  (Government, Departments, Clerk, …) one click down, plus ≤ 4 sitemap files and, only when the
  budget is still unnamed, `MAX_PROBE_PAGES` (3) probes of `PROBE_PATHS`. The pilot saw
  sites 403 us after a burst.
- A bot wall (401/403/429, Akamai/Cloudflare/Incapsula challenge) is `blocked_waf`; stop
  asking that site. Never route around it (no other UA, proxy, cache or archive). Those sites
  go to research, which reads search results only.
- No answer (a timeout, a reset, DNS, the egress proxy's own 503) is not the site's answer. Crawl:
  the site is recorded as an `unreachable` crawl (no absences) and comes back through
  `--retry-partial`, three tries in all. Verify: each no-answer fetch is logged as an attempt
  (flow `essentials_verify`, status `no_answer`) and the location stays pending, sorted after every
  fresh one; the third attempt makes it `unreadable` (`no_answer`). If more than 80% of a pass (at
  least 10 items) gets no answer, both scripts treat it as an outage (proxy, network, api): they
  report nothing and warn, so a bad hour cannot use up anyone's tries.
- A government whose website is a page on another government's site (a county page for a
  township) is crawled as that page only: the host's other pages belong to the host
  (`crawlScope`).

## Which link wins (`linkPenalty`, `essentials-detect.ts`)

The detector proposes one location per category; a link loses points when it is more likely a
narrower page than the category's own: an item URL (PDF, `?aid=`), a post inside a news section
(`/news/<slug>`), a year in its label or last segment ("2027 Budgets"), one permit among many
("Burn Permit"), a code vendor's chapter (`ecode360.com/<digits>`) or common documents, and, for
elections, a state portal (`michigan.gov`, `pavoterservices.pa.gov`) when the site is not a
state's own. The state portal still wins when it is all there is. Graded on the production audit:
`__tests__/fixtures/essentials-audit.json` (every "best" location must keep a zero penalty).
Pilot after the penalties: recall 0.612 / precision 0.607 (floors 0.60 / 0.60). After the
weak-category vocabulary (2026-11-25): 0.651 / 0.630 (floors 0.65 / 0.62, a floor per category);
state voter portals named `vote<state>.gov` are penalised too, and a part of the code (the zoning
title alone, one topic's ordinance, a hearing notice) or a records page about FOIA officers or fees
loses a little to the whole. Round 2 (2026-11-26): a link verification always rejects (BS&A Online, a
vendor's bare homepage; `vendorStanding`) is never proposed; planning/zoning boards and zoning maps are
not permits; a committee's page and the treasurer's office lose to the finance or budget page. Pilot
0.660 / 0.639 (floors 0.66 / 0.635, budget 0.55).
