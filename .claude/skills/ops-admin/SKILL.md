# Skill: Ops Admin (the admin console, as queries)

Data operator for the government website directory. ALWAYS invoke this skill when asked how
much data we have, milestone progress, what to work on next, why a government has no website
or the wrong one, whether jobs are running, or to fix a government's record. Do not build
admin screens or hand-write ad-hoc SQL against large tables — use these tested queries, which
return small summaries.

## How to run a query

1. Render it: `node projects/gap-map/ops/render.mjs <number-or-name>` (`--list` shows all).
   Rendering expands `-- @include <name>` lines and strips comments.
2. Run the printed SQL with the Cloudflare MCP `d1_database_query` tool against the D1
   database named `civic-directory` (find its id with `d1_databases_list`). Positional
   params `?1 ?2` go in `params` as strings, in order.

## Status at a glance (no approvals needed)

`node projects/gap-map/scripts/status.mjs` prints coverage by type (count and population), the
verification queue, the last hour's and day's checks by outcome and method, and the sources on
file (`--json` for raw). It and the other scripts read the admin key from
`~/.config/gap-map/admin_secret` (or `--secret-file`); in a cloud session that file holds only the
placeholder `proxy-injected`, which the egress proxy replaces ("Admin keys"). They find the api
at `--api`, `$GAPMAP_API_URL` or `~/.config/gap-map/api_url` (first found), else exit with "api
url not found". The url is `https://gap-map-api.<subdomain>.workers.dev`; the repo does not
name the account's subdomain. In a cloud session use the `gap-map-api.….workers.dev` host listed
among the session's proxy-injected credentials, and write it once per session:
`mkdir -p ~/.config/gap-map && echo https://<that host> > ~/.config/gap-map/api_url`.
`.claude/settings.json` allows these scripts, `ops/render.mjs` and the D1 query tool, so routine
admin work runs without approval prompts. Keep the key off the command line (no `ADMIN_SECRET=`
prefix) or the allow rules will not match. The Cloudflare API `execute` tool stays
prompt-gated: it can change anything in the account, so use it only for log digging.

In a cloud container, Node's built-in `fetch` ignores the egress proxy, so a script that fetches
other sites would get the proxy's own HTTP 503 ("upstream connect error ... connection timeout")
for every site while `curl` works (verify-external logged those as `no_answer`, 2026-10-15).
`scripts/lib/admin.mjs`, which every script imports, therefore runs the script again with
`NODE_USE_ENV_PROXY=1` when `HTTPS_PROXY` is set. A script that does not import it must be run as
`NODE_USE_ENV_PROXY=1 node ...`.

## Which query answers what

| Question                                    | Query                                                                                                                                                    |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Milestone progress (count + population)     | `01-coverage`                                                                                                                                            |
| Weakest states                              | `02-coverage-by-state`                                                                                                                                   |
| Long tail by type and population            | `03-coverage-by-band`                                                                                                                                    |
| Are jobs running? What fails, per day?      | `04-throughput` (?1 days)                                                                                                                                |
| What just happened?                         | `11-recent` (?1 limit, ?2 flow or '')                                                                                                                    |
| Which source files do we have?              | `05-sources`                                                                                                                                             |
| Next governments to work                    | `06-worklist` (?1 limit, ?2 state or '')                                                                                                                 |
| Which candidate source is worth running?    | `07-candidates`                                                                                                                                          |
| Why were candidates rejected?               | `08-rejections` (?1 source or '', ?2 limit)                                                                                                              |
| Verdict reasons; verification backlog       | `12-verify-reasons`                                                                                                                                      |
| Same website in two states (one is wrong)?  | `13-website-two-states` (monthly, or after a bulk load; read each page, then audit the wrong government's candidate)                                     |
| Websites a rule would withdraw, held back?  | `14-websites-held` (?1 limit; "Withdrawal cap" below)                                                                                                    |
| Everything about one government             | `10-find-unit` (?1 name, ?2 state) → `09-unit` (?1 id)                                                                                                   |
| The directory as CSV/JSON (read-only)       | `30-export-directory` (?1 after id, ?2 page size) → `scripts/export-directory.mjs`                                                                       |
| Release files: CSV + Parquet + manifest     | build core, then `ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/export-release.mjs --version V` (read-only; see `docs/release-checklist.md`) |
| What did visitors do (raw events, 90 days)? | `50-site-events` (?1 limit, ?2 type or '', ?3 contains or '', ?4 days)                                                                                   |
| Site visits and events per day              | `51-site-events-daily` (?1 days; raw and rolled-up days together)                                                                                        |
| What do visitors search for / not find?     | `52-site-searches` (?1 days, ?2 limit, ?3 '1' = only zero-result)                                                                                        |
| Governing body gone quiet (platform moved)? | `70-meetings-governing-stale` → `scripts/meetings-rediscover.mjs` (civic-essentials skill, "Platform moves")                                             |
| Reports waiting for triage                  | `80-reports-new` (?1 limit); open by age: `81-reports-open-by-age`; medians: `82-reports-response-times` (?1 days)                                       |

Standard status report: `01-coverage` + `07-candidates` + `04-throughput` for 7 days. Report
counts and population-weighted percentages; milestones are tracked on both.

## Definitions

- **Resolved (layer 1)** — what the coverage milestones track: `government_websites.status` is `found` (an
  accepted candidate) or `confirmed_none`. Both "no website" statuses are derived from
  `website_absences` (`core/src/website-absence.ts`), never set by hand: each row is one
  publisher saying the government has no website — a directory listing it without one
  (publisher = the directory snapshot's source), a Wikipedia infobox without one (publisher
  `directory_<st>_wikipedia`), the address probe (`address_probe`) or a research `none`
  (`research`). One publisher → `none_found` (still unresolved, still researched).
  `confirmed_none` needs no live candidate (pending, checking, inconclusive) and either a
  research `none` plus any other publisher, or a directory blank AND a probe miss AND an empty
  Wikipedia infobox — all three. A directory blank plus a probe miss alone never confirms: Eden
  Township, MI escaped both but Wikipedia listed it (2026-10-10). Third path, for states with
  no directory (user decision 2026-10-11): a strong probe miss (`address_probe_strong`) plus an
  empty infobox. "Strong" is decided by the api when the probe report is recorded — calibrated
  recall ≥ 85% over ≥ 30 known sites AND the state's Wikipedia blanks ≤ 3% stale over ≥ 30 —
  never by the script. Both probe paths also need the county-pages check
  (`directory_<st>_county_pages`, below). Hand-check 8 random confirmations per state before
  reporting them, and tell the checker what counts: the government's own site OR a page its
  county's (or state's) site devotes to it — a checker looking only for own sites passed 24/24
  confirmations that included county-page townships (2026-10-11). An accepted website always
  wins.
- A page devoted to one government on its county's or state's official site
  (montcalm.us/394/Ferris-Township, in.gov/townships/keyser17) counts as its website (user
  decision 2026-10-11). Status is re-derived on every directory load, research request and verification batch.
- `status.mjs` prints websites found and resolved; "no website: N confirmed, M one source".
- A government's website is set ONLY from an accepted `website_candidates` row.

## Fixing a record

Never `UPDATE government_websites SET website_url` by hand. Insert a candidate instead:

```sql
INSERT INTO website_candidates (government_id, url, source, source_ref, found_at)
VALUES (?, ?, 'manual', ?, datetime('now'))   -- source_ref: who/why, e.g. a session link
ON CONFLICT (government_id, url) DO NOTHING;
```

The cron picks it up within minutes. To check it now, or to re-check any candidate, call
`POST /admin/websites/verify {"candidate_ids": [<id>]}` on gap-map-api (curl from
the session, whose proxy injects the admin key — see "Admin keys"; the mcp worker's
`gapmap_fetch_url` cannot, as it is GET-only and bypasses the proxy). It records the verdict
and evidence and updates `governments` if accepted.

## Website verification (the job)

`core/src/website-verify.ts`, run by gap-map-api's cron every minute:
`WEBSITE_VERIFY_BATCH` candidates per tick (wrangler.toml `[vars]`, `"0"` pauses it). A government
the Census file just added (no `government_websites` row yet) is picked up on a tenth-minute tick. Each
candidate is fetched once (redirects, one meta-refresh hop, and alternates after a failure:
`www.` toggled when the name does not resolve; after a TLS or connection error the other scheme,
then `www.` toggled, except on a re-check of the current website). A whole homepage sent with a 404 or 500 is read as a page when a government or
contact page it links to loads too (reason `error_homepage:<status>`). A Workers
HTTP 530 is checked against public DNS: no record → dead (`network:dns`); resolves → live but
unreachable from Workers (`blocked:cf_routing`, inconclusive — fetch it from elsewhere). The page
is saved to R2 `civic-sources` at `evidence/website_candidates/<id>/<sha>.html` (keyed by
content, so an unchanged page is not stored twice), and `core/src/website-assess.ts` decides:

| Verdict        | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Next step                      |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `accepted`     | names the government (title/host/text) and shows it is a government (civic nav, .gov, "City of X", "Official"), score ≥ 0.6; or `registry_owner`: a CISA .gov domain registered to exactly this government whose server answers but blocks bots (never one we once read as parked: `formerly_parked`, inconclusive until a check reads its page); or `research_confirmed`: an `ai`/`manual` candidate (with cited evidence) whose page answers but cannot confirm itself (blocked, or our wording rules miss the name)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | sets `governments.website_url` |
| `rejected`     | parked, resold, spam, social media, chamber, never names it, `soft_404` (the site answers one generic page for any address under it), `reference_site` (Wikipedia, web archive, place-lookup pages) `state_portal_entry` (a state portal's directory page for a county), `aggregator_site` (a directory such as gacities.com) `county_host_contact_page` (a county host's contact card or officer list that never names the government, or, with `no_government_business`, a county page that names it but carries none of its business in the page's own content: no meetings, minutes, budget, ordinances, forms or permits; the host's menu, banner and footer and its tax or assessment files do not count), `association_host_contact_page` and `state_host_contact_page` (the same card on a county township association's site or a state portal), `hosted_page_names_own_site` (a page on another body's site that links the government's own website, `own_site:<url>`; that address becomes a pending `guess` candidate with `source_ref` `hosted_page:<candidate id>`, never an acceptance), `county_host_roster_page` or `peer_government_site:<id>` (a page on the site of another, non-county government `<id>`, e.g. a small city's page on its neighbour city's site; a joint site's homepage and a host carrying the government's own name are exempt) |
| `unreachable`  | DNS/connection failure or HTTP error page                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | find another candidate         |
| `inconclusive` | WAF block / challenge, empty shell, name without government evidence, a library/utility/tourism/news title, or a title naming another government, or `county_mismatch:<county>` (a same-named government's page: the page names that county, never its own), or `state_mismatch:<st>` (a same-named government of another state: its title puts the name there, or every address on the page is there and ours is never named), or `sibling_mismatch:<name>` (the page is the same-named city's, village's or, for a TOWNSHIP OF, town's, and never names the township), or `generated_lookalike` (an AI site builder's page, `generator:<name>`, whose footer credits a government web vendor that did not build it, `claims_vendor:<vendor>`; no listing or research vouches for it)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | research it (below)            |
| `checking`     | claimed by a run; `verified_at` is the claim time; reclaimed after 15m                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | —                              |

**Not a government's own site (2026-12-22 sweep).** `rejected`: `aggregator_site` also covers guides
that give every place a page (travelok.com, encyclopediaofarkansas.net, USGenWeb);
`unofficial_site` (the page says it is not the government's); `placeholder_page` also a host's or
builder's starter page; `parked_domain` also an expired registration's page. `inconclusive`:
`other_operator_site` (the copyright line names a chamber of commerce, tourism body or historical
society as owner, no line names the government, and the page carries little government business);
no listing or research vouches for it.

**How every check is recorded (so it can be repeated, not rediscovered).**

- Candidate: `source` + `source_ref` say where the URL came from (snapshot, Wikidata QID, AI
  session link); the latest check's verdict, HTTP status, landing URL (`final_url`), title,
  score, evidence page in R2, and `reasons` — why it passed or failed, ending in `via:<method>`
  (`worker` = the cron on Cloudflare, `container` = scripts/verify-external.mjs).
- `government_websites.candidate_id` says which candidate won.
- `flow_runs` (flow `website_verify`, subject = government id) keeps every attempt: `status`
  (verdict, or `no_answer` for an outside fetch that got no reply), `method` = how it was
  fetched, `failure_reason`, `note` = URL, `detail` = candidate id, source, reasons. Rows
  before 2026-10-09 have the source in `method`.
- `09-unit` shows all of it for one government.

Re-checks reuse what worked: the government's website is fetched at its `final_url`, and only
the method that verified it can withdraw it (a Worker timeout on a container-verified site is
logged as `kept:verified_via_container`). Container-verified websites leave the cron's 90-day
re-check and come back through the external queue instead; outside attempts are not repeated
for 7 days (`EXTERNAL_RETRY_DAYS`).

`website_candidates.verified_at` is public, so only a check that confirmed the website moves it. A
check that kept a website without confirming it (a timeout, a wall, robots.txt, the day's cap)
leaves the date and puts `retry_after:<time>` in `reasons`; the re-check waits for that time.
Dates moved before that rule: `POST /admin/websites/repair-dates` (a dry run without `apply: true`).

A re-check through the verifying path withdraws the website on `rejected`, `unreachable`, an
off-site landing, or an `inconclusive` page that was read (`name_not_found`,
`title_names_other_government`, `county_mismatch:…`); only an unread page (`blocked:*`,
`empty_page`, `not_html:*`) keeps it (`withdrawsWebsite`). The withdrawal is guarded in SQL on
the candidate id, not on the run's snapshot, and an accepted candidate replaces a website whose
own candidate is no longer `accepted`. Before 2026-11-26 a run that read the government before a
concurrent run re-accepted its candidate kept it through later failures: Fulton and
Richmondville NY carried Schoharie County's homepage on `inconclusive` candidates for six weeks.
Check: `SELECT count(*) FROM government_websites w JOIN website_candidates c ON c.id =
w.candidate_id WHERE w.status = 'found' AND c.verdict <> 'accepted'` should be 0.

**Withdrawal cap.** Scheduled checks (the cron, and pages posted by `verify-external.mjs`) withdraw
at most `WITHDRAWALS_PER_DAY` websites a UTC day for what a page says. Past that the website and its
accepted verdict stay, and the hold is logged (`flow_runs` flow `website_withdrawal`, subject = the
day, status `withdrawn` or `held`; the check itself says `held:withdrawal_cap`). Dead sites (no
answer, 4xx, 5xx) are neither counted nor held. `status.mjs` says it in one line, with the commonest
reason; the api logs `error_kind: withdrawal_cap`. Read that line daily while the 90-day re-check
runs. When something is held, list it with `14-websites-held`: many with one reason is a rule's
mistake, so fix the rule first. Then settle each: a
wrong site with `reject.mjs`, a right one by checking it again by id (`POST /admin/websites/verify
{candidate_ids}`). The Worker never decides a hold whose `method` is `container`: a wrong one still
goes to `reject.mjs`, a right one needs nothing and stays listed until its next 90-day re-check.
A website that now forwards to another government's website is held on the same list whatever the cap,
with the reason `peer_government_site:<id>`: a joint site is right (check it by id, and it moves).

**Promotion.** Whenever a website is withdrawn (a failed re-check, a requeue, an audit reject),
the government's best remaining accepted candidate takes over at once (`websiteRank`, oldest
on a tie). Never a copy of a page an audit rejected, a requeued page, or one the re-check read
and turned down or found dead (a homepage condemns its whole host, a deeper page only itself);
an off-site landing or an unread page condemns nothing but its own URL, so a town's new domain
can take over.
Logged as `flow_runs` status `promoted` (method `verify` or `admin`), counted as
`websitesPromoted`. Only an alternate accepted since `ALTERNATE_RULES_SINCE` (the last rule
change that can turn an accepted page down; move it forward when such a rule ships) is promoted.
With none, up to 5 older ones go back to `pending` (`requeued:promotion_recheck`, counted as
`alternatesRechecked`) and the cron checks them when the pending queue reaches them (ordered by
government id; to hurry, `POST /admin/websites/verify {candidate_ids}`). That check runs from the
Worker: a container-verified alternate that times out there joins the external checker's queue (the
government has no website), so run `verify-external.mjs` after; one that refuses the Worker does not. A candidate accepted in the same run takes
the website first even if an existing alternate ranks higher; the rival rule settles that at the
alternate's next re-check. Before 2026-11-28 nothing did this, and governments sat
unresolved beside an accepted candidate (Colfax Twp MI, Coeymans NY). Check: `SELECT count(DISTINCT
c.government_id) FROM website_candidates c LEFT JOIN government_websites w ON w.government_id =
c.government_id WHERE c.verdict = 'accepted' AND COALESCE(w.status, '') <> 'found'` should be 0;
re-verify (`POST /admin/websites/verify {candidate_ids}`) any it finds, unless the candidate is a
copy of an audit-rejected page: then audit-reject it with the same reason.

**A lost address (2026-12-24).** `lost_address` (with `lost_trace:<what>`): someone else runs the
government's old address (drug adverts, betting, a content blog) and the page offers no way to reach
a government. Turned down only when a `.gov` takes over in the same write; without one the website
stays and nothing is logged. Rule: `core/src/lost-address.ts`; count and list:
`docs/audits/lost-addresses-2026-12-24/`.

**Landing URLs.** The website recorded is where the page lives, not where a bot wall parked
us: `cleanLandingUrl` unwraps SiteGround (`/.well-known/sgcaptcha/?r=`), `/recaptcha/?next=`
and Cloudflare `/cdn-cgi/` paths and drops tracking parameters (`utm_*`, `fbclid`,
`doing_wp_cron`). A blocked page on another site than the candidate's (`off_site:<host>`) is
never accepted on its source's word, and a landing on a search engine (`search_engine`) or a
lapsed-domain marketplace (`parked_domain`) is rejected. Before 2026-10-13 neither held: 549
governments carried a captcha URL and a few a Google or domain-market page; they were repaired
by re-checking their accepted candidates (`POST /admin/websites/verify {candidate_ids}`).
Find leftovers with `government_websites.website_url LIKE '%sgcaptcha%' OR website_url LIKE '%google.com/%'`.

**Efficiency.** A verdict also applies to that government's other pending candidates for the
same site (http/https, `www.`, trailing slash; reason `same_site_as:<id>`), and pending
candidates of a government that already has a website are alternates: they stay `pending`
and are checked only if its website is withdrawn.

**A refusal is final for every reader** (principal's rule; chief, 2026-12-23). A site that answered
401, 403, 429, 451 or a challenge page to the Worker or to a session is not asked by the other, from
any network; the one it refused asks again after 30 days. `core/src/site-refusals.ts` holds the rule
and every queue applies it, so never fetch such a site by hand either. Published websites stay, with
their dates and the "blocks automated visits" wording. `POST /admin/websites/refusal-marks {apply}`
marks current websites that were read from outside after the Worker had been refused.
`node projects/gap-map/scripts/note-refusing-hosts.mjs [--apply]` notes the hosts that refused before
refusals were kept by host: one read of the check log, then small writes with a pause; safe to repeat.

**Outside Cloudflare.** Some sites time out on Cloudflare's network only. From an
agent session, `node projects/gap-map/scripts/verify-external.mjs` walks
`GET /admin/websites/external-queue` (unresolved governments' any 5xx (an origin's
500/502/504, Cloudflare's 52x/530), timeout and connection-failure candidates), fetches each page from the container and posts it to
`POST /admin/websites/external`, which applies the cron's rules and writes (reason
`via:container`). Fetches with no HTTP answer are not reported. Run it after a backlog drains.
`--ids 101,102` narrows a run to those candidate ids (ids the queue does not hold are named and
skipped).
**Weekly, in one command:** `node projects/gap-map/scripts/external-weekly.mjs` runs it on the narrow
`scope=weekly` part of the queue: governments without a website, and only their registered .gov or
an address that sent the Worker a 520/526 (at most 200 a run). Its last line is the report; it starts with
`PROBLEM` (exit 1) when someone has to look. `--count` only says how many are due.
It fetches like every lane-B script (`scripts/lib/polite.mjs`): our real User-Agent, robots.txt
read first and obeyed on every redirect hop, ≥ 2 s per host. A page robots.txt does not allow is
never fetched: it is logged `blocked_by_robots` (`disallowed`, `robots_unreachable` for a 5xx
robots.txt, `crawl_delay` past 30 s), its verdict untouched, skipped for a week. robots.txt is
always honoured (user ruling 2026-12-05): there is no override.

The Worker's check follows the same rules since 2026-12-23 (`core/src/polite-get.ts`; every page
goes through its `PoliteGetter`, never a bare `fetch`). A government's website that robots.txt
closes keeps its place and the date it was last read, gets the reason `robots:<why>`, is logged
`blocked_by_robots` and is asked again after 30 days (`ROBOTS_RETRY_DAYS`); a candidate never
decided becomes `inconclusive` and is never accepted on its source's word. A run starts no request
after 8 minutes (`RUN_BUDGET_MS`); the tick's `outOfTime` counts the rows it gave back. A rule written for any name we
use or have used (`OUR_ROBOTS_NAMES`) holds. About 1.7% of websites are closed
(`docs/audits/robots-in-worker-2026-12-23/README.md`).

The container's egress proxy answers for sites it cannot reach with its own HTTP 503
(`upstream connect error or disconnect/reset before headers`). That is no answer from the site:
the script skips it and the assessor calls it `network:proxy_error`. Before 2026-10-13 it was
read as the site blocking bots, and 328 websites were accepted on their source's word alone
(178 CISA .gov, 102 directory, 48 research; `via:container` with `http_status` 503). Most
sampled ones are live but answer our bot's User-Agent with Cloudflare 520/526 from both the
Worker and the container (monroega.com, sandiegocounty.gov); a few are down (Goodwater AL, 522).
Do not spoof a browser User-Agent to get past a block.

**Maintenance.** Every 10th minute, when nothing is pending, the cron also re-checks verdicts
past their age (`RECHECK_AFTER_DAYS`: accepted 90 days, rejected 180, unreachable and
inconclusive 30), oldest first. Never an audit's rejection or a `department_domain`. To re-run accepted candidates after a rule change or a
finding of bad evidence, send them back with
`node projects/gap-map/scripts/requeue.mjs IDS_FILE --reason <slug>` (`POST
/admin/websites/requeue`, ≤ 200 ids a call): each goes to `pending`, the website it gave is
withdrawn until a check accepts it again (another accepted candidate stands in meanwhile, see
Promotion), and each step is logged (`flow_runs` status `requeued`). Only accepted candidates
are touched. Never edit `website_url` or bulk-update
candidates with SQL.

**Audit verdicts.** When a person or a stronger model has read a stored website and found it is
not the government's (a contact card, the township's page for a village, a same-named place in
another county, a county homepage or catch-all shell), requeue is the wrong tool: the rules may
re-accept it. Record the verdict with
`node projects/gap-map/scripts/reject.mjs IDS_FILE --reason <slug>` (`POST
/admin/websites/reject`, ≤ 200 ids a call, any verdict): each goes to `rejected` with the reason
`audit:<slug>`, the website it gave is withdrawn, and each step is logged (`flow_runs` status
`audit_rejected`). No later check overturns it: it is never claimed again (not by the cron, by
`/admin/websites/verify`, or by the external checker), and a new candidate on the same site for
that government is rejected with it (`audit:same_site_as:<id>`). Other candidates of the
government are untouched, except that a withdrawn website goes to the best remaining accepted
candidate (same ranking as verification; never one on the rejected site's host), logged as
`flow_runs` status `promoted` and counted in `websitesPromoted`. With none, the government
returns to the research queue.

**A www. host that serves another site than the bare host** (Shortsville NY: www. a bakery, the
bare host the village). A plain audit condemns every spelling, so rejecting the www. candidate
would condemn the real bare host too. Fetch both spellings first (`scripts/check-fetch.mjs`); when
they really differ, add `--host-only` (`scope: "host"`): the audit, and every copy of it, condemns
only the exact host it read (reason `audit_scope:host`), and a pending candidate on the other
spelling gets its own check instead of a copied verdict. Requeue any candidate on the good host
that was accepted only as a copy of the bad one (`same_site_as:<id>`, its page title the bad
site's). A hijacked domain (the same spam at every spelling) gets the plain audit.

**Open the government pages before rejecting a chamber, tourism, shared or department site.** The
home page does not settle it. Open its city, village, county, government, council, minutes,
ordinances, notices or budget links, and reject only when no inner page carries the government's own
business (minutes, agendas, budgets, ordinances, notices, forms); names and phone numbers alone are
not business. Four rejections judged from the home page were lifted on 2026-12-22: Sugar Mountain NC
(`seesugar.com/village`, council minutes), Keosauqua IA (`keosauqua.com/council-and-boards`, council
and resolutions), Baxley GA (`baxley.org/government`, agendas and budgets) and Burkesville KY
(`cityofburkesville.org`, council meeting notices).

**Never reject a candidate to replace a raw hosting origin.** `government_websites.website_url`
is the page's final URL (`websiteUrlFor`), not the candidate's `url`. A website shown as
`ky-independence.civicplus.com` or `bisgreengovprd.wpenginepowered.com` is usually the candidate
for the real domain (cityofindependence.org, greenecountytngov.com) that landed on the vendor
origin when it was checked. Audit-rejecting it condemns the real domain: the research candidate
proposed on it is then rejected as `same_site_as` and the government is left with no website
(6 governments, 2026-11-30). Before any reject, read the candidate's own `url` and `final_url`
(`09-unit`); if the url is the government's real domain, do not reject it. Since 2026-11-30
a vendor origin (`VENDOR_ORIGIN_DOMAINS` in core `cisa-dotgov.ts`:
`*.civicplus.com`, `*.wpenginepowered.com`, `*.webflow.io`, `*.squarespace.com`, ...)
ranks below a named custom domain, and a candidate whose page lands on an origin is stored with
its own URL (`websiteUrlFor(page, candidate.url)`). A website still shown as an origin is fixed
by re-verifying (`POST /admin/websites/verify {candidate_ids}`) its accepted candidates, not by
an audit. A host missing from that list is a code change (add it, with a test).

**Lifting a wrong audit.** When an audit verdict was wrong, undo it with
`node projects/gap-map/scripts/lift-audit.mjs IDS_FILE --reason <slug> [--verify]` (`POST
/admin/websites/lift-audit`, ≤ 200 ids a call). Each listed candidate that carries an `audit:`
reason goes back to `pending` with the reason `lifted:<slug>`, and so does every candidate the
audit rejected only as its copy (`audit:same_site_as:<id>`, at any depth; left condemned, a copy
would reject the lifted site again on its next check). Each step is logged (`flow_runs` status
`audit_lifted`, `detail.was` keeps the old reasons). Websites are not touched: `--verify` checks
the lifted candidates right away and only an accepted one becomes the website; without it the
cron checks them within minutes if the government has no website. Skips say why:
`not_audit_rejected`, `unknown_candidate`, or `same_site_audit:<id>` (another, independent audit
still condemns that site for the government: lift it too, or leave both). Same id-file rule as
reject. Afterwards list the governments' `government_websites` rows and confirm each.

**Websites on a vendor origin.** `node projects/gap-map/scripts/vendor-origins.mjs [--state XX]`
(`GET /admin/websites/vendor-origins`, reads only) lists the governments whose found website is
on a hosting vendor's origin (`isVendorOriginHost`: `*.civicplus.com`, `*.wpenginepowered.com`,
…), most populous first, each with its accepted and pending candidates (`own_domain: true` when
the candidate's url is the government's own domain). `--ids` prints the accepted and pending
candidate ids, one per line: check them with `POST /admin/websites/verify {candidate_ids}` (≤ 10
a call; it checks whatever the verdict and the origin-aware ranking then stores the real
domain). Where a government has no `own_domain` candidate, propose one through the
`website-research` skill, then check it by id: the cron never checks a pending candidate of a
government that already has a website (`research.mjs propose` prints the new `candidate_ids`).
Never audit-reject a candidate to replace an origin.

Run requeue and reject only on the auditor's id file, passed as is. Never retype or merge ids
from displayed output: a preview cut mid-number turns one id into another. On 2026-10-14
`106255` shown cut as `1062` rejected Adams County CO's census candidate (adcogov.org, a
correct alias); the county's website was withdrawn until candidate 24114 was requeued. After
any reject, list the affected governments' `government_websites` rows and confirm each one
the audit meant to change, and only those.

Each check also appends a `flow_runs` row (`flow = 'website_verify'`, subject = government
id, status = verdict, failure_reason = first reason code). Tune rules from `12-verify-reasons`
and `08-rejections`; a rule change ships with a test in `core/src/__tests__/website-assess.test.ts`.

**Replay before a rule change ships.** `node projects/gap-map/scripts/website-rules-replay.mjs --dir DIR
--old OLD/projects/gap-map/core/dist/index.js [--limit N] [--hosted]` (`--hosted` adds every page that
may sit on another body's site, for a change to the hosted-page rules) judges the pages stored at each found
website's last check, and every audit-rejected page, with two builds of core, and prints one line: gained,
lost (what the next re-check would withdraw, with candidate ids), audited pages newly accepted, accepted
pages the new rules cannot read, and how many websites it could not speak for. Build this checkout first (`pnpm --filter @gap-map/core
build`); a stale or identical build is refused. It writes nothing to the
directory; DIR must be outside the repository. How to build OLD is at the top of the script. Read
every lost or newly unread id, and every audited page that comes back, before the PR; put the line in the PR.

## Website research (AI candidates)

Governments the automatic sources cannot settle are researched on the web, most populous
first: `.claude/skills/website-research/SKILL.md`. `node projects/gap-map/scripts/research.mjs
queue` lists the next ones (with every URL already tried); `research.mjs propose <file>
--session <link>` stores the results file raw as an `ai_research` snapshot, inserts `ai`
candidates (`source_ref = snapshot:<id>`; the snapshot's `source_url` is the session link) and
logs `flow_runs` (flow `website_research`: `proposed`, `duplicate`, `none_found`). Researched
governments leave the queue for 90 days. The cron verifies the candidates as usual.

## State directories (bulk candidates for small governments)

A state's own directory of its townships/towns with their websites proposes hundreds of
candidates at once (`core/src/directory.ts`). One module per directory in
`projects/gap-map/scripts/directories/<state>_<name>.mjs` (fetch + parse);
`node projects/gap-map/scripts/load-directory.mjs <state>_<name>` stores everything it fetched as
one raw snapshot (`directory_<state>_<name>`), then matches rows by state + county + name (unique
matches only) and inserts `directory` candidates (`source_ref = snapshot:<id>:<row ref>`).
`--dry-run` parses without writing. A website listed for two or more governments (a county page
shared by its townships) is skipped: it is no one's own site. A module returns rows the directory
lists without a website with `website: ""`: each records an absence. The load prints how many of
those name a government whose website is already verified — the directory's stale-blank rate; a
high rate means its blanks are weak evidence. Measured 2026-10-10: OH townships 0.6%, IN
municipalities 2.4%, MI townships 7.8%, TN 7.9%, TX 9.6%, AR 9.8%, PA 13.1%; NY towns 46% and NY
cities/villages 37% (the open-data website column is just not filled in). Rule: a directory above
~20% sets `export const blanksAreEvidence = false` in its module (both NY modules do) and its
absences are deleted (`DELETE FROM website_absences WHERE publisher = 'directory_<slug>'`, then
re-derive status for that state: the UPDATE in `core/src/website-absence.ts`).

County listings (`<st>_county_listings --listings FILE`, `scripts/directories/county_listings.mjs`):
an agent reads each county's own page listing its townships; the script stores the pages and
keeps a website only if the page links it, a blank only if the page names the township and links
township websites at all. Pilot 2026-10-10, 12 Indiana counties: 7 had a trustee page, all
contact-only (names, phones, emails; no township website on any) → nothing loadable. Indiana
county pages are not a source of website evidence; try another state before scaling. Loaded 2026-10-10: `ny_towns`
(data.ny.gov, 684 new), `wi_towns` (Wisconsin Towns Association, ~880), `mi_townships`
(Michigan Townships Association, 933), `oh_townships` (Ohio Township Association, 586),
`pa_municipalities` (PA DCED Municipal Statistics report, CSV export; all counties, cities,
boroughs and townships, 1,317 new), `ny_municipalities` (data.ny.gov cities/villages/counties,
425), `in_municipalities` (Aim static JSON, 344), `ia_cities` (Iowa League of Cities, 422),
`ne_municipalities` (League of Nebraska Municipalities, no county, 309), `tx_cities` (Texas
Municipal League profiles, 842), `ar_cities` (Arkansas Municipal League table JSON, 183),
`al_municipalities` (Alabama League of Municipalities iMIS grid, no county, 197), `tn_cities`
(UT MTAS city profiles, 193), `in_townships` (township homepages hosted on in.gov, 30). `pa_oor` (PA Office of Open Records, Agency Open Records Officer directory: every borough, township and city's registered website; a "does not maintain an Internet website" statement counts as a blank only when the record was updated within two years; public RTKL directory, no terms of use, robots allows it, 2026-10-15; ~2,700 polite fetches, `PA_OOR_COUNTIES=1,2` for a trial). Not to be scraped: GA (terms forbid automated access), IL (robots
disallows all but search engines), NC (data behind a third-party search key); member-only or
paid: MO, OK, KY, MN, KS, IL townships (Township Officials of Illinois). Townships with no
directory of websites: MN, IN, KS, ND, SD.

## Wikipedia as a directory (`<st>_wikipedia`)

No new loads: robots.txt closes Wikipedia's API to us (`docs/CRAWL-POLICY.md`). What is loaded stays.

`node projects/gap-map/scripts/load-directory.mjs mi_wikipedia [--type municipal] [--dry-run]`
(`scripts/directories/wikipedia.mjs`): every article in the state's "Townships in <County> County,
<State>" categories (with `--type municipal`: "Cities/Towns/Villages/Boroughs in <County>
County|Parish|Borough, <State>"; rows are named "Arcola city" for matching) and its infobox
`website`. Both types share the publisher `directory_<st>_wikipedia`; the strong probe measures
the stale rate per type. A URL → `directory` candidate; an empty field → an
absence from `directory_<st>_wikipedia` (the third voice the probe path needs); no infobox or an
unresolvable template (`{{Official URL}}`) → no row. The bundle keeps every MediaWiki API
response verbatim (revision ids in each row's ref). Requests are paced (~1/s) with backoff on
429 — the egress IP is shared and Wikipedia rate-limits it.

Michigan, 2026-10-11 (snapshot 84): 1,238 articles, 605 new candidates, 175 blanks — 33% of
which name a township whose website is verified, so a Wikipedia blank is weak alone and is only
ever the third voice. With the MTA directory and the address probe: 46 townships
`confirmed_none`; an independent hand-check of 8 random ones (infobox + two searches each) found
no website for any. Pennsylvania, 2026-10-11 (snapshot 87): 1,534 articles, 570 new candidates,
541 blanks (7.6% stale); probe 665 townships → 60 proposed, 242 misses; ~219 confirmed; hand-check
of 8 random: none has a website (several same-named townships elsewhere correctly excluded).
Townships 2026-10-11 — new candidates / blanks / blank stale rate: OH 187 / 832 / 19.5%, IN 50 /
885 / 2.6%, IL 106 / 1,219 / 2.0%, KS 7 / 806 / 0.1% (68 rows shared a county site, 128
unmatched), MN 284 / 1,428 / 1.1%.
Strong path, 2026-10-11: Illinois probe recall 88.9% (193/217), Wikipedia blanks 2.0% stale →
798 `address_probe_strong` misses, 792 townships `confirmed_none`; hand-check of 8 random: none
has a website (Galatia village, Fairview Twp PA and Jackson Twp in Will Co. correctly excluded).
Minnesota recall 84.5% (288/341) is under 85%: its 1,043 misses stay ordinary and confirm
nothing. 24 of 24 random confirmations checked by hand across MI, PA and IL held.

Stored-file overwrite, fixed 2026-10-11: the first Georgia and Louisiana fetches found no
categories (empty bundles, snapshots 145 and 153); the fixed fetch the same day had the same R2
key, so the upload wrote over the stored file and then failed on the unique `r2_key` (HTTP 500).
Neither empty snapshot had rows, so both were deleted and the reloads stored cleanly; a file
whose key is taken is now stored beside it as `<sha256[:12]>-<filename>`.

New York's and Utah's Wikipedia blanks are not evidence (51% and 49% stale on the 2026-10-11
municipal loads; other states 0–32%): the module does not send them (`blanksAreEvidence`), and
those recorded that day were deleted (NY 145, UT 59) and their `none_found` governments with no
other absence returned to `unresolved` (71, 30).

County pages (user decision 2026-10-11): a page a county's site devotes to one township or
borough is that government's website, and neither the probe, Wikipedia nor a state directory
sees it — a hand-check of 11 would-be Pennsylvania confirmations found 4 (Potter, Susquehanna,
Warren, Fulton counties; the earlier 24/24 checks had looked only for a township's own site).
So the probe paths to `confirmed_none` also require the county-pages check:
`node projects/gap-map/scripts/county-pages.mjs --state PA` reads every county site with a
verified website (homepage + municipality index pages, two levels, ≤ 12 pages), then
`load-directory.mjs pa_county_pages --pages FILE` records each page found as a candidate and
each government with none as an absence from `directory_pa_county_pages`. A county whose site
cannot be read records nothing, so its governments cannot be confirmed. After a rule change run
`POST /admin/websites/refresh-status?state=PA`. Spot-checkers must look for county-hosted pages.

County-pages crawl, all states (2026-10-11/12): 46 states crawled and loaded (the runner:
crawl → `<st>_county_pages` load → `refresh-status`, six states at a time). The crawler also
reads the county sitemap and matches a town's distinctive bare name ("Zinc", Boone County AR).
Hand-checks with county pages counted: PA boroughs 10/10, TX cities 9/10 (Orange Grove's
bare-name county page, since caught), AR 8/10 before the bare-name fix (Zinc, Anthonyville);
probe states then confirmed: PA municipal 79, TX municipal 46. A county whose homepage loads but
whose inner pages are blocked (Elkhart IN) gets no check.

Parser bug, fixed 2026-10-11: the infobox was read line by line up to the first line starting
`}}`, which is often the end of a nested template (a map) — every field after it was lost and
the website read as blank (Chicago). Now `templateParams` tracks nesting. Re-parsing the seven
township bundles found 12 such false blanks (MI 2, PA 10); all 12 townships were already
`found`, so no confirmation was wrong; their absences were deleted.

## Address probe (likely hostnames → sites, and "no website" evidence)

Municipalities (2026-10-11): calibrated recall 82.8% over 11,423 known city/village sites (48
hosts each, six city-specific patterns added). Differences from townships, from the first Kansas
dry run: the county test needs "Scott County", not the bare word (Scott City, MO's page was
proposed for Kansas's CITY OF SCOTT); a page with the bare name only ("Arcola, IL") proposes
only with county and state; and an error on a bare-name host is unknown, not a miss
(northnewton.org, North Newton KS, answers with a bot challenge). Small Kansas cities often
live on `<town>.krwa.net` (Plains), which no pattern guesses: the probe alone never confirms.

`core/src/address-probe.ts` + `scripts/probe-addresses.mjs` (build core first:
`pnpm turbo build --filter=@gap-map/core`).

- `--calibrate --type township [--states …] [--all-patterns]` (read-only): on governments with a
  verified website, how many of those addresses the generator produces. 2026-10-10, townships:
  79.6% overall with all 141 patterns; the 37 `PROBE_PATTERNS` keep 97.7% of hits (~59 hosts per
  township). By state: CT VT NY IL MN NH MA ME RI 87–97%, NJ MI PA 77–85%, WI 72%, OH 60%, IN 27%
  (Indiana sites sit on in.gov/townships or trustee domains).
- `--run --states MI,PA [--type township] [--limit N] [--dry-run]`: per state, calibrates first;
  then for each unsettled government (`GET /admin/governments?…&unprobed=1`) resolves the likely
  hosts, fetches those that resolve, keeps a page that names the government ("X Township") and
  its county — or its state when no other government there shares the name. A page naming a
  same-named government without the county is ambiguous (no absence). Another government's
  verified site and a site found for two governments in the run are skipped. Reports go to
  `POST /admin/websites/probe` (stored raw as `address_probe` snapshots): pages → `guess`
  candidates; "nothing answered" → an `address_probe` absence only when the state's calibration
  met `MIN_PROBE_RECALL` (0.7) over `MIN_CALIBRATION_SAMPLE` (30) and every lookup was answered.
- Combined error with a directory blank: e.g. Michigan 7.8% stale blanks × 19% probe misses ≈ 1.5%.
- Before scaling to a new state: run it on that state, then spot-check 5–6 of the governments it
  moved to `confirmed_none` by hand (Wikipedia infobox + one search). The first Michigan run
  (2026-10-10) failed this: an HTTPS certificate failure comes back through the agent proxy as
  HTTP 503, not an exception, so eastontownship.org (live over plain HTTP) counted as a miss. Its
  147 absences were deleted (`DELETE FROM website_absences WHERE publisher = 'address_probe'`,
  then re-derive status) and the script fixed: both schemes are tried, and an error status from
  a typed host is "unknown" (blocks the absence). Error pages from bare-name commercial hosts
  (castleton.com, winsor.net — someone else's or for-sale domains) count as misses.
- The second Michigan run failed the spot-check too: antiochtownship.org names "Antioch
  Township" but neither "Michigan" nor "Wexford", only "MI 49663". Its 118 absences were deleted.
  A miss is now strictly a real page (≥ 200 characters of text) that does not name the
  government, or a page naming another state and not ours; a page naming it without a usable
  state or county, a near-empty page and a typed host's error page are all "unknown". A state
  counts when spelled out, in "ST 12345" or in "City, ST". DNS timeouts are retried once.
- Regression check after any change: `--run --states MI --dry-run --only
167038,167340,166871,167004,193499,167010,167005,128545` — Easton and Antioch must be proposed,
  none of the eight may be wrongly absent (Hazelton undecided is fine). A full `--dry-run` ends
  with 10 random would-be absences: check them by hand before the real run.

## Site analytics (beacon, events, daily email)

Code: `core/src/site-events.ts` (rules, storage, roll-up, report), `workers/api/src/routes/events.ts`
(`POST /v1/events`), `workers/site/public/analytics.js` (the beacon), cron in `workers/api/src/index.ts`.
The Privacy page lists exactly what is recorded; a core test fails if an event type is added without
its sentence there. Never add a cookie, an IP, a user agent or a full URL to an event.

- **Tables:** `site_events` (raw, 90 days) and `site_event_daily` (counts kept after). The 06:07 UTC
  cron rolls each older day up and deletes it (`cleanupSiteEvents`); a failure logs
  `error_kind: events_cleanup`.
- **Read:** queries `50-site-events`, `51-site-events-daily`, `52-site-searches` (table above).
- **Daily email:** from 13:00 UTC (retried each minute to 13:09) the cron mails yesterday's report to the
  verified Email Routing destination through the restricted `REPORT_EMAIL` binding. No events, no email.
  Every attempt is a `flow_runs` row, flow `analytics_report`, subject = the day: `sent`, `quiet`,
  `not_configured` (no destination wired), or `failed` (logged `error_kind: analytics_report`).
- **Nightly public files:** the report says how today's build went, read from the bucket
  (`nightlyResult`). `NOT FINISHED` (with the last error), `NOT BUILT TODAY` or packs not rebuilt send the
  email even on a day with no events, and log `error_kind: nightly_result`. A build that cannot read the
  list of removed names waits and asks again every minute, for up to 20 hours; it publishes nothing before.
- **Removed names:** the same daily run checks every name removed on request (`takedownsToCheck`). One
  that may show again is listed in the email, by meeting id only, even on a day with no events, and
  logged as `error_kind: takedown_check`. What to do: `nightly-export` skill.
- **Stored files:** `/health` lists each built file the api reads from R2 (`STORED_FILES` in
  `workers/api/src/bundled-files.ts`) as `ok`, `missing`, `different` or `unreadable`. Anything but `ok` hides
  that file's card. The deploy's smoke test warns and the daily email lists it (`error_kind: stored_file`).
  Right after a new pin deploys this is expected: run the loader's `store`
  (`load-wastewater.mjs store --dir DIR`). `unreadable` means R2 did not answer: look again.
- **Wiring:** the destination address is the GitHub secret `ANALYTICS_EMAIL_TO`; CI
  (`.github/scripts/wire-report-email.mjs`) fills `destination_address` and `REPORT_TO` at deploy, or
  removes the binding when the secret is unset. `REPORT_FROM` (wrangler.toml `[vars]`) must be an address
  on the zone that has Email Routing enabled. Check with: `11-recent` (?2 = `analytics_report`).

## Reports (the site's Report sheet; part of the routine)

A report asking us to remove a person's name comes first: use `POST /admin/takedowns` (`nightly-export` skill), and never repeat the name in `public_note`.

Visitors report something on a town page as missing, wrong, out of date, or "more data here we
could read" (Desk ruling odw-reports-and-sources-2026-12-20). Code: `core/src/reports.ts` (rules,
vocabularies, public view, triage), `workers/api/src/routes/reports.ts` (`POST /v1/reports`,
`GET /v1/reports`, `/admin/reports`), `workers/site/public/report.js` (the sheet). Tables
`reports` and `report_events` (every status change; migration 0036).

**Statuses** (`USER_REPORT_STATUSES`): `new` → `triaged` (seen; the first response) → `fixing` →
`fixed` | `no_change` | `duplicate`. The first move out of `new` sets `triaged_at`; entering a
resolved status sets `resolved_at`. Both are public as "days to first response / to resolve" on the
town page and on `/reports`, so triage promptly.

**Privacy.** `note` and `url` are the reporter's own words and may hold personal data: read them, never
copy them to the Desk, a commit, a PR or a public note. The public sees only kind, section, date,
status, response times and our `public_note`.

**Triage (each heartbeat or chief check-in, and at least daily):**

1. List new ones: query `80-reports-new` ('50'), or `GET /admin/reports?status=new`
   (`?status=open` for everything not resolved).
2. For each, set a status and, when it helps a reader, a short public note in our own words:
   `curl -s -X POST -H "Authorization: Bearer proxy-injected" -H "content-type: application/json" \
"$(cat ~/.config/gap-map/api_url)/admin/reports/<id>" -d '{"status":"triaged"}'`.
   Resolve with `{"status":"fixed","public_note":"Council meetings now read from CivicClerk."}`,
   `{"status":"no_change","public_note":"The website is right: …"}` or `{"status":"duplicate"}`.
   An empty `public_note` clears it.
3. Turn a real problem into work: a Desk task for the lane that owns it (website → lane A's
   candidate rule, never a direct `website_url` write; essentials or meetings → lane B), set the
   report `fixing`, and `fixed` once the fix passes its checks and is live.
4. Watch the backlog: `81-reports-open-by-age` (anything in `8-30 days` or `31+ days` is late) and
   `82-reports-response-times` ('90'), which match the medians on `/reports`.

A day's filings are capped (`REPORTS_DAILY_CAP`, the route answers 503 past it and logs
`error_kind: reports_cap`); a filled honeypot is answered 202 and stored nowhere
(`error_kind: report_honeypot`, info level). Filing failures log `error_kind: db`.

## Trust pages (receipts and status)

Plain HTML pages served by the api worker (`workers/api/src/routes/trust.ts`, queries in
`core/src/trust.ts`): `GET /status`, `GET /receipts/{meeting|agenda-item|vote}/<id>`,
`GET /receipts/evidence/<row_id>` (topic-pilot rows such as `dc-0001`) and
`GET /receipts/snapshot/<id>[?bytes=a-b]` (the stored bytes, served as inert text or PDF).

- **Not public until the principal says so.** The `TRUST_PAGES` var opens them only when it is
  exactly `public`; unset (the default) they need the admin key, and with no admin key listed they
  are 404. Never set `TRUST_PAGES = "public"` in `wrangler.toml` without the principal's go.
- **Pilot rows come from the repo, not D1.** After any change to a
  `docs/research/<pilot>/evidence.csv`, rebuild core and run
  `node projects/gap-map/scripts/trust-evidence.mjs`; the api test "pilot-evidence.json matches
  the CSVs" fails until you do. Never edit `pilot-evidence.json` by hand.
- **Numbers are never typed in.** The status page shows the counts the nightly build stored in its manifest
  (`nightlyCounts`) and the bundled evidence. It never reads D1 (a test fails if it does): it used to
  count whole tables on each open (outage of 2026-12-24). A new count goes into the nightly build.

## Admin keys

The api accepts only a bearer key whose SHA-256 is listed in `ADMIN_KEY_SHA256`
(`workers/api/wrangler.toml` `[vars]`, comma-separated; `workers/api/src/middleware/admin-auth.ts`).
The legacy `ADMIN_SECRET` worker secret leaked on 2026-10-09 and is no longer read (2026-11-25);
it is inert and can be deleted from the worker with the user's approval. With no hash listed,
admin auth is off (first deploy only). A key's value never passes through a transcript, a
commit or a tool call: the session's egress proxy holds it, so no session ever sees it.

1. **Store the key.** The principal generates a long random key (≥ 32 characters, e.g. a password
   manager's generator) and saves it as a network secret for host
   `gap-map-api.<subdomain>.workers.dev` (environment settings → Network secrets, header
   `Authorization`, prefix `Bearer`). Works from a phone. From then on the proxy replaces the
   Authorization header on every request to the api from every session on that environment, so
   until step 3's PR is deployed their `/admin/*` calls get 401. Save it when no lane work is
   running, or on a separate environment used only to enroll the key.
2. **Read its hash.** The proxy overwrites the Authorization header, so the placeholder below is
   replaced before the request leaves:
   `curl -s -H "Authorization: Bearer proxy-injected" "$(cat ~/.config/gap-map/api_url)/v1/key-hash"`
   → `{"sha256": "<hex>", "length_ok": true}`. `length_ok: false` means the key is shorter than
   32 characters and auth would refuse it: generate a longer one. If the hash equals
   `sha256("proxy-injected")` (`f07d7417…`), the proxy injected nothing: check the secret's host
   and header. The route (`workers/api/src/routes/key-hash.ts`) is unauthenticated, logs only
   that it was called, and returns only the hash.
3. **Enroll it.** A PR adds the hash to `ADMIN_KEY_SHA256`. Once deployed, check
   `scripts/status.mjs`.
4. **Run the scripts.** They still need some key locally or `adminSecret()` exits with "admin key
   not found"; the proxy swaps it for the real one. Write the placeholder once per session,
   `mkdir -p ~/.config/gap-map && echo proxy-injected > ~/.config/gap-map/admin_secret` (and the
   api url, "Status at a glance"), so no key
   sits on the command line (the scripts allowed in `.claude/settings.json` then run without a
   prompt); `ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/status.mjs` also works but
   always prompts. `scripts/key-hash.mjs` cannot give the real key's hash here (it hashes the
   local placeholder); use step 2. (`$ADMIN_SECRET` is only the scripts' local variable
   name, not the retired worker secret.)
5. **Revoke a key** by removing its hash in a PR — no Cloudflare API call needed. Rotate by
   saving a new network secret, enrolling its hash, then removing the old hash.

Never paste a key into chat, a commit, a tool argument or a log.

## Refreshing sources (maintenance)

Sources change upstream; refresh them now and then (CISA monthly is plenty). One command per
source, from an agent session with network access:

```bash
node projects/gap-map/scripts/load-source.mjs cisa_dotgov
```

It stores the raw file in R2 and registers it (skipped when the sha256 matches the latest
snapshot), then shapes it slice by slice (`POST /admin/sources/cisa_dotgov/load`) into
`src_cisa_dotgov` / `src_wikidata` and proposes candidates: CISA by unambiguous city/county
name, Wikidata by exact FIPS code (P774 place / P882 county = the Census FIPS key).
`load-source.mjs wikidata` stops: robots.txt closes the query service to us (`docs/CRAWL-POLICY.md`).
New candidates reach the verification cron automatically. `--force-load` re-shapes an unchanged
file after a matcher change. Census (`census_gus`) loads with `scripts/load_census_gus.py`.

Research archive (raw files a research pilot fetched, e.g. the data-center pilot's 209 sources):
one topic per pilot, from `RESEARCH_TOPICS` in core/src/research-archive.ts (datacenter →
source `datacenter_research`, tax_incentives → `tax_incentives_research`, surveillance_tech,
opioid_settlements, energy_siting; each `<topic>_research`, folder
`docs/research/<topic>-pilot/`). Re-fetch with `scripts/check-fetch.mjs`, then
`scripts/research-snapshots.mjs --topic TOPIC verify DIR` (sha256 vs the pilot's
`snapshots.csv` → `archive.csv`) and
`ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/research-snapshots.mjs --topic TOPIC upload DIR`
(`datacenter-snapshots.mjs` = `--topic datacenter`). Only files whose sha256 matches are stored,
via `/admin/research-archive/{begin,part,complete}` (begin takes `topic`; R2 multipart; the worker
re-hashes the stored object and refuses a mismatch). A new topic is one entry in
`RESEARCH_TOPICS` (no migration: `source_snapshots.source` has no CHECK) plus its line in the
completeness test.

Census finances (`CENSUS_FINANCE_SOURCES` in core: `census_finance_2022`, `census_finance_2024`
→ `src_census_finance`, migration 0023; one snapshot per survey year):

```bash
node projects/gap-map/scripts/load-census-finance.mjs --source census_finance_2024 --dry-run   # parse only, no key, no writes
ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-census-finance.mjs --source census_finance_2024
```

`--source` is required. It snapshots the zip through the api, re-downloads it and stops on a
sha256 mismatch, posts validated rows in batches of 500 (the api refuses a row whose data year
is not the source's survey year), records the row count, and prints the join rate. Re-running
is safe (rows upsert per snapshot). Read the result any time with
`GET /admin/census-finance/status`: `snapshots` (each source's newest finished load with its own
join counts), `latest_year` (governments by the year their latest figures come from) and
`coverage` (by count and population, each government once with its latest year with figures),
plus Census's caution text, which must travel with any release of these numbers. A new survey
year is one `CENSUS_FINANCE_SOURCES` entry plus its `SOURCES` entry (a test checks both).

Census employment and payroll (`CENSUS_EMPLOYMENT_SOURCES` in core: `census_employment_2022` →
`src_census_employment`, migration 0029; one row per government and function code, `000` = the
government's total; aggregates only):

```bash
node projects/gap-map/scripts/load-census-employment.mjs --source census_employment_2022 --dry-run \
  [--zip PATH] [--governments CSV] [--sample 20]   # parse only, no key, no writes
ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-census-employment.mjs --source census_employment_2022
```

The dry run prints row, unit, function-code and flag counts; `--governments` (a CSV with `id`
and `census_gid` columns) adds the offline join with a reason for every unit that does not join
(`not_in_directory`, `pid6_has_other_census_gid`, `census_gid_on_other_government`); `--sample N`
prints N rows (fixed seed) for spot checks against the raw file. The load snapshots the zip
through the api, re-downloads it and stops on a sha256 mismatch, posts validated rows in batches
of 1,000 (joined only when `governments.id` = PID6 and `governments.census_gid` = the legacy
unit id), records the row count and prints the status. Re-running is safe (rows upsert per
snapshot). `GET /admin/census-employment/status`: per snapshot `rows`, `units`, `joined_units`,
`function_codes` and `total_row_flags` (reported / imputed / unflagged share of the `000` rows
for each of the four values, from `EMPLOYMENT_FLAGS`), `coverage` of active governments by count
and population, and Census's disclaimer, which must travel with any release of these numbers.

Census Building Permits Survey (`census_bps` → `src_census_bps`, migration 0030; one snapshot
per BPS file, one row per permit-issuing place or county; public domain):

```bash
node projects/gap-map/scripts/load-census-bps.mjs --year 2025 --dry-run [--dir PATH]  # parse only
ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-census-bps.mjs --year 2025
ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-census-bps.mjs --month 2026-10
ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-census-bps.mjs --file so2025a.txt --from-row 2000
```

`--year` loads the four regional annual place files and the county file; `--month` the combined
national place file (2026 on) and the county file. Per file the api downloads it from census.gov
and stores it raw (`POST /admin/census-bps/snapshot {file}`), the script re-downloads it, stops on
a sha256 mismatch, and posts validated rows in batches of 500 (`POST /admin/census-bps/upsert`).
A file already loaded and unchanged is skipped (`--force` posts it again); a stopped file resumes
with `--from-row` (the script prints the row to resume from). D1 overload (7429) comes back as a
503 and is retried with a growing pause. Join: place code, else MCD code, else (unincorporated
area, county files) the county; `join_on` says which. `GET /admin/census-bps/status?period=2025`:
per file `rows`, `joined`, `joined_by`, `units_total`; `coverage` of active governments by count
and population for that period's place files (default: newest annual); the `unmatched` place
rows with the most units. Consolidated city-counties (Nashville-Davidson, Louisville, Athens-Clarke,
Honolulu, ...) and "Balance of State" rows are the known unmatched.

Opioid settlement payments (`OPIOID_SOURCES` in core → `src_opioid_payments` per recipient,
settlement and round, or `src_opioid_state_payments` per state; migration 0031). Sources:
`opioid_mn_ag_payments`, `opioid_ny_ag_initial_payments`, `opioid_oh_distributor_payment1`
(recipients) and `opioid_dashboard_distributor_janssen`, `opioid_dashboard_teva_allergan` (state
totals). Why only these: `docs/research/opioid-settlements-pilot/RECEIVED.md`.

```bash
node projects/gap-map/scripts/load-opioid-payments.mjs --source <source> --dry-run \
  [--file PATH] [--governments JSON]   # parse only, no key, no writes
ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-opioid-payments.mjs --source <source>
```

`--governments` takes a JSON array of the state's active governments (`GET
/admin/governments?state=XX`, paged) and prints every recipient that would not link. Every amount
carries `amount_kind` (`paid`, `computed_from_notice`, `projected`); only the first two are money
received. A recipient links to a government only on one exact, type-qualified name (within the
listed county for Ohio); ambiguous and unmatched recipients stay unlinked. The load reads
robots.txt, keeps the host's Crawl-delay (at least 11 s) before each GET and stops on a sha256
mismatch. `GET /admin/opioid-payments/status`: per snapshot rows, whether the load is complete,
recipients matched / ambiguous / unmatched, money by amount kind, the state snapshots, and the
recipients of complete snapshots that are not linked.

## Writing new queries

- Keep results small: aggregate, or `LIMIT`. Check `rows_read` in the response meta and note
  the cost in the query's header comment.
- D1's planner trap (measured 2026-10-07 on the old schema): joining a table to a CTE built
  from `flow_runs`, or filtering `status` in a WHERE that also filters `subject_id`, can read
  ~187M rows. Prefer correlated subqueries keyed on `(flow, subject_id)` with status tested
  inside `CASE`.
- Test a new query locally first: load `migrations/0001_directory.sql` into Python's
  `sqlite3` with a few rows and run the rendered SQL.

## AI readers (Workers AI, `.claude/rules/ai-readers.md`)

`POST /admin/ai-read/agenda-items {lines: [{page, text}], rule_items?}` reads one AgendaCenter
agenda's text lines with the AgendaCenter AI reader (`core/src/agenda-ai.ts`) and returns the
checked items (page, lines, evidence, confidence), what it dropped, `costUsd` and `max_call_usd`.
Stateless: the loader (`agenda-items-load.mjs --platform agendacenter --reader ai --budget-usd N`)
keeps the ledger and stops before the budget. A budget comes from the chief or the principal; the
AgendaCenter AI items stay unpublishable until a hand check clears the gate. Never use the
Cloudflare `execute` tool for this.

## Whisper accuracy test (Workers AI, under $1)

Principal's decision 2026-12-06: test Whisper on 10 public MeetingBank meetings, total spend under
$1. `POST /admin/whisper-test {audio_url, byte_start, byte_end, duration_seconds}` (api worker `[ai]`
binding, core `whisper-test.ts`) transcribes one slice (≤ 8 MB, ≤ 20 min, https on huggingface.co /
zenodo.org only) and returns the text, `duration_seconds` and `est_cost_usd` (list price
`WHISPER_USD_PER_MINUTE`). The route keeps no state: add the costs up yourself and stop before
`budget_usd`. Compare to MeetingBank's reference transcripts for word error rate; report it on the
Desk. Never use the Cloudflare `execute` tool for this.
