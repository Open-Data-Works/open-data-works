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

## Verification: a guess becomes a fact

```
node projects/gap-map/scripts/essentials-verify.mjs [--state OH] [--category meetings] [--limit 100]
   → GET  /admin/essentials/verify-queue  (pending locations of websites lane A still stands
                                           behind, most populous first)
   → fetch each target page politely (same etiquette; one host at a time, hosts in parallel;
     a wall stops the host and blocks its other locations too)
   → POST /admin/essentials/verify        (≤ MAX_VERIFY_REPORTS reports per request)
```

The api stores the page raw in R2 (`essentials/<gov>/<candidate>/verify/<fetched_at>/<location>-<sha>.html`),
runs `checkPage` (`core/src/essentials-verify.ts`) and sets the location's verdict, then
re-derives `government_essentials`:

- **confirmed** — the category's vendor portal (Legistar, Municode, …; a state page does not
  count), or the page's own title/headings name the category, or ≥ 3 body mentions, or the
  address names it and the page mentions it once. Site navigation, header and footer are
  stripped first, so a menu entry never confirms a page.
  Dated agendas or minutes in a page's drop-down lists count too (`listedMeetingDocuments`, three or more;
  Schoharie County NY's document pages for its towns, 2026-12-24).
- **rejected** — 404/410, a soft 404, or readable content with no sign of the category. A
  vendor's "nothing here" answer is a soft 404 even on a portal address (`VENDOR_EMPTY_SHELLS`,
  `essentials-verify.ts`): Legistar answers 200 "Invalid parameters!" on every path of a
  nonexistent `<x>.legistar.com` and on a real tenant's detail link with a wrong id, "Invalid
  feed" for a dead feed, and redirects a gone record to `Confirmation.aspx?M1=Gone`. Swagit,
  Granicus and legistar1 paths answer 404 and eScribe has no DNS name; a portal's empty 200 (a
  legistar1 root) is `unreadable` (`empty_page`). A CivicClerk portal's page is the same script shell for real and
  nonexistent tenants, so `essentials-verify.mjs` also asks the tenant's public API
  (`tenantProbeUrl`: `<tenant>.api.civicclerk.com/v1/Events`, robots honoured) and reports
  `tenant_found`; a 404 there rejects the location (`not_found`). An own-site page that only
  serves the homepage again (Oswego NY's `/budget`: same title, headings and text; or a redirect
  home) is `soft_404`: the script fetches the website's homepage once per pass, compares
  (`isHomepageEcho`) and reports `home_echo`. Check the same API before
  recording a CivicClerk tenant by research. ClearGov answers 200 with one app shell for any
  path or subdomain, but its inline `var settings` names the tenant (`clearGovAnswer`): no
  `pageMunicipality` / `subdomainClient`, or `isNotExistSubdomain: true`, is `soft_404`, and
  ClearGov's own site (cleargov.com/about) is `vendor_not_portal`. Its cleardoc and `/app/`
  viewers are identical for made-up ids: check the government's own link before recording one by
  research. To audit a vendor after a rule change, list its locations with
  `GET /admin/essentials/locations?host=legistar.com&verdict=confirmed` (read-only, paged by
  `after_id` = `next`), re-fetch them with the verify dry run (`--locations`), and requeue the
  flips with `essentials-requeue.mjs` so verify withdraws them the normal way.
- **unreadable** — wall, robots, unreachable, 5xx, not HTML, or a scripted page with nothing to
  read. Never a judgement about the category; research reads these through search results.

A code, records or meetings vendor that walls our honest User-Agent (Municode, ecode360 and AmLegal
answer 403) says nothing about the government: when the government's own site linked a portal that
names it (`method vendor_link`, a subdomain, path or id) the published link is the evidence and the
location is confirmed with reason `vendor_page_blocked` (a 404 still rejects, a timeout stays a
no-answer). Nothing is worked around. A vendor that refused us before is not asked again
(`site-refusals.ts`): the cron confirms its new pages by the same rule without a request. Each needs a
stored crawl page that has the link (`storedLinkTo`; the log's `link_page`), its date is that page's, and
the town page says "linked from the government's own website; we did not open it". Without one it stays
`unreadable`. Locations already stuck `unreadable` behind such a wall are confirmed by
`essentials-requeue.mjs --rejudge-walled --reason <slug>` (no fetch; paged).
The page a check called a block is kept (`.wall.html` in R2, `wall_r2_key` in the log row) and is never
a location's evidence. To see whether a block was real or our own word check, read
`GET /admin/essentials/stored-pages/<location id>` (`page`, `blocked`); do not ask the site again.
**Municode exception (principal, 2026-12-06, rulings/municode-worker-egress).** Municode code pages
(`library.municode.com`, `api.municode.com`) may be fetched through the mcp worker's `gapmap_fetch_url`
(Cloudflare egress): its robots.txt allows it and the honest User-Agent stays unchanged. This is a
narrow exception to the no-workaround rule for Municode only; ecode360, AmLegal and every other wall
stay as above. Stop that vendor's fetches on any explicit block (a 403 that names a policy, a
challenge or CAPTCHA page) or a robots.txt change, and tell the chief. Results go through the normal
candidate and verification path; never write essentials locations directly.
_Status 2026-12-06:_ on the first use the worker's egress got a Cloudflare managed challenge ("Just a
moment", `cf-mitigated: challenge`, 403) on a Municode code page (`robots.txt` itself answered 200 and
allows `*`). That is an explicit challenge, so the exception is **not in use**: nothing was fetched
or recorded past that one request. Do not retry or look for another route; the chief decides.

A document (PDF, Word) the government's own site links under a label that names the whole thing —
a records request form or policy ("FOIA Request Form", "Right-to-Know Request Form"), the code or
zoning ordinance ("Code of Ordinances", "Zoning Ordinance", "Town Charter") — is confirmed with
reason `document_label` (`DOCUMENT_LABELS`, `essentials-verify.ts`): its text cannot be read, so the
government's published label is the evidence, as for a walled portal. Also the budget, audit or
financial report itself ("2026 Adopted Budget", "2024 Audit") and a building, zoning or business license
application (2026-11-26). Public records, ordinances, budget and permits only (an election PDF is a
precinct list or a ballot application); fees, court/land/vital records, one topic's ordinance, one kind
of permit, a budget hearing or its minutes, drafts, notices and maps stay `unreadable` (`not_html`). Locations stuck
`not_html` before this rule: `node projects/gap-map/ops/render.mjs essentials-documents` lists their
ids; requeue them (`--reason document-label`) and run verify.
No location may point at a sign-in page or at an address carrying an email or a token
(`refusedUrl`, `core/src/refused-urls.ts`; 2026-11-26: 47 confirmed ones were, one with a person's
email address in an ecode360 login link). Detection never proposes one and the crawl never follows a
hub link to one; verification rejects it before any other rule, walled or not (`login_page`: a
sign-in or SSO address, a redirect to one, or a password form titled as a sign-in; `private_url`: an
email address anywhere in the decoded URL, or a nonce/token/key/signature in the query or fragment),
and keeps no copy of a page whose address or redirect carries one; the verify queue never hands one
out, requeue skips it (use `--reject`), and the walled-vendor rejudge skips it. Research refuses a
whole file naming an email or token URL (it would be stored raw) and does not record a sign-in page
(`refused_url`). Not refused: a newsletter or alert "sign up" page, Laserfiche WebLink's anonymous
`Login.aspx`, an anonymous session id (GovQA's `/(S(…))/` paths). Never copy such an address into a
log, a note or a report: name the location id.
Tyler/Munis (`tyler_munis`: munisselfservice.com, tylertech.com, tylerhost.net, a `munis.`/`munisweb.` host) is a
lookup vendor like BS&A: of 146 confirmed budget locations none was a budget page (employee, vendor
and citizen self-service, iTax and Empower tax lookups), so it is never proposed and verification
rejects it (`vendor_not_portal`); a page on the government's own site that mentions Munis is judged
by its content. gWorks (`gworks`, any gworks.com host) is one too: of 71 confirmed budget locations
none was a budget page (county GIS and property search, utility bill pay, terms of service).
OpenGov (`opengov`) is the budget only as a budget story (`stories.opengov.com`) or a government's
transparency site (`<tenant>.opengov.com`); its permitting (`<tenant>.portal.`), payments (`.pay.`),
tax (`.taxandrevenue.`), procurement and community-feedback apps are never proposed and are rejected
(`vendor_not_portal`; `isOpenGovBudgetProduct`, 2026-12 audit: 283 such confirmations were wrong).
**Office pages need documents (budget).** A page whose title and first heading do not name the
budget or a financial report (a finance, treasurer or auditor office) confirms only if it links at
least one budget, audit, financial-report or fiscal-year document, or the page listing them
(`budgetDocumentLinks`; menu and sidebar links count, tax lists and campaign reports do not). With
none it is rejected as `budget_office_no_documents` (rulings/odw-budget-office-pages).
A budget notice, hearing, workshop, meeting, minutes, news post, event or committee page (by its title,
first headings or a news/notices/events/blog/dated address), or a budget page that says it has no
documents, also needs a budget document link; without one it is rejected as `budget_no_documents`.
Script download links (`javascript:DownloadFile(…)`), Wix file widgets and embedded budget PDFs
count as document links. **Render before a guard rejects:** for a budget page either guard would
reject on its HTML (`needsRenderedCheck`), `essentials-verify.mjs` opens it once in headless
Chromium (`scripts/lib/render.mjs`) and posts the rendered copy as `rendered_body`; the guard
rejects only if neither copy links a document (in the rendered copy only links to files count; Rome
NY's budget table is built by script). Etiquette (chief's ruling 2026-12-02): a render is one page
view. Our User-Agent; the host's delay first and one render per host at a time; robots.txt checked
for every request the browser makes (a disallowed script or data call is not fetched); no images,
fonts, css, beacons, websockets or analytics hosts; ≤ 60 requests; 60 s; walls never worked around.
A redirect's next address is checked before it is asked, like any other. The rendered copy is kept beside
the raw page (`…-rendered.html`); flow_runs logs `rendered_documents`. A posting pass whose browser
cannot start exits 1 before fetching; a dry run holds such pages pending. `--no-render` (also on
`essentials-wave.mjs`) judges them on their HTML.
A vendor URL confirms by itself only when it names one government (its own subdomain, a path or a
query). A vendor's bare homepage (marketing copy mentioning "budget") and a tax/utility lookup
(BS&A Online) are rejected whatever the page says (`vendor_not_portal`); a state/national resource
goes through the content check. One exception, for permits: a state's single-permit service (Maine's burn-permit
portal, a state DNR's burn-permit page, nh.burnsafeamerica.com; `isStateSinglePermitService`,
`essentials-detect.ts`) is one permit run by the state, never the government's permits page. Detection
never proposes it and any other state page loses `STATE_PORTAL_PENALTY` for permits, as for elections;
verification rejects it (`state_single_permit`). The government's own pages are exempt, even on a
state's domain (auburn.ky.gov). Hand check r4-r6 (2026-12-09): 112 such confirmed locations were
rejected with `essentials-requeue.mjs --reject` (reasons `handcheck-state-burn-permit-service`,
`handcheck-burn-permit-other-body`: a fire district's, a county's or another town's burn page).
**One kind of permit is not the permits page (2026-12-09).** Any heading naming a permit used to
confirm a page, so redetect's next-best guesses (a parking, manure storage, heavy load or dumpster
permit; a fire department's burn section) were confirmed. Verification now runs `permitsGuard` on a
confirmed permits page: its subject (title without the site name, first heading) names one kind
(`namesOnePermitKind`, `NARROW_PERMIT_RE` in `essentials-detect.ts`), or the link's label does and the
subject names no permit, with no general office or process in its lead (building/zoning/business
permits, permits & licenses, forms & permits, code enforcement): `single_permit`. Permit statistics
("Building Permit - Monthly Activity Reports"): `permit_reports`. A page that never says permit,
license, inspection or application (a zoning page of ordinance, map and master plan):
`permits_no_permit_content`. The government's own burn page is now rejected too. Old confirmations:
`node projects/gap-map/ops/render.mjs essentials-permits-requeue` lists candidates by label (`why`:
narrow, reports, zoning; 606 / 42 / 1,273 on 2026-12-09; label only); requeue them with `--reason
permits-guards-2026-12` (narrow and reports first) and run verify. After a rule change, re-judge old verdicts
with `node projects/gap-map/scripts/essentials-requeue.mjs IDS_FILE --reason <slug>` (≤ 200 ids per call, logged as flow `essentials_requeue`), then run verify again. A rejected or
unreadable location goes back to `pending`; a **confirmed one stays confirmed and published** with
`verified_at` cleared (a recheck, chief's ruling 2026-12-20): only a definite answer changes it, a
rejection on a readable page, a 404/410 seen twice, or the other-government hold. A wall, 403, no
answer or server error is an attempt (`recheck_retry`); after three the location leaves the queue
still confirmed with its old date (`kept`). When an
audit (a hand check or a stronger-model spot-check) finds a judged location wrong, add `--reject`:
it becomes `rejected` and stops counting (flow `essentials_reject`). Never edit verdicts with SQL.

**Notices guards (2026-12-14, `noticesGuard`).** PR #12's strict re-check judged 61/87 notices pages right.
A confirmed notices page is now rejected when it is a state agency's page on another site
(`notices_state_agency`; the government's own site on a state host is exempt), says near its top that
it holds no posts or notices (`notices_no_posts`), or its title and first heading name bids,
proposals or forms and no notices or news (`notices_off_topic`). Old confirmations are re-judged with
`node projects/gap-map/ops/render.mjs essentials-notices-requeue` (ids, 1,000 a call, other sites first), then `essentials-requeue.mjs IDS_FILE --reason notices-guards-2026-12` and a verify pass; repeat until the query is empty. Known limit: a government whose own website is a state-shaped host (dc.gov) with notices on a sibling subdomain is classed another site and rejected; review such rejections by hand.

**Strict guards (2026-12-15, `categoryGuard`).** PR #12's strict re-check judged elections 76/89, meetings
65/78, ordinances 46/55, records 61/80. A confirmed page is now rejected as: `elections_state_portal` (a
state host that is not the government's own site); `elections_single_item` (a news, notice, event or dated
address, or a subject naming one election, result or notice with a date, and no elections office);
`meetings_single_item` (an event address, or a title with one full date naming an agenda, minutes or
meeting); `meetings_one_board` (a planning, zoning, library... board with no governing body named);
`meetings_no_documents` (a page of 240+ characters naming no agenda, minutes, packet or video and linking
no document or meetings portal; a short script-built page is left alone); `body_match_only` (ordinances
and records confirmed by body mentions alone: no category word in the title or headings, address or the
link's label); `records_narrow` (a police, court, vital, land... records page that names no request
process); `placeholder_page` ("coming soon", "under construction", "no records found" on a short page that links no document); a body-only match is rejected even when the link label names the category.
Not covered: the 15 "thin or narrow" records pages PR #12 counted against (no further cause in its
notes); the checks were built from the failure kinds and tested on shapes, not replayed on the seeded
draw (stored pages are in R2). Old confirmations: `node projects/gap-map/ops/render.mjs
essentials-strict-requeue` (ids, 1,000 a call, other sites first), then `essentials-requeue.mjs IDS_FILE
--reason strict-guards-2026-12`; the cron re-verifies. Since 2026-12-20 the cron drains this cohort by itself (`strict`, below):
the seed-20261220 re-check found every published location of the four categories still carried a pre-guard verdict
(docs/audits/accuracy-recheck-2026-12-20). Redraw a fresh sample after the requeue drains.

**Narrow pages (2026-12-24).** A blind read of 60 links a re-crawl added judged 48 of 59 right. Verification
now also rejects a burning or stormwater permit page (`single_permit`; verification only, the crawl's own
penalty is unchanged), one topic's ordinance (`ordinances_one_topic`: noise, fireworks, marihuana; zoning and
subdivision count, and any title or heading naming ordinances as a whole keeps the page), a Revize page with
"No pagebuilder data." as its main block (`placeholder_page`), and a budget committee's page whose
"budget" links are only its own folder's (`budget_no_documents`). Old confirmations are not re-judged by
themselves. Counts and the blind look: `docs/benchmarks/directory-essentials-recrawl-2026-12-24.md`.

**The county's meetings are not the town's (chief, 2026-12-23).** A town whose website is a page on the
county's site was often given the county board's own minutes or AgendaCenter. A meetings page on the
county's website, outside the town's folder there, whose address and text never name the town, is
rejected as `meetings_county_page` (`countyMeetingsPage`, `core/src/other-government.ts`). A county
page that lists the town's meetings names it and stays. Read once per location when it is verified;
old confirmations need a requeue (`--reason county-meetings-page`).

**The site owner's portal is not the town's (chief, 2026-12-24).** A town whose website is a page on the
county's site also shows the county's menu. A vendor link there is rejected as `site_owner_portal`
(`ownerPortal`, `core/src/essentials-owner-portal.ts`) when the portal is the county's (its address names
the county, or it is the county's own confirmed portal) AND the county's stored homepage has the same
link with the same words, which the town's stored page also uses. An address that names the town, a link
the page makes in its own words, and a state's service stay. Older
confirmations: `essentials-requeue.mjs --list-owner-portals --ids-out ids.txt` (reads only), look at the
list, then `essentials-requeue.mjs ids.txt --reject --reason site-owner-portal`.

**Wrong-government guard (budget and code).** A budget or code page that passes the content check
but names another government of the state (a county's finance page or code credited to a town, the
town's code given to the same-named village, a neighbour's vendor tenant; `core/src/other-government.ts`)
is held `unreadable` with reason `other_government`, the signal logged in the verify run. It stays
live but does not count. Review the held list by hand:
`essentials-requeue.mjs --list-held --out held.json`; read each page; `--release` the government's
own (the owner side of a shared address, a joint town-and-village page: confirmed, never held
again, flow `essentials_review`) and `--reject` the rest. Never release in bulk. Elections and
records are not guarded: a county's office legitimately serves its towns. The read-only sweep
over confirmed locations is `scripts/wrong-government-scan.mjs` (same name logic); it only finds
candidates, a person judges each (precision 88%, docs/audits/2026-12-wrong-government.md).

**Pages that ask for a minute between requests (iQM2).** Its robots.txt lets us in at one request a
minute, more than the 30 s a pass waits. The cron and every ordinary pass are never given such a page
(`slowSiteDelayMs`, `core/src/platform-refusal.ts`), so it stays pending until a session opens it:
`essentials-verify.mjs --slow-sites --category meetings` (one queue for the whole vendor, 2 to 4 minutes a
page; the first refusal ends the run). Dry run first: `--slow-sites --locations FILE --out FILE`. To check
them again: `essentials-requeue.mjs IDS_FILE --reason <slug>`, then that command.

What it measures: that the page _serves_ the category, not that it is the _best_ page (BZA minutes
confirm "meetings"). On the pilot's readable pages: 85% of the hand-checked pages confirm, 50%
of the detector's judged-wrong picks still confirm. A later layer (research, or a preference for
the listing page) picks among confirmed locations; `refreshEssentials` takes the highest score, except for meetings, where a confirmed research find on a vendor portal (platform re-discovery) comes first, newest first.

Dry run without the admin key: `--locations locs.tsv --out verify.json` (location id,
government id, candidate, category, url per line); the fetched pages go to the file.
Re-calibrate with `essentials-verify-pilot.test.ts` data: raise the floors, never lower them.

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

## The standard check: found, or not found after a standard check (lane 2b)

The residue detection leaves (`unresolved`, `none_found`) gets one fixed, published, no-AI check
per (government, category) pair, as the directory does (Desk ruling `directory-not-found`):
`core/src/essentials-standard.ts` (`STANDARD_CHECK_VERSION`, now `standard-v1`).

```
node projects/gap-map/scripts/essentials-standard-check.mjs --states OH,PA [--limit 2000]
    [--concurrency 8] [--cursor-file oh-pa.cursor] [--log oh-pa.log] [--max-minutes 110]
   → GET  /admin/essentials/standard-queue?state=&after=<government id>  (pairs still open)
   → check each site politely (below)
   → POST /admin/essentials/standard-check  (≤ MAX_STANDARD_REPORTS reports per request)
```

The steps, the same for every website, stopping per category at the first find
(`STANDARD_CHECK_STEPS`): 1. `vendor_links`, the homepage's links a vendor fingerprint or CMS
module path names; 2. `sitemap`, up to `MAX_STANDARD_SITEMAP_FILES` files (hits under
`MIN_STANDARD_SCORE` are items, not pages); 3. `common_paths`, the fixed `STANDARD_CHECK_PATHS` of
the category on the website's own host (judged by `standardPathResult`: a 200 page in scope, not
the homepage again, with text, naming the category in its address or title). A URL verification
already rejected for the pair is never proposed again.

What the api records (`recordStandardChecks`): the report raw in R2 + `source_snapshots`
(`essentials_standard_check`); a find as a `pending` location, `source_ref`
`standard_check:snapshot:<id>`, which verify judges like any guess; a check that ran in full with
no find (`standardCheckComplete`: every fixed path asked and answered, the sitemap answered) as a
`standard_check` absence whose note holds the version, the date and each step's result. Either
makes the pair `not_found` once no location is live (a confirmed find makes it `found`).
`not_found` is a dated finding, never proof: `standard_check` is not an ABSENCE_PUBLISHER, so it
never makes `confirmed_none`, and research can still prove the absence. One `flow_runs` row per
pair (flow `essentials_standard_check`, `STANDARD_CHECK_STATUSES`). An incomplete check (no
answer, out of time) or a homepage that lands on another non-vendor host (`landed_off_host`:
tell lane A) records nothing and is retried up to `MAX_STANDARD_TRIES`; a wall (`blocked_waf`,
`blocked_robots`) or a page-scope website takes the site out of the queue. A find verification
rejects reopens the pair (the next check passes over it), at most `MAX_STANDARD_PROPOSALS` finds
per pair. Run verify after a pass so the finds are judged.

Parallel streams: one process per group of states; inside one, `--concurrency` sites at a time,
every request waiting its host's turn (≥ 2 s or the robots Crawl-delay), so two governments on one
host never double its rate. Resumable: recorded pairs leave the queue, and `--cursor-file` keeps the
last government id per state; at the end of a state the run starts it over once to retry
incomplete pairs. Every run prints `start`, `progress` and `end` JSON lines (minutes, sites per
minute, outcomes, finds by step, nothing found, incomplete, api counts). Dry run without the admin
key: `--sites queue.json --out checks.json` (a list of queue items). Start at a few writing streams
and add one at a time (the database is the shared ceiling).

## Research: proving an absence, or finding what the crawl missed

A crawl miss never proves an absence on its own. On the hand-checked pilot 16 of 58 crawl misses
were real pages, and on sites with a sitemap of 20+ URLs 10 of 19 were. So "the sitemap was read,
no link, no vendor fingerprint" (which is what a `crawl` absence already means) is not proof. The
second voice is research, as in layer 1 (`core/src/essentials-research.ts`):

```
node projects/gap-map/scripts/essentials-research.mjs queue [--limit 25] [--state OH] [--category budget_finance]
   → GET  /admin/essentials/research-queue  (governments whose current website's crawl recorded an
                                             absence, nobody has researched that category, and no
                                             proposed page is still pending or unreadable; most
                                             populous first; each with its open categories and the
                                             crawl's rejected guesses)
   … research each open category (below) into a results file …
node projects/gap-map/scripts/essentials-research.mjs record results.json --session <session URL>
   → POST /admin/essentials/research        (≤ 100 entries per request; the file is stored raw in R2
                                             as an essentials_research snapshot)
```

Per open category, a researcher (an agent with web search, or a person) looks for the page that
serves it: `site:<host> <terms>` searches (several wordings: "agenda", "minutes", "budget",
"municipal code", "FOIA", "public records request", "permits", "elections", "public notices"),
the site's own search box, and the vendor portals the category uses (Legistar, Municode,
ecode360, CivicClerk, …). Look at the crawl's rejected guesses too. Read pages only through
search results and ordinary visits: walls are not worked around. Then, one entry per category:

```json
{
  "items": [
    {
      "government_id": "…",
      "website_candidate_id": 123,
      "category": "public_records",
      "url": "https://x.gov/clerk/foia",
      "evidence": [{ "url": "…", "note": "linked from the clerk page" }]
    }
  ],
  "none": [
    {
      "government_id": "…",
      "website_candidate_id": 123,
      "category": "budget_finance",
      "queries": [
        "site:x.gov budget",
        "site:x.gov annual financial report",
        "x.gov site search: budget"
      ],
      "note": "no budget, audit or finance page; finance dept page lists staff only"
    }
  ]
}
```

- A page found becomes a `pending` location (method `research`); verification judges it like any
  crawl guess, so it counts as `found` only once confirmed.
- A "none" becomes a `research` absence. With the crawl's absence it makes the category
  `confirmed_none`. It needs the searches run and a note on what was looked at. At least one
  search must be a `site:` search of the whole website: exactly its host (`site:x.gov`; a folder
  such as `site:x.gov/parks` does not count), or for a site under a shared host's directory that
  directory (`site:in.gov/counties/shelby`). Otherwise it is logged `off_site` and not recorded. A
  website that is one page on another government's site (a township's page on the county's;
  `page_scope: true` in the queue) cannot be searched that way: its "none" is logged `page_scope`
  and not recorded, so record only pages found for it.
- An entry for a website lane A has since changed is logged `stale` and not recorded; the
  `website_candidate_id` from the queue pins it. Every entry is logged as flow
  `essentials_research` (`ESSENTIALS_RESEARCH_STATUSES`). Recording the same file twice writes
  nothing. If a request fails part-way, send the same file again and it finishes.
- A proposed page still `pending` or `unreadable` holds `confirmed_none` back and keeps the pair
  out of the queue: it needs verification (or a requeue), not research. A page research proposed
  that verification rejected puts the pair back in the queue, listed under `rejected`.

Walled sites never reach the queue (a wall records no absence). For off-wall research on them (a
meetings portal on Legistar, Granicus, CivicClerk, …), list the worklist with
`essentials-research.mjs blocked --category meetings [--limit 100] [--state XX]`
(`GET /admin/essentials/blocked`: the governments the scoreboard counts as `blocked` for that
category, most populous first, each with its `website_candidate_id`). Record only `items` for them:
search results cannot prove an absence behind a wall. Never fetch through or around the wall.

The top of the queue is mostly detector misses (on 2026-11-25 it started with NYC ordinances and
records), so expect pages more often than absences there. Size of the work: `ops/render.mjs
essentials-research` (per category: pairs queued, their population, research absences, proven
absences).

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

## Meetings index (Legistar, CivicClerk, AgendaCenter, eScribe, Municode Meetings, iQM2)

Built on this layer's meetings locations (migration 0020, `core/src/meetings.ts`). Metadata and
links only (body, local date and time, agenda / minutes / video / detail URLs): never store or serve
document text; local-government copyright varies by state.

1. **Sources.** `meetings-load.mjs --refresh` (or `POST /admin/meetings/sources/refresh`, paged by
   `after_id`) first turns every CONFIRMED meetings location on the government's current website
   whose URL is a supported platform into a `meeting_sources` row (platform + tenant, the location
   id as provenance). Skipped: a city page that only embeds the vendor (`noTenant`); an AgendaCenter
   on another host than the government's own site (`offSite`: a county's AgendaCenter its towns
   link to). A link a page wrapped (CivicPlus `?splash=` leaving-site page, Proofpoint
   `urldefense` rewrite) is read through the wrapper (core `unwrapLinkWrapper`), only when the inner
   URL is a platform. Not read: legacy CivicClerk (`<t>.civicclerk.com/web/...`), `boardportal` and
   `v8` CivicClerk hosts (other APIs), and eScribe's Board Manager (`bm-public-<name>`: boards and
   vacancies, no meetings; look for the same government's `pub-<name>`). A tenant several governments' locations name (a county CivicClerk its towns link to)
   is kept with status `shared` and never loaded: nothing tells whose meetings its listing holds.
   When layer 1 changes a website, the next refresh moves the source to it; a location layer 2
   later rejects moves it to another confirmed location of the tenant, else stops it. A **sole**
   claimant is held as `shared` too when the portal looks to be another government's
   (`core/src/meeting-ownership.ts`; the answer's `holds` names each with its reason):
   `subpage_of_other` (AgendaCenter; its website is a page on a host whose homepage is another
   government's website) or `tenant_other` (the vendor tenant is another government's name in the
   state). Judged again on every pass that reads the location, so never hide or release a source by
   hand-editing `status`: a pass that finds no such evidence sets it back to `active`. (One exception:
   the newer row of an AgendaCenter site recorded twice, which no pass writes to.) Read each `held`
   line a refresh prints. Limits: a sole claimant still loads a portal the tenant does not tell apart: a
   coded or shortened tenant, a same-named city, town or township (`townofavon` for the City of Avon), a
   tenant with no type word that is also its own name (`fresno` for the county), or another state's
   government. Rows already loaded are kept, only hidden. `www.x.gov` and `x.gov` are one AgendaCenter source, under the spelling
   recorded first. A refresh page reads at most
   `MEETING_REFRESH_PAGE` (250) locations: 500-location pages failed with HTTP 500 in production.
2. **Load.** `node projects/gap-map/scripts/meetings-load.mjs [--platform legistar] [--state CO]
   [--limit 50] [--since YYYY-MM-DD] [--hosts 8]` (`GET /admin/meetings/sources?state=&offset=` pages past 500;
   the loader reads every page before loading) fetches each source from the agent container (CivicClerk refuses Worker
   IPs), politely (robots.txt, our User-Agent, ≥ 2 s per host; one host serves every Legistar client,
   so Legistar runs are slow by design; `--hosts N` reads up to N AgendaCenter sites side by side
   (each Legistar, CivicClerk and eScribe platform stays one queue, core `meetingLoadQueue`), one
   request at a time per site — 8 AgendaCenter sites took 118 s at 1 and 23 s at 4 on
   2026-12-10; many share a server, which gets at most one request every 2 s however many of its sites
   are read, `scripts/lib/agendacenter-pace.mjs`), and posts each raw response to `POST
/admin/meetings/responses`: stored in R2 under `sources/meetings_<platform>/` + `source_snapshots`,
   then parsed into `meetings` rows. A wall, robots refusal (an unreachable robots.txt counts as
   one), HTTP error or redirect off the tenant is posted as a failure (`flow_runs` flow
   `meetings_load`, source `failing`); never worked around. No answer at all (timeout, proxy down)
   is not posted. A source with more pages than `MAX_LISTING_PAGES` is counted `truncated`.
   **Every day: one command**, for a scheduled session (container, not CI or a Worker):
   `ADMIN_SECRET=proxy-injected GAPMAP_API_URL=... node projects/gap-map/scripts/meetings-reload.mjs`
   (run it in the background: up to 100 minutes, killed at 115). It lists every source not read whole
   for `RELOAD_AFTER_DAYS` (6) days, the oldest first, from 30 days back to as far ahead as the
   platform lists, and a year back once in 28 days (each source on its own days); a source that
   fails, or is never read whole, is asked after 1, 2, 4, 8, then 16 days, for the month only until it is
   read whole (one that gives no answer at all is asked daily). One on Legistar,
   CivicClerk or eScribe that never loaded,
   failed on two days and was refused the last time (401, 403, 400, 404, 410) is held: asked every 90 days (`REFUSED_RETRY_DAYS`)
   and counted apart in the report; it comes back by itself once it loads. The last line is the report; it names how many AgendaCenter sources were not asked because the town's own site refused another reader of ours (`core/src/site-refusals.ts`; they keep their meetings and stay due); `PROBLEM` (exit 1) says why
   someone has to look. Exit 3: another long run is on (**Run marker** below), or one wrote in the last 5 minutes. A stopped run is resumed by
   running it again. `--count` says what is due and asks no platform; `--sweep-dry-run FILE` marks
   nothing: repeat it with the same FILE until nothing is left, then `meetings-load.mjs --apply-sweeps
   FILE` before those sources are read again. The report also counts the sources not read whole for 8 days, failing ones included. Until
   the first pass has been through every source it says PROBLEM (a source still waits): run it again.
   `agenda-reread.mjs` and this never run together (the later one
   exits 3 for the day): schedule them two hours or more apart. New sources come from `--refresh` or
   `meetings-discover.mjs`, not from this. Rules: `core/src/meetings-reload.ts`.
   - **Run marker** (`core/src/run-marker.ts`): one long run at a time. `meetings-load.mjs` (every
     mode), `meetings-reload.mjs`, `meetings-discover.mjs`, `meetings-reshape.mjs`,
     `agenda-items-load.mjs`, `agenda-reread.mjs`, `agenda-crosscheck.mjs`, `agenda-rollcalls.mjs` and
     `agenda-items-reshape.mjs`, dry runs too, take it before their first request. So do
     `meetings-page-reread.mjs`, `meetings-link-recheck.mjs` and `meetings-link-sweep.mjs`, for
     their own pace with each website, but not with `--dry-run`, `--plan` or `--post`. Exit 3 names the
     run that has it and since when: wait for that one. A run that ends or fails gives it back; a killed one frees it
     `RUN_MARKER_EXPIRY_MINUTES` after its last sign of life; never free it by hand. Without it (the
     api is down or not yet deployed) a script does not start, exit 1; a refresh that fails later
     never stops a run. A script started by one that has it shares it. Not covered, so still yours
     to keep apart: a dry run with no admin key (it says so), an older checkout, and the
     scripts that read documents or check pages (`meetings-doc-text`,
     `agenda-pdf-cancelled`, `officials-terms`, `check-harness`, `check-fetch`)
     or are run on their own (`meetings-rediscover`, `essentials-verify`, `agenda-name-screen`,
     `agenda-votes-attribution`).
   - **One pace per server for all runs** (`core/src/server-use.ts`, `POST /admin/server-use`). The link
     sweep, `meetings-load.mjs`, `agenda-items-load.mjs`, `essentials-crawl.mjs` and `essentials-verify.mjs` say once a minute which servers they ask
     (`scripts/lib/shared-servers.mjs`); where another run asks the same server, each waits twice as long
     (three runs: three times). The cron leaves such a server's sites in its queue (`serverBusy` in the
     page check's log line, `outOfTime` in the website check's); after 24 hours of waiting it takes a
     one-hour turn there, and the runs slow down for it. `GET /admin/server-use` shows the runs, the waiting
     servers and the day's failed look-ups. A killed run is forgotten after 3
     minutes; with the api down a run keeps its own pace. A new script that asks many governments' sites
     uses `serverPace({ minDelayMs, share: await shareServers(args) })`.
   - **Link checks beside a long run** (chief, 2026-12-23). A long link sweep fetches without the
     marker and takes it only to post its answers (`--dry-run --out FILE`, then `--post FILE`). One
     exception: while the AgendaCenter agenda load (the marker names `agenda-items-load.mjs`) holds it,
     the answers may be posted without it: they only add `flow_runs` rows of their own flow, which
     that load never reads or changes. Limits: small batches, one request at a time, a longer wait
     after every 5xx, and nothing after 03:35 UTC. If the site or the load slows down, stop and wait
     for the marker. Any other run that holds it is waited for: `meetings-load.mjs`, or a run that
     starts the agenda load itself (`agenda-reread.mjs`, `meetings-discover.mjs`) and gives the
     marker its own name. For the first check of a new batch of links (tens of thousands) use
     `meetings-link-rounds.mjs --urls FILE --work DIR` (when another run has the marker for hours: `--fetch-only`, then `--record-only` in a gap; DIR/requests-<day>.jsonl proves what was asked, and a run stopped anywhere loses no answer: start it again), which keeps all of this: rounds of 2,000 (about ten minutes),
     at most 60 a site, one link of each site first; 10 s between requests to one site, 200 requests a
     minute in all (every link sweep), and 2 s between requests to one server however many sites it holds
     (`scripts/lib/server-pace.mjs`: without that, on 2026-12-23, 118 towns' shared server and
     Squarespace began to refuse us; neighbouring addresses count as one server, and one that
     refuses by a second of its sites is left for another day), recorded under the marker (`--beside-agenda-load` for the exception), a
     5-minute pause when the database is busy and the end at the third, nothing from 03:35 UTC. Sites
     never asked before (`--asked FILE` names the others) come 25 to a round, one link each until they
     answer; when 5 sites refuse in one round the run ends for that day (exit 7): read `refusals.jsonl`
     before the next. (2026-12-23/24: 251 sites answered one to three quick requests and then refused;
     18 of 181 new sites refused at the first.) Start
     it only when the nightly export has published; the same command resumes it. The
     sweep keeps the proof of every refusal (marker, size, WAF header, the page's first 64 KB) in
     `refusals.jsonl` in DIR (`--refusals`), so a page misread as a wall is found without asking again.
     Never commit that file: it holds other people's pages.
3. **Dry run first** (no admin key, except for Legistar and AgendaCenter; nothing written but the run marker and refusals when there is a key): `--sources sources.tsv --out DIR` with lines
   `id<TAB>platform<TAB>tenant`; read `DIR/summary.json`. The same `--sources` file without
   `--out` loads exactly those sources live (re-load the few a fix touched; one loader at a time).
4. **Depth (migration 0021, ADR 0026).** Each load also writes `meeting_details` (meeting type,
   place) and `meeting_documents` (every agenda, packet,
   minutes, video, notice ... link the platform lists, kinds in `MEETING_DOCUMENT_KINDS`). One kind
   is ours: `minutes_in_packet`, minutes found inside a later meeting's packet
   (`core/src/packet-minutes.ts`, `POST /admin/meetings/packet-minutes`; never write it with SQL),
   written by the daily `packet-minutes.mjs`. After a
   source's listing is read whole (every page loaded, not truncated, no failure) the loader posts
   `POST /admin/meetings/complete` with the ids of every page; meetings in the window that are not
   among them get
   `withdrawn_at` and the load's snapshot as evidence (`recordMeetingListingComplete`; Legistar,
   CivicClerk and eScribe only — AgendaCenter shows each board's latest year, so a missing row
   proves nothing). An empty listing never withdraws; a load that would withdraw more than
   `WITHDRAWAL_MAX_SHARE` (25%) of the window's meetings (past `WITHDRAWAL_FREE_COUNT`) withdraws
   nothing and answers `suspicious` (how a held CivicClerk or Legistar source is settled: next paragraph; look
   at any other by hand); a refused next page (another
   host, http) means the listing is not whole, so no sweep; the evidence snapshot must be the
   source's own listing. A meeting listed again is restored; rows are never deleted. A details row is written only when
   the meeting is new, changed or restored, so `last_seen_at` is **not** when it was last listed.
   **When was a meeting last confirmed?** Not withdrawn: its source's latest `flow_runs` row with flow
   `meetings_complete`, status `swept` and a window (`detail.since`, `detail.until`) that covers its
   date, and no `detail.heldUndetailed` or `detail.kept` (nor `detail.open` without `detail.lookedUp`), at `ran_at`. A `skipped` one (`suspicious`, `empty_listing`, `evidence_not_own`; AgendaCenter
   always, `platform`) read the listing whole but left what it did not list unmarked: whether a
   meeting was on it is in the stored page (`detail.snapshotId`, the last page of the load). Before
   2026-12-22 there are no such rows. A load cut short sends nothing, and a saved sweep whose source
   was asked again since is refused (`newer_load`). `--no-sweep`
   skips it. A Legistar listing over 1,000 events can shift between pages (`$skip`), so a meeting
   may be withdrawn for one load and restored by the next. A row with no details row (stored before migration 0021, listed by no load since) counts as
   last seen on its own snapshot's date and is withdrawn the same way. `--sweep-dry-run FILE` loads but
   marks nothing, prints per source what a sweep would mark or the 25% rule holds, and saves the
   sweeps; `--apply-sweeps FILE` posts them later without reading a listing (with `--max-minutes`,
   above the 12 minutes one source's lookup can take, repeat it with the same FILE until none is
   left; `FILE.done` lists the settled ones, delete it to post them all again). Limit: a meeting whose date was corrected from its title (`title_date`) may sit in a window
   its platform date is outside of. `page_meeting_extractions` (self-hosted pages) and
   `meeting_checks` (hand checks) are written by the trial's extractor and checkers; neither is
   published.
   - **Held CivicClerk and Legistar meetings** (`core/src/meetings-lookup.ts`), in the daily reload and in
     `--apply-sweeps`: the api names the held ids (`needs_lookup`), the loader asks for each at
     `/v1/Events/{id}` (Legistar `/v1/<client>/events/{id}`) at the usual pace, with `LOOKUP_CONTROLS` listed ones among them, and posts the
     answers. The api checks them, stores them raw (`source_snapshots.source` = `meetings_lookup`,
     the marked rows' `withdrawn_snapshot_id`) and marks only ids it found unlisted itself that
     answered 404. A wall, a robots rule, any other answer, a control that does not open, fewer
     than `LOOKUP_CONTROLS` listed, or more than `MAX_LOOKUPS`: held as before, and the `sweep` line says why. Out of time: nothing is
     posted, so the source stays due. Once a lookup has settled the source, not marked by
     this load or a later one (`flow_runs` flow
     `meetings_lookup`, `detail.openIds` / `keptIds`, which every sweep reads): one that opened, which is looked up
     again each time, and a past one with a stored agenda, packet or minutes (`kept`; whether those
     stay visible is the principal's question). The report line counts looked up, marked, open, kept.
   - **Self-hosted pages (Trial B):** `ADMIN_SECRET=proxy-injected node
projects/gap-map/scripts/meetings-extract.mjs --state CO [--dry-run] [--out FILE]` (`POST
/admin/meetings/extract`) reads each confirmed own-site meetings page layer-2 verification
     already stored in R2 (no fetch; a page with no stored copy is `no_evidence`), registers it in
     `source_snapshots` (`essentials_evidence`) and writes `page_meeting_extractions` under
     `PAGE_EXTRACTOR_VERSION`: agenda / minutes / packet / video links paired with the one date
     their link text, file name or row names (two dates → no row; a range "after Aug 16, 2022" →
     no row). Hub pages (sub-page links, iframes, script calendars) give `no_meetings`; never crawl
     around them. Re-running a stored copy adds nothing under the same version; change the rules → bump the version. A re-verified page (a new stored copy) gets a complete set of rows under its own `snapshot_id` (key from migration 0022); older copies' rows stay, so always read each location's latest `snapshot_id` (`GET /admin/meetings/status` does).
     File-name dates (page-v4) skip upload stamps (`agenda20261014_11285014`: Warner, Wheeler),
     a run with a year just before it (`2013ag2025…`) and digits inside hex hashes (Wix).
     Row (heading) dates (page-v5) skip a date a posting word introduces ("Posted on June 13,
     2022": Goodrich), a row whose file names another year (not the row's or the next) or another
     month (Franklin `23-annual-meeting` under 4/16/2024, Elk Mound `notice-2-2023` under 1/1/2023),
     and the 1st-of-month dates of a page that shows months as the 1st (Elk Mound; page-v6 counts
     only row dates no file name or link text backs up).
     Link-text dates (page-v7) give no row when the file name names other dates and not this one
     ("December 15, 2025" -> `12-16-2025-...pdf`: Grand Ridge; month names spelled with hyphens,
     `May-28-2025-...`, count); a file-name date followed by a clock time (`2020-08-14-21-57`,
     `Scan_2024_01_09_07_32_03`, `_20260921_120641`) is a scan or upload stamp, not a date (a
     meeting's own time, on a quarter hour with no seconds, is kept).
     Link kind (page-v9): minutes win over agenda, except visible link text that opens with
     "Agenda" and a date and says "Minutes" only later, with no file name saying minutes ("Agenda
     (2014-01-13) City of Jacinto City ... Meeting Minutes" is an agenda); "Village Board Agenda
     ... Minutes", "Agenda (Setting) Meeting Minutes" and a combined "Agenda & Minutes" / "AGENDA
     MINUTES" document stay minutes.
     Card layouts (page-v10, Lewis County NY: icon link, `<h3><a>September 2024 Board
     Meeting</a></h3>`, `<div>September 3, 2024</div>`): an icon link with no text and no date in
     its label, whose next link is the same URL and names a kind, is skipped (the title link
     speaks for it). That title link, filling its heading alone right after the icon, takes the
     date of the element right under the heading only when that element is a date and nothing
     else and the title names its month and year. Anything looser (no icon, a date above the
     title, a sentence or a post date under it) gives no row.
     Bare links (page-v11, Eaton IN, Lakesite TN): a link whose text names no kind ("PDF",
     "Download", a date) takes the one kind its deepest URL folder naming a type names
     (`.../Land Use Board Meeting Minutes/2019/x.pdf`), else the one kind the nearest heading
     naming a meeting kind names. A folder or heading naming a kind and another type ("Agendas &
     Minutes", "Memorandum’s, Agenda’s and Video", `Agendas and Minutes/2021/`, "Notices and
     Agendas") gives no kind and no row; one naming only another type ("Notice:", "Treasurer's
     Report", `Public Notices/`) is passed over. A "Videos" heading or folder types no PDF. An agenda
     packet is one type; a file name or link text naming the kind still wins.
     Cancellations, row bodies (page-v12, Star Valley AZ, Bogue NC, Spring City TN, Swayzee IN):
     a link whose text, label or file name names a cancellation ("Notice of Cancellation",
     `...-MEETING-CANCELLATION.pdf` shown as "AGENDA", "CANCELLED") gives no row (skipped, not
     flagged: a cancelled flag needs a column). So does one whose row label says so ("SC Planning
     Commission - CANCELLED DUE TO LACK OF QUORUM", "- CANCELLED - lack of quorum") unless it names
     another meeting: a dated entry after a separator, another date or another month ("January
     (meeting cancelled) – <a>February</a>" is January's). The row label is the link's own entry
     in a still-open row: in a table row the cells before its own (only when the link names no
     date or month: a month grid's cells are other entries) and its own cell's words; in a list
     item or paragraph the words since the last `<br>`. Links of one entry separated only by kind
     words share its lead words ("Library Board <a>Agenda</a> | <a>Minutes</a>"); other words
     between links end the entry. A
     label naming another board than the heading's gives no body, never the heading's, and keeps
     that board's documents in their own meeting: a body noun the heading's body lacks (board,
     trustees, supervisors, commissioners are one governing board), a board kind before it
     ("Beer Board", "Planning Commission") or "of X" after it ("Board of Zoning Appeals"), or a
     board subject alone ("Audrey Pack Memorial Library", "SC Tourism and Events", not "at the
     Library" or "Sewer Rates"), or a board kind just before the heading's own body ("Library
     Board of Trustees"). A place or the government's name ("Calhoun Board", "Smithville
     Council") keeps it. `MTG-MIN` / `meeting_min` file names are minutes; a bare "min" is not.
     Site mislabels (page-v13, Rockdale IL, Huntington PA, Riverdale IL): a link whose file name
     disagrees with what the page says fills no slot (counted `ambiguous`), because only the
     document can tell which side is right: a file naming only the other kind (a Minutes column
     linking `8-meeting-agenda-04182023.pdf`; an agenda packet is an agenda; "Agenda-and-Minutes"
     or a file naming both kinds contradicts nothing); a link-text date whose file names no date
     but another month or only years neither the link's nor the next ("March 25, 2023" →
     `Auditor-s-April13-Final-Meeting-Agenda-2024.pdf`, the same test heading dates get); a file
     naming another meeting type than its row label or link text (special, regular, committee of
     the whole / COW, work or study session, executive / closed session, (re)organizational,
     emergency; a "Committee of Whole Meeting" row linking `SPECIAL-MEETING-MINUTES-7-12-22.pdf`).
     A side naming no type, and public hearings, decide nothing. A document that serves another
     meeting or government under a correct-looking name (Port Vue PA's "Agenda – February 3rd,
     2025" is Gordon Borough's) shows only in its text: no page rule catches it.
     Compact runs that are no date (page-v13): a Canon scan stamp (`CCF11172021`) and a day and year
     glued after a month name (`october122026agenda` is Oct 12, never
     12/20/26; a full `Mar03112025` keeps its date). On link-text dates a leading item number
     (`17-agenda.pdf`) is no year.
     A file date its own row contradicts (page-v14, Bland County VA: the row says 04/29/2021, the
     agenda file `... 04-28-2021.pdf`, the agenda reads April 29): a link dated by its file name
     whose row label (the link's own entry, page-v12) names dates, none of them the file's, fills
     no slot (`ambiguous`). In a table row the earlier cells count only when none links a
     document (a grid row's cells are other meetings). A row naming the file's date, no date, or
     only a posting date keeps it; any other date in the entry ("Revised 04/27/2021:") is a
     second date and drops it. Not caught: the date on the line above in a `<p>` (`April 29,
     2021<br><a>Agenda</a>`: the entry starts at the `<br>`). On the MA/AL/MD/OR/VA stored pages
     this drops 142 of 23,037 rows (0.6%), e.g. Bogue's May 7, 2026 packet named `050725-...`
     and Amity's 06/18/2026 row linking `adc_agenda_7-2-26.pdf`.
     Revision dates and a closing kind (page-v16, the docgate 300-row check): a date right after
     "amended" or "revised" in link text dates the link only when nothing else does (Hiram GA's
     "Work Session Agenda amended 04.24.23" is the April 25 agenda); a link text ending in a
     kind in parentheses is that kind (Union City PA's "Minutes for October 26, 2026 (Agenda)" is
     the posted agenda, not the minutes).
     An "Agenda Meeting" (page-v17, the page-v16 300-row check): a link whose only kind word is
     inside a meeting's name ("Agenda Meeting - 9/2/25", "Agenda-Setting-Meeting.pdf") under a
     folder or heading naming minutes only (the meeting's name read out of those too) is the
     agenda only beside a minutes link of the same date in the same row element (tr, li, p: not a
     month heading over many meetings); else it fills no slot (Lawrence County TN's was the
     meeting's minutes). On the 99 stored pages with such links: 7 pages change, 22 rows and 27
     more agenda links withheld, none relabeled; none of them was in a publishable row.
     page-v18: the kind heading is looked for past up to 40 headings naming no kind (month and
     year headings), not the usual 8: Lawrence's 2025 links sit 12+ month headings below its
     "Meeting Minutes" title, and page-v17 still published the checked 2025-09-02 row.
     **A version bump keeps the older rows public, page by page.** Every reader (the export, the
     place page, `/admin/meetings/extractions`) shows a page's newest stored reading, back to
     page-v18 (`publicPageVersions`); a page's new reading replaces its older rows in one
     transaction. Still plan the re-extract of all states (`meetings-extract.mjs --state XX`,
     stored pages only) with every bump: until it has run, old rows show the old rules. A page the
     new version finds nothing on keeps its older rows; list those after the run. Pages read one
     step below (`meetings-subpages.mjs`) change version only at their next such read.
     Rows are listed only while their page's location rests on the government's current website
     (the extractor's own rule), so an audit that withdraws a website withholds its rows.
   - **Weekly link recheck (published rows):** a check older than 30 days withholds its row, so
     run `ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/meetings-link-recheck.mjs`
     once a week, after the nightly export has published. It checks the links last checked
     `LINK_RECHECK_AGE_DAYS` (14) or more days ago, oldest first: each link at 14 to 20 days, and
     one a run could not reach comes first in the next, before day 28. The rows come from the
     public nightly file and their links by row id: no scan of D1. No answer, a server error or a
     wall is not recorded (`notRecorded`): the last check stands until it is too old. A host that
     shows a wall is asked no more in the run (`refused`). A row already withheld is no longer in the public file: `meetings-link-sweep.mjs
--state XX` brings it back. `--plan FILE` writes the links and fetches nothing. A sweep made
     earlier with `--dry-run --out FILE` is recorded with `meetings-link-sweep.mjs --post FILE`.
   - **Daily slice of the labelled rows' links:** rows with `reading` = `document_not_opened` keep
     their links for `LABELLED_LINK_MAX_AGE_DAYS` (90) days. Run `ADMIN_SECRET=proxy-injected node
projects/gap-map/scripts/meetings-link-recheck.mjs --labelled` once a day, after the nightly
     export has published: it checks one slice in `LABELLED_RECHECK_CYCLE_DAYS` (60), by government and date, so
     a site's links are spread over the cycle. A missed day: `--labelled --day YYYY-MM-DD`; a
     slice missed for a whole cycle leaves the public file when its links turn 90 days old.
   - **Own-website meetings on the place page:** shown only when no platform meeting is held
     (`ownSiteMeetings`, `core/src/public-site.ts`): the latest five, under the public file's gate
     and labels, without board or title (unchecked).
   - **Dead-link sweep (before any row is published):** the stored copy may be older than the
     site, so links get re-fetched. `ADMIN_SECRET=proxy-injected node
projects/gap-map/scripts/meetings-link-sweep.mjs --state WI [--ids FILE] [--dry-run] [--out FILE]`
     fetches every agenda / minutes / video link with no fresh check (our UA, robots.txt, crawl
     delay; headers plus 32 KB of HTML only) and posts each answer to `POST
/admin/meetings/link-checks` (one `flow_runs` row, flow `meetings_link_check`, subject = URL).
     Dead needs the site to say so (404/410, a "not found" page, a document redirected home, or
     the home page served in its place: its rel=canonical is the site root, `home_page`); a
     wall, robots, 5xx or no answer is `unknown`. A bot challenge is a wall whatever its status
     (a 200 "Just a moment...", Incapsula, Akamai, AWS WAF, DataDome, PerimeterX ... markers, or a
     `cf-mitigated` / `x-amzn-waf-action` header): `unknown/blocked_waf`, never live, never worked
     around; a 202 delivers no document (`other_status`). A hand checker whose own reader meets a
     challenge records `unclear` and re-reads the link with `scripts/check-fetch.mjs` (Kings
     County CA served the sweep a real PDF while a checker's reader got a challenge). `GET /admin/meetings/extractions?with_links=1`
     gives each row's `publish` decision (core `publishableMeeting`): publishable only when every
     link was checked within `LINK_CHECK_MAX_AGE_DAYS` (30), none is unknown and one is live; dead
     links are dropped from the published record. An agenda or minutes link that is a page and no
     document (page-v8: the meetings page itself, as "Copy agenda link" anchors are; a category or
     tag index, or a theme's `/document-type/` or `/document-year/` listing (Phoenix OR tags
     every row with the same two); AgendaCenter "Previous Versions"; a .pdf answered by HTML) stands as `page` and is
     dropped like a dead link. An agenda published as its own HTML page is kept (videos exempt).
     That is `linksOk`. **Ruling B (2026-12-05):** `publishable` also needs a kept agenda or
     minutes document whose page-1 text was read and `fits`; the row is `withheld`
     (`WITHHELD_REASONS`: wrong_date, links, document_contradicts, same_document, no_document_fits) otherwise,
     kept in D1, never deleted. Without it the page-v14 check found 10 of 16 errors were the site's
     own labels (posting dates, another meeting's file). Hand-check "date + links" on publishable rows.
     **Labelled rows (2026-12-23, Desk ruling odw-show-and-label):** `publish.reading` says under which
     label a row is public (`MEETING_READINGS`): `document_read` is `publishable`;
     `document_not_opened` is a row whose links work (checked within `LABELLED_LINK_MAX_AGE_DAYS`, 90)
     and whose document nobody opened (`MEETING_READING_CHECK`, 126 of 132 right; read one step below the page, `MEETING_SUBPAGE_CHECK`). The nightly file
     carries it with `links_checked_on`. Every other withheld kind (link not confirmed, only a video, a
     scan) needs its own blind check at 95% before it gets a value. The weekly recheck covers
     `document_read` rows only: sweep a state again before its labelled links are 90 days old.
   - **Read the pages again** (chief, 2026-12-23): every day, `ADMIN_SECRET=proxy-injected
node projects/gap-map/scripts/meetings-page-reread.mjs` (`--dry-run` says what is due). It sends up to
     `REREAD_SEND_MAX` pages not read for `REREAD_CYCLE_DAYS` days back to verification, the governments whose latest
     meeting is oldest first; the verify cron fetches them. Then it reads every copy newer than our last read and
     checks the new meetings' links. A meeting still listed moves to the new copy and keeps its id
     (`storePageRows`), so a re-read adds rows only for what changed. Rows from subpages are not covered:
     those need `meetings-subpages.mjs` again. Rules: `core/src/meetings-reread.ts`.
   - **One step below a hub (2026-12-23):** 5,781 governments' own meetings pages in
     the 23 states read give no dated meeting; many only link to a page per year or per board.
     `node projects/gap-map/scripts/meetings-subpages.mjs --out DIR [--states PA,WI]
[--max-population 10000]` lists them (`GET /admin/meetings/undated-pages`), reads each page as it
     is today and at most two subpages of the same site (core `meetingSubpages`: newest year, governing
     body, general list), and writes what the extractor reads to `DIR/results.jsonl`. It posts
     nothing without `--post`. With it, each visit whose subpages gave a dated meeting goes to `POST
/admin/meetings/subpages` (`recordSubpageRead`): the pages raw as one R2 file and one snapshot
     (source `meetings_subpages`), the rows under it, each with the page it was read on. One
     snapshot a visit, because a location's rows are current only under its newest snapshot
     (`listPageExtractions`); a visit with a page that did not come is not posted (`notWhole`), and a
     read of nothing leaves the earlier rows current. The state re-extract
     leaves such a location alone (`bySubpages`), else one dated link on the page itself would hide
     them all; a page that now answers from another site is not stored (`otherSite`). The rows then pass the link sweep and the
     public gate like any other. A `PAGE_EXTRACTOR_VERSION` bump needs this run again: the state
     re-extract reads only the meetings page itself.
   - **Document-text check (after the sweep):** a site can link another meeting's or another
     government's document under a name that fits (Port Vue PA's "Agenda – October 1st, 2023" is
     its November 1 agenda; its "February 3rd, 2025" is Gordon Borough's). `ADMIN_SECRET=proxy-injected
node projects/gap-map/scripts/meetings-doc-text.mjs --states PA,WI [--max-docs 2000] [--seed N]
[--per-government 2] [--ids FILE] [--dry-run --out FILE]` fetches link-passing (`linksOk`) rows' agenda and minutes PDFs in a
     seeded order (at most 2,000 per run; robots, ≥ 2 s per host, the whole run stops at the first
     429, walls never worked around, 10 MB per file), stores each raw (`PUT
/admin/meetings/documents`: R2 source `meeting_pdfs`, refused with 507 once 6 GB are stored)
     and posts its page-1 text (`POST /admin/meetings/doc-texts`: flow `meetings_doc_text`).
     `--per-government 2` picks by government: up to two PDFs, the newest meetings held, for each
     government none of whose documents was ever opened, so a run adds governments. The
     gate judges the text against each row (core `classifyDocText`): a link whose page never names
     the government and whose head names another municipality, or never names the row's date and
     whose head names another (the row's exact date: no day's slack since page-v16; Wysox PA's
     "09-28-25" minutes read September 29), or, linked as the agenda, reads as minutes (two kinds
     of minutes language, none a form's blank, no "agenda" in the head: `other_kind`, Cressona PA), or never names the row's meeting type and whose head names an
     incompatible one, or whose title is a cancellation / date-change notice or whose head says
     the row's meeting was not held (`not_held`), or whose title is a school district's own meeting
     (`other_government`) or that only says a quorum may be at an event (`not_a_meeting`, both from the
     2026-12-23 27-state check), stands `contradicts` and withholds the row. A
     scan (no text layer) is `unreadable`, never a contradiction, and publishes nothing; the set
     grows only as documents are read, within the 6 GB cap (raised from 3 GB by the principal, 2026-12-06). `--dry-run` reads in
     memory and judges locally: the projection before the routes are deployed.
     Never publish a row the gate holds; re-run the sweep instead.
     Word files (.docx, .doc) are read too (2026-12-23, `core/src/word-text.ts`): first page only, the
     kind judged from the bytes, same 6 GB cap; a Word link answered `unreadable` before is read again.
   - **Hand checks:** `POST /admin/meetings/checks {sample, checked_by, checks: [{meeting_id |
extraction_id, checked_url, evidence_snapshot_id?, date_ok, time_ok, body_ok, agenda_ok,
verdict, note}]}` (≤ 50 a post; unknown ids refuse the post; a target the sample already holds
     is skipped). Body: a catch-all category ("General", "Boards & Committees") is never the
     body (`bodyName`); a CivicClerk event filed under one takes the body its own name states
     (`bodyFromTitle`: "Coal Mines Trail Commission Meeting" → "Coal Mines Trail Commission"),
     else no body, which `body_ok` judges as "could not tell", not wrong.
   - **After a parser fix to body or title, re-shape from the stored answers**, never re-read
     the platform: `ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/meetings-reshape.mjs
--platform <p> [--samples FILE]` (dry run: meetings that would change, sample rows), then
     with `--apply` (`POST /admin/meetings/reshape`, dry run by default, ≤ 200 meetings a call,
     resumable with `--after-id`). It re-parses the stored answer each row was written from
     (`meetings.snapshot_id`), writes only body and title (or the flag, below), keeps the snapshot, skips a row a load
     changed meanwhile, and logs flow `meetings_reshape`.
   - **Cancelled meetings:** `meetings.cancelled` is what the platform's own record says, read with
     `core/src/meeting-flags.ts` (Legistar's status and comment are still tested in its parser);
     every load rewrites it. A title that says there is no meeting
     ("NO MEETING", "Not held") counts as cancelled (`titleSaysNoMeeting`). After a
     change there, run the same script with `--field cancelled` (writes only the flag). Never set the
     flag from a document's text: the next load would undo it. `scripts/agenda-pdf-cancelled.mjs`
     lists what stored agenda PDFs say (read-only, and only 94% right: each hit needs a reader); no rule may hide a minutes link
     (`docs/audits/meeting-flags-2026-12-22/README.md`).
5. **Measure** with `GET /admin/meetings/status` (read-only): sources by platform and status, last
   fetch, meetings with agenda / minutes / video, upcoming, details, withdrawn, documents by kind,
   `meetings_load` runs of the last 7 days, extractions and check verdicts per sample.

Platform notes: Legistar `webapi.legistar.com/v1/<client>/events` pages by 1,000 (`$skip`); some
clients need a token (NYC: `wall_403`). CivicClerk `<tenant>.api.civicclerk.com/v1/Events` pages by
15 via `@odata.nextLink`; its `Z` times are LOCAL wall times (checked against an agenda), and a
"Minutes" file is whatever the meeting published under that label, often an earlier meeting's
minutes up for approval. AgendaCenter's `/AgendaCenter` page shows each board's latest year only;
ids and dates come from the file URL `_MMDDYYYY-<id>`. Small CivicPlus sites serve AgendaCenter over
http only (their https handshake fails): when https gives no answer at all, the loader reads the
page once over http (`plainHttpUrl`; never after a 4xx or wall, never for Legistar or
CivicClerk, TLS checks never relaxed, no cookies or credentials) and stores it under the http URL.
An http page that redirects to a broken https one stays unreadable (Deerfield NH). eScribe
(`<tenant>.escribemeetings.com`, tenant e.g. `pub-hollister`): `POST
/MeetingsCalendarView.aspx/GetCalendarMeetings` with a JSON window (`meetingFetchRequest`; the
window rides in the stored URL's query, `ESCRIBE_WINDOW_YEARS` after `--since`); StartDate is local
wall time; document links are relative to the tenant (links to other hosts are dropped); a
cancelled meeting is renamed "CANCELLED MEETING". A meeting the platform deletes later stays in
`meetings`; `meeting_details.withdrawn_at` marks it (step 4).

**iQM2** (`<place>.iqm2.com`, tenant e.g. `bullochga`; allowed by the chief 2026-12-23).
**Checked** 2026-12-24: 72 of 75 meetings right (`docs/audits/iqm2-meetings-check-2026-12-24`,
benchmark `meetings-iqm2-2026-12-24.json`; the first check did not pass). One page holds a whole window
(`/Citizens/Calendar.aspx?From=&To=`), each meeting with the platform's own id; its status says when
it is cancelled. robots.txt asks for 60 s between requests: the loader waits that long here
between any two of its sites too (`vendorPace`; 30 s elsewhere is the most) and stops at the first refusal. A video has no
address of its own there. A town whose https gives no answer is asked once over http
(`plainHttpUrl`), a minute later, never after a refusal or a certificate of another host. We read listings only: its documents are not fetched in bulk.

**Municode Meetings** (`<place>-<st>.municodemeetings.com`, tenant e.g. `clearlake-ca`; allowed by the
chief 2026-12-23): the portal's listing table (`parseMunicodeMeetings`), 25 meetings a page, newest
first; the loader follows the page's own pager link until a page is entirely older than `--since`.
The meeting's id is board, date and time (`bc-citycouncil/2026-12-22T17:00`; no time shown: the date
alone), so a retitled or cancelled meeting stays one row and a rescheduled one is a new row. True
doubles are numbered in page order (`~2`; 18 pairs in 1,699 meetings); a pair split over two pages
gets one id and the later page's meeting is kept. Its body is the listing's group, else the title. A
meeting taken off the site while a load is reading pages can push another past a page break: that one
is marked withdrawn until the next load lists it again.
`robots.txt` asks for `Crawl-delay: 15`, which the loader waits, one queue for the platform. The
first wall, challenge or robots.txt that keeps us out, or no longer states a Crawl-delay, ends the
platform's run (core `RefusalStop`, `strictRobotsFailure`):
tell the chief, do not run it again. This is not Municode's code library (`library.municode.com`,
paused above). Its terms could not be read: civicplus.com answered 403 on 2026-12-23, and was not
asked again. Look for a terms link on each new tenant's page; if one forbids this, stop and tell the
chief. A tenant whose ending names another state is held (`tenant_state`).
**Checked** 2026-12-23: 65 of 68 meetings right (`docs/audits/municode-meetings-check-2026-12-23`,
benchmark `meetings-municode-2026-12-23.json`). A cancellation stated only inside the document is not
flagged. A new platform starts on `UNCHECKED_MEETING_PLATFORMS`, which keeps every refresh from making
a source of it (counted as `unchecked`), re-discovery from proposing one, and layer 2 judging its pages
by content; take it off, with its fingerprint in `vendors.ts`, in a PR that names its benchmark.

Not read, checked 2026-12-23 with our User-Agent: Granicus, CivicWeb and AgendaQuick (robots.txt
`Disallow: /`), Swagit (allowed; on hold, same company as Granicus). iQM2 allows us at
`Crawl-delay: 60`, longer than the 30 s cap; no reader yet.

Date check at load (`checkMeetingDate`, `MEETING_DATE_FLAGS`): a date before 2000 or more than 3
years after the load is out of range. If the title names exactly one date and it is in range, that
date is stored (`title_date`: Taunton's file `_05092103` for "Agenda 05/09/2013"); otherwise the
platform's date is kept and flagged (`before_2000`, `over_3_years`). Flagged rows are kept. A title
does not override an in-range date (titles name other dates on purpose: "Revised Agenda 11/24",
"Postponed until 10/27", "Rescheduled from 01/27"), with one exception: the title's day more than 3
years earlier is a year typo, corrected the same way on every re-load. Known
limit: a number shaped like a date ("Resolution 2025-11-03") reads as one; it matters only when the
platform's date is out of range and the title has no other date. The counts and up to 10 examples are in the
`meetings_load` flow run's `detail` (`dateFlags`, `dateFlagged`), the api's response and the
loader's totals.

Vendor placeholders are not meetings (`isPlaceholderMeeting`, applied after the date check, never
stored): a whole holding-entry title ("Future/Pending/Upcoming Agenda Item(s)", "Rejected and
Abandoned Items"); or, with no agenda, minutes or video, a holding-entry ending ("... -- PLANNING
ONLY", "Agenda Items (Date to be Determined)"), a date more than `PLACEHOLDER_YEARS_AHEAD` (10) years out (2099-12-25, 2199), or
CivicClerk's default name "One Time Event" more than 3 years out. "One Time Event" alone decides
nothing: most such rows are real meetings with agendas. Counted as `placeholders` /
`placeholderExamples` in the flow run detail, the api response and the loader's totals. Rows stored
before the rule stay until a delete is approved.

### Platform moves (governing body gone quiet)

A government that moves its meetings to another platform leaves its old source answering with the
old meetings, so its page shows stale meetings as if current (Rockport TX: AgendaCenter's City
Council stops at 2024-10-03, the city moved to CivicClerk). Checked routinely, read-only:

1. **Detect.** `GET /admin/meetings/stale[?days=90][&all=1]` (or ops query
   `70-meetings-governing-stale`, the same rule as SQL) classifies every government with a
   loadable source (core `meetings-stale.ts`): `fresh`, `stale` (governing body's latest past
   meeting older than `days`), `no_governing_body`, `no_meetings`. A stale one is flagged when
   another body is current (`others_fresh`) or a source still loads (`source_answers`), and a
   government with no governing body at all is flagged while another body is current
   (`governing_missing`: a council that moved before the loaded window, or never posted there), and
   so is one whose source loads but gave us no meeting (only the loaded window is read) (`source_empty`, status
   `no_meetings`: agendas posted elsewhere now, or a dormant portal; upcoming-only or cancelled-only
   sources are not empty); every
   source failing (`source_failing`) is a fetch problem, not flagged. The governing body is told by
   name from one registry (`governing-body-names.ts`: LIKE shapes over the name with punctuation
   made spaces and a space at each end, so `% water %` is a word and Clearwater City Council stays
   governing; include + exclude; the TS matcher and the SQL generated from it). Add a name variant there with a test case; never write
   a LIKE for it elsewhere. The ops query is generated (`governingStaleOpsSql`): after a registry
   change paste the new output into the file (its test fails until you do).
2. **Re-discover.** `node projects/gap-map/scripts/meetings-rediscover.mjs --out results.json`
   (dry run) reads `GET /admin/meetings/rediscover-queue` in one call, up to `--limit` (1000; the
   list is recomputed on every call and reads ~940k rows, so never page it in small steps): each flagged government's homepage and up
   to 3 own-site meetings pages (its stale AgendaCenter page included: it may say where the meetings went), politely, for links into a platform we read that is not yet its
   source (AgendaCenter only on its own host). `--post --session <link>` posts each as an essentials
   research item (source `scan`: a link scan, no model; it never records a "none"; a `pending` meetings location at the platform's front page, the page
   that links it as evidence; a government's second link goes in the next file, as the route takes one
   government and category per file). Outcomes (`REDISCOVERY_OUTCOMES`): `new_platform`, `other_platform`
   (links a meetings platform we do not read: Granicus, BoardDocs, PrimeGov ...),
   `known_platforms_only`, `no_platform_link`, `unreachable`, `blocked` (robots or a wall: never
   worked around).
   **Discovery (no source yet):** `--scope no_source` reads every government with a found website
   and no meeting source of any status (`?scope=no_source`, core `discoveryTargets`; ~22,700 on
   2026-12-21), most populous first, the same way. Run it in chunks (`--limit M`; background jobs
   stop at 2 h): the summary's `next` is where the next chunk starts (`--after <cursor>`: keyset,
   so governments that gain a source mid-run skip nothing; `null` when the queue is read). The
   summary counts proposals per platform and governments per unread platform.
   **The whole discovery as one job:** `ADMIN_SECRET=proxy-injected node
projects/gap-map/scripts/meetings-discover.mjs --state <file> --session <link> [--chunks N]
[--chunk 2500] [--max-minutes 105]` runs each chunk through scan (`--post`), verify (the pending
   meetings queue from the container, repeated while a pass is full), the source refresh of the
   locations confirmed since the chunk began (`since`; a full pass reads ~18k locations), the
   load of exactly the sources no load has read yet (`--since` two years back), agenda items for
   their unread meetings (AgendaCenter left out: gated) and the name screen (`--apply`). The state
   file holds each chunk's cursor, stage and counts plus the tally of platforms we do not read; run
   it again with the same file and it resumes at the stage it stopped in (core
   `meetings-discover.ts`). Nothing in it judges: verdicts are the verifier's. `--scope stale`
   runs the same stages over the stale queue (platform moves); one state file reads one scope.
   The loads read 3 hosts at a time: 8 overloaded D1 on 2026-12-21. Run it from the container
   (CivicClerk and Legistar refuse Worker IPs), not from a Worker cron.
3. **Then as for any location:** `essentials-verify.mjs --only-ids <new ids> --category meetings`,
   `POST /admin/meetings/sources/refresh {"after_id": <first new id - 1>}`, `meetings-load.mjs
--sources <new sources.tsv> --since <two years back>`.

The old source stays: its older meetings are still true. Showing only the current platform on the
town page is a page decision, not this flow's.

## Agenda items (Legistar, CivicClerk, eScribe, AgendaCenter PDFs)

What a meeting takes up and decides (migration 0024, `core/src/agenda-items.ts`; Desk ruling
`odw-agenda-finance-tables-approved`; research: Desk note `odw-depth-meeting-topics`). Built on the
meetings index: only meetings already in `meetings` are read. Titles, numbers, matters, outcomes,
named votes and file links only; never item text beyond the title, never document text.

**AgendaCenter (agenda PDFs).** Read only with `--platform agendacenter`: the
loader fetches `meetings.agenda_url` (downloads stop at `MAX_AGENDA_PDF_BYTES`, 20 MB: `too_large`;
an HTML answer is `not_pdf`), reads the PDF **in the container** (`readAgendaPdf`,
`@gap-map/core/agenda-pdf`, pdf.js; the api never reads a PDF and must not import that entry point:
`agenda-pdf-boundary.test.ts`), and posts its reading (`AgendaPdfPost`: outline items only, the PDF's
sha256/size/pages, the parser version) to `POST /admin/agenda-items/responses` like any other answer.
The reading is the stored snapshot; the PDF is not stored (Desk ruling `odw-agendacenter-gate`:
raw PDFs only for a local dev set). A parser fix reaches stored rows by re-running the loader
(AgendaCenter is not a reshape platform). Scans (`no text layer`) and unnumbered agendas or notices
(`no numbered items`) are recorded `parse_failed`. `--ids <file>` limits a run to listed meeting ids
(a pilot); `--tenants/--out` dry runs keep the PDFs locally as the dev set. Only
items read by a version in `AGENDA_PDF_CHECKED_PARSERS` (`core/src/agenda-crosscheck.ts`) are
published, labelled `read_from_pdf`; the fact finder leaves them out. A new parser version's items stay
unpublished until it passes its own blind check (95% of items, and what the agendas are missing) and is
added to that list, with `AGENDA_PDF_CHECK` updated.
**It refuses rather than guesses** (`AGENDA_PDF_DOUBTS`): any sign that a title was cut, a list was
missed or an entry has no number refuses the whole agenda (`parse_failed`, "layout not read: ..."), about
one agenda in six is accepted. Blind check of 2026-12-23 (docs/audits/agendacenter-rules-2026-12-23): 99
of 100 items right, 36 of 37 agendas with no business entry missed. **Always judge both**: the items
returned, and what each accepted agenda is missing. The first round passed on items (97 of 100) while
16 of its 57 agendas missed entries. After any rule change bump the parser version and check agendas no
one has opened. **Load** (chief, 2026-12-23), under the run marker, outside the daily jobs:
`agenda-items-load.mjs --platform agendacenter --pending --backoff --max-minutes 110 --oldest-first`
(60 days back plus upcoming; run it again until nothing is due), then the small places that still have
nothing, `--platform agendacenter --pending --backoff --max-minutes 110 --since 2026-01-01
--first-only --max-population 9999` (newest first, one readable agenda per government). A PDF read
after its meeting, or refused by this same parser version, is not fetched again; one read before its
meeting is, after `AGENDA_PDF_RECHECK_DAYS`; a new parser version asks for the refused ones again. Public
wording: "items we could read; the agenda may list more", never "the agenda".
**AI reader** (`--reader ai --budget-usd N`, `.claude/rules/ai-readers.md`): the same PDFs read by
Workers AI in the api (`POST /admin/ai-read/agenda-items`); every item is copied from cited lines
(dropped otherwise) and carries page, lines and an evidence band. Dry runs need the admin key and
also write `<meeting>.ai.json` and `<meeting>.lines.json` (the hand check's input). Loading needs the
chief's go-ahead and a hand check per the rule.
Before its first request the loader (`meetings-load.mjs` too) asks which AgendaCenter sites refused any reader of ours
(`lib/refusing-sites.mjs`) and leaves them out: it says how many, records nothing, and their meetings
stay due. When the look-up fails it asks no site.

1. **Load.** `ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/agenda-items-load.mjs
[--since YYYY-MM-DD] [--until YYYY-MM-DD] [--platform legistar] [--state CO] [--pending]
[--max-votes 60]` lists the meetings to read (`GET /admin/agenda-items/meetings`: on an
   agenda-item platform, in the window, not cancelled or withdrawn, source not `shared`), fetches
   each meeting's items with the meetings loader's etiquette and posts the raw response to `POST
/admin/agenda-items/responses` (stored under `sources/agenda_items_<platform>/` + `source_snapshots`,
   then shaped). Legistar roll calls are one request per item with a recorded result
   (`/eventitems/<id>/votes`, stored under `agenda_votes_legistar`), at most `--max-votes` per
   meeting (the rest are counted as `votesSkipped`; the roll-call pass in step 4 reads them). CivicClerk items are keyed by the event's `agendaId`, which the index does not store:
   the loader reads the city's event listing right before its first meeting, only for the days its
   meetings to read span (all 285 stored `agendaId`s checked on 2026-12-22 were unchanged, but a listing
   also shows a deleted event, so it is still asked;
   an event missing from it gets the city one listing of the whole window). Window defaults: 60 days back,
   30 ahead. `--pending` skips meetings read 14 days or more after they were held (`AGENDA_SETTLE_DAYS`: outcomes and roll calls arrive with the minutes, so earlier reads do not settle a meeting). Walls, robots and
   HTTP errors are posted as failures (`flow_runs` flow `agenda_items_load`, subject
   `meeting:<id>`); never worked around. Different hosts are read side by side (`--hosts`), one
   request at a time per host; Legistar is one host, so it is the slow part (2 s a request).
   Many AgendaCenter sites share a server (524 of 2,249 one address, 2026-12-24): each server also
   gets at most one request every 2 s, and one vendor's block about 60 a minute (`scripts/lib/agendacenter-pace.mjs`).
   **Re-reads in chunks** (background jobs stop at 2 h): `--not-read-since <ISO time>` (the
   re-read's own start) skips meetings whose items were loaded since, `--max-minutes 110` stops
   starting new meetings in time and prints `stopped ... resume with the same --not-read-since`,
   and `--after-id N` starts past a meeting id (a `progress ... last N` line). It does not
   start beside the roll-call pass (**Run marker**): one client on webapi.legistar.com at a time.
2. **Dry run first** (no admin key, except for Legistar and AgendaCenter; nothing written but refusals): `--tenants tenants.tsv --out DIR` with lines
   `platform<TAB>tenant`; meetings come from each tenant's own listing (`--per-tenant`, most recent
   with an agenda); read `DIR/summary.json`.
3. **What is kept** (`parseAgendaItems`): only items the platform numbers (`isItemNumber`: "2.13",
   "E.1", "(a)", "E.-1.", "VIII.h." (capitals over one lower-case mark), not bullets, times, "a.m." or "P.M.") or links to a matter. Section headers are rows whose number
   heads others ("2." over "2.1"), plus top-level rows with no matter and a heading-like title (ALL
   CAPS, ≤ 60 characters, no digits) in an agenda that has sections; their title becomes the items'
   `section`. A Legistar row naming a group of items (`looksLikeItemGroup`: "Action Items",
   "Information Items", "Consent Agenda") is a heading in any agenda, sectioned or not (Dane Co's
   "D. Action Items"). Legistar also prints headings as rows of their own (`runningHeadings`, read
   in `EventItemAgendaSequence` order): an unnumbered row with no matter and no result whose title
   is a heading (ALL CAPS, or a short name with no digits that is not a sentence; not "Page Break")
   is the `section` of every row after it until the next heading (Riverside's "COMMUNICATIONS"
   over 8–14); a numbered one heads only the unnumbered matters after it, up to the next numbered
   row, and is then a heading, not an item (Dane Co's "E. Referrals", Washoe Co's "4. APPROVAL OF
   MINUTES"). A slot for speakers ("PUBLIC
   COMMENT", "OPEN FORUM", "COUNCIL COMMENTS") heads only the comment period, its speakers and letters
   received; other business after it takes the part of the agenda printed right above the slot, or none
   (`docs/audits/legistar-speaker-slots-2026-12-22.md`). A section from the numbers wins; a heading of letters heads the same letters with
   digits run on (Baldwin Co's "ES" over "ES1"). Restarted numbering ("G." then "1.", "2.";
   Ledyard's "VIII." then "1.") makes a section only of a row that is not decided and not an act
   (`ACT_RE`: "4. Adopt Agenda" heads nothing, Vicksburg), except that a decided row heads a run that restarts in another kind when its own numbering resumes after the run (Kane Co's "6. Executive Session", passed, over "A.", "B.", then "7."): it stays an item with its result; roman numerals are their own kind in an
   agenda that prints "II". A Legistar row with no `EventItemAgendaSequence` is the minutes': in a
   sequenced agenda it is dropped unless it records a result, a pass flag or an action that decides (`outcomeFromAction`); an action name alone ("amended", "Cosponsor added") is none (Dane's minutes-only documents go;
   Round Rock's second-reading adoption stays). CivicClerk sections are its `isSection` rows, except numbered ones with nothing under
   them in an agenda without real sections (Parker CO's advisory boards): those are its items. A
   CivicClerk row with nothing under it and a motion of its own is an item, never a heading
   (Hilton Head's "8. Adjournment"; 423 such rows with 2,614 votes had been superseded). So is a row
   with a vote and no number at all (Gulfport's "Agenda Order"), an empty section row with a file number or a
   published file, and an empty section-named eScribe row with files (Beaumont CA's "CITY TREASURER REPORT"):
   all three vanished before 2026-12-25. A section's name beside a file
   number other rows carry too stays a heading. A
   CivicClerk row that groups numbered or filed rows and decides nothing (no motion, result, published file or description; an ALL CAPS name or ≤ 4 words with no digit) is a heading (St. Lucie Co's department rows "11.A PUBLIC WORKS"; Grove City's "C.1 City of Grove City"). So is a longer name that can only head a list ("Consider the following ...:", "Consent Items (9.B.1 - 9.B.14)", "Report from the ... Committee"), and a section name on a closed list ("Minutes", "Bills & Claims", "Other - Consent") over rows with a file number and no outline number: those rows were dropped as its labels before 2026-12-24 and are its items. Read blind on fresh meetings: 41 of 41 such headings right; when unsure the row stays an item (31 of 79 kept rows read as headings), and a heading with nothing under it always stays, or its text would vanish. Where the nearest section name would leave an outer one nowhere in the meeting, the section reads both ("Liquor Licenses: 1. Renewals", `withOuterHeadings`; chief's ruling 2026-12-24). A row named only like a file label ("Exhibit", "Attachments", "Staff Report"), with no rows under it and no motion, is not an item (Limestone Co's "5.a Exhibit"). A list
   pasted into a CivicClerk name is not part of the title (Winnebago). A child whose own outline
   number already carries its parent's is not prefixed again (Bethel's "4.1" under "4.", not
   "4.4.1"). A
   CivicClerk row nested under an item takes that item as its `section` (Amarillo's "4.1" under "4.
   Discussion Items"). HTML entities in titles are decoded (`&rsquo;`, `&ndash;`, `&sect;`, ...).
   An eScribe page with no item markup is a layout we do not read (`parse_failed`), not an empty
   agenda. Items a later successful read no longer lists are marked, never deleted (migration 0025: `superseded_at`, `superseded_reason` `not_listed`, `superseded_snapshot_id` = the read's snapshot); an item listed again is unmarked; a read listing nothing marks nothing. Every reader (status, any export) skips marked rows. After a parser fix, re-read the affected meetings (without `--pending`) so old rows get marked.
4. **Outcomes and votes.** Legistar `EventItemPassedFlag` 1 → `passed` unless the action puts the item off (`isDeferralAction`: held, hold, tabled, continued, referred, ... → none; Milwaukee's flag-1 "HELD TO CALL OF THE CHAIR"), 0 → `failed`; with no flag, the action text decides (`outcomeFromAction`: "approved on the Consent Calendar" → `passed`, "denied" → `failed`; tabled, referred, withdrawn, received and filed → none; `outcome_raw` = `action: ...`; the roll-call pass skips these, Legistar recorded no vote on them); CivicClerk's
   minutes motions: `passFail` 1 → `passed`, any other non-zero → `other` (its meaning is not
   verified); a consent motion on a section ("Approve Consent Agenda Items 4A through 4J") gives every item under it without a motion of its own that result and those named votes (other section motions, "Close the public hearing", are not passed down; with several motions, or one that leaves items out, an item takes those that name it, else the one on the whole section, else none; a motion counts only when all its words are read, so a wording not known gives no result: add it, with a test, to `core/src/consent-motions.ts`); eScribe's agenda view records none. **An outcome is the motion's, not the item's**: a passed motion to deny is stored `passed`. Never print it alone: use `outcomeSentence`, or `outcomeReading` before saying an item passed (`core/src/agenda-outcome.ts`; measured in `docs/audits/agenda-outcome-2026-12-23/`). Votes: `AGENDA_VOTE_VALUES` from the platform's
   value (`vote_raw` keeps it); CivicClerk lists names per motion (`motion_seq`); a re-read replaces an item's CivicClerk votes
   (corrected minutes), and a Legistar roll-call post replaces that item's roll call (an empty one never erases it).

   **Vote values** (`core/src/vote-values.ts`): `normalizeVote` is an exact lookup in a registry
   (`VOTE_RAW_CLASSES`; ASCII case and outer spaces folded), not a pattern. A value it does not
   know still reads as `other` but is reported: ops query `vote-raw-values` lists every stored
   value; its fixture (`__tests__/fixtures/vote-raw-values.json`) feeds a completeness test. To
   add a value: add it to `VOTE_FORMS`, refresh the fixture, then re-normalize stored rows from
   `vote_raw` with the SQL `node projects/gap-map/scripts/agenda-votes-renormalize.mjs --dry-run`
   (then `--apply`, then `--unknown`) prints, run through `d1_database_query`. The UPDATE is
   idempotent; re-run it after any pass that wrote votes with an older build.

   **Whose roll call** (migration 0026): Legistar's `/eventitems/<id>/votes` can answer with a
   roll call taken on another item (`VoteEventItemId`). Each vote keeps the requested item and
   records `source_vendor_item_id` and `attribution` (`AGENDA_VOTE_ATTRIBUTIONS`): `direct` (its own
   item, or none named), `inherited` (another item of the same meeting: a shared consent vote,
   live like CivicClerk's), `misattributed` (an item not in that meeting's items: kept as evidence,
   skipped by every reader through `LIVE_VOTE_SQL`). NULL (CivicClerk, not yet re-shaped) reads as
   live. Every new read classes its votes; to re-class stored ones from their raw answers (no
   refetch, no deletion) run `ADMIN_SECRET=proxy-injected node
projects/gap-map/scripts/agenda-votes-attribution.mjs [--examples FILE]` (dry run) and then with
   `--apply` (`POST /admin/agenda-items/votes-attribution`, dry run by default, ≤ 50 items a call).
   Any reader of `agenda_item_votes` must filter with `LIVE_VOTE_SQL`.

   **Officials roster** (migration 0027, `docs/research/officials-roster/README.md`): roll-call
   names link to `officials` (one government each) through `official_vote_names`. Load with
   `POST /admin/officials/load {phase, after_id, limit, dry_run}` (core `loadOfficials`; dry run by
   default, ≤ `MAX_OFFICIALS_LOAD_PAGE` units a call, page on with `after_id = nextAfterId`), for
   each phase in `OFFICIALS_LOAD_PHASES` order: `legistar_votes` (VotePersonId from stored votes
   answers), `legistar_items` (mover/seconder ids from items answers), `civicclerk` (names only).
   Reads stored data only; re-running changes nothing. **Run each Legistar phase twice**: a
   surname- or initials-only name ("Mayor Lago", "J. Smith") links only through a person id some
   page already tied to a full name, so the first pass's `reviewAwaitingId` overcounts; the second
   pass's is what is left. `conflicts` counts names seen under two person ids (two people): they
   stay `review` until a person settles them. Never write `official_*` rows by hand except
   `match_rule = 'reviewed'`, which the loader never overwrites and never creates an official or
   claims an id for; review rows wait for a vendor id, a roster page or a person.

   **Offices and terms** (`official_terms`, core `official-terms.ts`): `ADMIN_SECRET=proxy-injected
   node projects/gap-map/scripts/officials-terms.mjs --client <one>` first, then `--all` (shaping
   is a dry run until `--write`; `--shape-only` re-shapes from stored answers with no request to
   Legistar). It fetches each client's `/bodies` and `/officerecords` (only `legistarRosterUrl`'s
   URL, whose `$select` names no contact field; ≥ 5 s apart, robots honoured, stops at the first
   429/5xx), posts each raw page to `POST /admin/officials/roster-answer` (stored in R2 +
   `source_snapshots` as `legistar_bodies` / `legistar_officerecords`; any other URL, or a row
   with a field outside the `$select`, is refused and nothing is stored), then `POST
   /admin/officials/terms {client, dry_run}`. A record becomes a term only for the official its
   person id is tied to in `official_vendor_ids`; a new official is created only for a seat on the
   Primary Legislative Body the record states is held today, in a one-government client, with a
   full name no other official there has. Everything else is counted in `unlinked`
   (`ROSTER_UNLINKED_REASONS`). Dates as stated; `end_date` is never inferred. Terms do not
   verify an official (a later step).

   **After a Legistar or CivicClerk parser fix, re-shape from the stored answers** — never
   re-read the platform for it. Measure first: replay stored answers old vs new parser (`GET
   /admin/agenda-items/snapshot/:id` returns one stored answer) and hand-read a random sample of
   the changes, counting per tenant the rows whose section is lost or moved. Then `ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/agenda-items-reshape.mjs
   [--platform legistar|civicclerk] [--samples FILE] [--keep-dropped] [--kept-ids FILE] [--ids FILE]` (dry run: meetings and rows that would change, sample rows) and with
   `--apply --gate FILE`. **The gate (every reshape):** the dry run returns every row whose section
   is lost, moved or gained and every row dropped or listed, prints them per tenant, and with `--gate FILE` writes them with a seeded
   sample of each kind (`RESHAPE_GATE` in `core/src/reshape-gate.ts`: 30 a kind, or all when fewer,
   one tenant after another so a big one cannot fill it). Read each sampled row in its whole stored
   agenda and set `verdict` to `right` (lost: the old section was not the item's; moved and gained:
   the new one is; dropped: the row is no item; listed: it is one, under the right section) or `wrong`. `--apply` posts the file to `POST /admin/agenda-items/reshape/gate`,
   which refuses it unless the sample is the one its seed draws, every row is judged and each kind is
   at least 95% right, and stores it in R2 (`gates/agenda-reshape/<sha256>.json`). The write itself is
   gated: `dry_run: false` needs that `gate_id`, and a meeting with any section change, dropped or
   listed row the gate does not hold, row by row, is not written (409: dry-run and judge again).
   `--ids FILE` (one meeting id a line) limits a run to those meetings: the gate keeps the list, and an apply
   without the same list is refused.
   `flow_runs.detail.gate` names the gate of every reshaped meeting. Not gated: a row that changes
   only its number, title, tags or files. One wrong pattern in one tenant is a parser
   bug even when the gate passes: fix it and dry-run again. The reason: on 2026-12-21 a reshape took
   47 right sections off Fontana CA rows, and the totals did not show it. Keep the gate file out of
   git. `--keep-dropped` is the no-drop mode (`keep_dropped`): rows the new parse no longer lists stay
   live and are counted as `rowsKept` (ids to `--kept-ids`), so a fix that turns items into headings can be
   applied without dropping anything. They stay live until a later read or a reshape without the flag
   supersedes them (final meetings are rarely re-read), so keep the ids file. The script probes the api
   first and stops if it has not been redeployed. Apply it (`POST /admin/agenda-items/reshape`, dry run by default, ≤ 25 meetings a call,
   resumable with `--after-id`). It re-parses each meeting's latest stored items answer (same
   snapshot), only for answers already final (read `AGENDA_SETTLE_DAYS`+ after the meeting; the
   rest are the loader's `--pending`), logs flow_runs method `reshape` (never `items`), and never
   touches Legistar roll calls (CivicClerk votes come in the same answer and are re-written from
   it). Never run it while a full (non-`--pending`) Legistar loader run is going:
   a read landing between its select and its write would be overwritten by the older answer.
   **CivicClerk verdicts over a reshape** (`core/src/agenda-verdict-carry.ts`): a changed meeting
   keeps its cross-check verdict only when it was current, names the raw answer the reshape reads
   (`treeSnapshotId`), and every live item has the same number, title and own heading. It is recorded
   as a new `agenda_crosscheck` row, method `carried`, with `carriedFrom` (the original check's id and
   date). It is not a new check: date a verdict with `verdictCheckedAtSql`, never `ran_at`.
   Any other changed meeting becomes `not_checked`: run the cross-check after the reshape. The totals
   print `verdicts` by fate and `droppedByReason` (`DROP_REASONS`; the gate file has each dropped
   row's reason and title).
   **Busy database:** `--apply` pauses 2 s after each page that wrote (`--pause-ms`). When D1 is
   overloaded, a run waits a minute, and stops at the third time. Go on with `--after-id`
   (`--apply`) or `--resume PARTIAL_GATE --gate NEW_FILE` (dry run; the gate file is saved every 10
   pages). A carry is recorded before the items are written, so a write that fails part-way finds it
   again when the page is repeated.
   **Known misreads of the vote rule** (`approvedByVote`; blind read of 120 rows on 2026-12-24, 117
   right): `passed` can be wrong when (1) the motion is recorded on the wrong row, e.g. minutes that
   carry another item's motion, or a roll call saved as a vote to "approve"; (2) a bare "Approved"
   may have approved what the item's text recommends, such as a continuance.

   **Daily re-read** (outcomes and roll calls arrive with the minutes): one command, nothing to
   judge. `ADMIN_SECRET=proxy-injected GAPMAP_API_URL=... node projects/gap-map/scripts/agenda-reread.mjs`
   (build core first; run it as a background command, it can take almost two hours). It reads the
   meetings held 14 to 42 days ago with no read since they settled, then runs the name screen
   whatever the load did, and its last line is the report: send that line. It reads the oldest
   meetings first (`--oldest-first`), with Legistar always in one of the three slots, and prints a
   `progress` line every 3 minutes. Rates on 2026-12-22: about 4 s a CivicClerk meeting (two slots),
   and 20 s a Legistar one (7 roll calls): a normal weekday takes 10 to
   20 minutes, and a backlog of 900 Legistar meetings three daily runs. `PROBLEM` (exit 1) means
   someone has to look. Exit 3 means it did not start because another long run is on
   (**Run marker** above) or wrote in the last few minutes. To resume, run it again, the same day or the next. A platform
   that refuses us (403, 429, a challenge: 3 clients in a row that let us in before, 5 when that is
   not known) is asked no more in that run (core
   `platform-refusal.ts`, in every loader and the roll-call pass; `meetings-discover.mjs` then ends
   after its name screen): never retry it another way. It is one `flow_runs` row, flow
   `platform_refusal`, subject the platform; no source gets a failure, a hold or a mark for it, and
   their pages keep their honest last-read date. A client's own refusal is recorded only once the
   platform has answered another client after it. **Legistar** is one host for all its clients
   (`core/src/client-refusals.ts`): a client that answers 401 or 403 is written down at once and left
   alone by every reader for 30 days, and 5 different clients in one run, any 429 or a refused
   robots.txt close the host to every reader for 30 days (chief, 2026-12-24). Only when the principal
   has decided it, such as with the vendor's permission, `POST /admin/meetings/platform-reopen
   {platform: "legistar", reason}` ends that early; never to try again. **After a closing**, once the
   meetings reload has read the lists, read the agendas the daily window has passed by, once:
   `agenda-items-load.mjs --platform legistar --pending --backoff --oldest-first --span 50000
   --since <42 days before the closing> --until <43 days ago> --max-minutes 100` (closing of
   2026-12-24: `--since 2026-11-10`); repeat until nothing is left, then
   `agenda-name-screen.mjs --apply`. A client that refused the last time too is
   closed for 30 days again and does not count toward the 5. The queues leave them out, and each loader
   reads `GET /admin/meetings/client-refusals` first. **AgendaCenter** clients are read on their own
   websites, so each site speaks for itself (chief, 2026-12-24): any 401, 403, 429 or challenge, on a
   page or on robots.txt, closes that site's AgendaCenter for 30 days in the same way, and never the
   platform (refusals in a row, as above, still end the run, and each of those sites stays closed). It
   is noted for the host too (flow `site_refusal`, `core/src/site-refusals.ts`), so no other reader asks that website. Without the api key neither platform is asked, dry runs included. Hand
   checks (`check-fetch`, `check-harness`) and `packet-minutes.mjs` keep both rules, for `/AgendaCenter` pages only. A refusal
   found in the log later: `POST /admin/meetings/client-refusal` with its time in `at`. A 401 or 403
   on a robots.txt is a refusal on every platform, and each run prints how robots.txt answered. A meeting that keeps failing, or
   that CivicClerk keeps listing with no agenda (`no_agenda`) or not at all (`not_listed`; both logged with status `no_agenda`, not as failures), is
   asked for again after 1, 2, 4, 8, then 16 days (`--backoff`). `--count` lists what is due and
   asks no platform. The rules are in `core/src/agenda-reread.ts`.
   **Catch-up**: the window ends 42 days back, so the past meetings of a government listed for the
   first time were never read (12,433 on CivicClerk at 175 governments on 2026-12-24, listed after
   the first load of early December). When the daily load ends well, the same command now gives up
   to `CATCH_UP_MAX_MINUTES` (30) to `agenda-items-load.mjs --catch-up`, first `--platform escribe`,
   then `--platform civicclerk`: meetings since 2026-01-01, older than the window, with an agenda
   link and never asked about, the biggest governments first. For a large backlog run it by itself
   with `--max-minutes`; repeating it goes on where it stopped. All of a platform's cities are asked
   as one server (one request every 2 s), and the first refusal or the first "database is
   overloaded" ends it (exit 1). The client that refused is left out for 30 days, so the next run
   gets past it; a server error is tried on three days, any other answer counts as asked. Legistar
   has the same gap (3,656 meetings) and is left out: it refused us on 2026-12-23 (chief).
   The same scheduled session then runs `agenda-crosscheck.mjs` (item 10 below): a re-read makes a
   meeting's verdict stale, and nothing else compares new meetings with their agendas. None ran from
   2026-12-06 to 2026-12-23 and 5,334 meetings were waiting. Its last line is a report too.

   **Roll-call pass** (Legistar), for the roll calls the loader's cap leaves out:
   `ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/agenda-rollcalls.mjs` with
   `[--max-minutes 50] [--state CO] [--since D] [--until D] [--limit N]`. One request per item at
   2 s on webapi.legistar.com (~1,700 an hour; ~15,000 were left after the first load). Its cursor
   is D1: `GET /admin/agenda-items/rollcalls` lists decided items with no votes and no settled
   `votes` read (detail `item`; an empty read counts once made `AGENDA_SETTLE_DAYS` after the
   meeting), so a pass stopped anywhere (Ctrl-C, `--max-minutes`, a runner timeout) restarts where
   it left off, from any machine. Failed reads are offered again after `ROLLCALL_RETRY_DAYS` and
   dropped after `ROLLCALL_MAX_FAILURES`. A wall or a robots.txt that disallows us stops the pass
   (exit 1); ten no-answers in a row stop it too. `--items FILE` (meeting_id, tenant, EventItemId
   per line) reads exactly those; with `--out DIR` it is a dry run (nothing posted; resumes over
   DIR).

5. **Files.** Legistar and eScribe give lasting links. CivicClerk item files are served only as
   signed links that expire within a day: `agenda_item_attachments.url` is NULL there, the name and
   CivicClerk's id are kept.
6. **Type and topic** (`tagAgendaItem`, tagger `rules-v1`): the platform's matter type, then the
   research's keyword rules. Held-out accuracy in the research was about 71% (type) and 67% (topic):
   use them to sort and filter, never publish them as fact. `topic_tag_source` is not published;
   a better tagger writes its own source name and the rules never overwrite its tags; rules tags
   (`rules-*`, `matter_type`) are re-computed on every read, so a new rules version re-tags. No LLM or
   Anthropic API calls (principal's ruling: no credits).
7. **Measure** with `GET /admin/agenda-items/status` (read-only), one part a request: the bare URL
   lists the part URLs; fetch each. `part=platform&platform=<p>`: items of one platform (meetings,
   governments, matter-linked, outcomes, votes, files); `part=totals` (and votes by attribution);
   `part=tags` (by type and topic); `part=loads` (the last week's loads, meetings loaded vs
   meetings on these platforms); `part=crosscheck`. Never add a part that asks for all of it at
   once: the one-shot status took ~13 s of D1 time and answered 500 (tasks/odw-agenda-status-500).
8. **Hand checks** (a seeded sample read against the official agenda, whole record: a real item;
   number, title and section as the agenda prints them; outcome where stated). Fetch every page or
   document with `node projects/gap-map/scripts/check-fetch.mjs --out DIR URL...`, never curl: it
   reads robots.txt before each request and each redirect hop, waits ≥ 2 s per host and refuses
   what robots.txt disallows. Legistar's document hosts (`<client>.legistar1.com`,
   `legistar1/2.granicus.com`, its agenda and minutes PDFs) disallow every crawler: judge Legistar
   items through `webapi.legistar.com` instead (the meeting's full `/events/<id>/eventitems` for
   structure, the item's action and pass flag for outcome). CivicClerk agenda PDFs
   (`GetMeetingFileStream`) and eScribe meeting pages are allowed. A scanned-image PDF, or an item
   the published document does not show, is `unclear`, not right or wrong. Nothing from agenda
   items is published until a fresh 30-item check clears 95%; CivicClerk items are drawn only from
   meetings whose tree matches its agenda (step 10).
9. **Backfill after a rules change** (no refetch): `POST /admin/agenda-items/backfill {after_id,
limit, dry_run}` pages through stored rows (≤ 1,000 a call, repeat with `after_id` =
   `nextAfterId` until null), gives Legistar items with no result one from their stored action
   text, and marks eScribe empty section headings superseded (`empty_heading`: a top-level,
   matter-less row of a meeting that has sections, whose title is ALL CAPS or a section's name such
   as "Report of Committees", "Old Business", "Presentations"; never deleted). Never Legistar: a
   stored Legistar row cannot tell a department heading from a lettered section (Contra Costa,
   #245), so Legistar headings come only from a re-read through the parser. Run it with
   `dry_run: true` first and read the examples.
10. **CivicClerk cross-check** (`core/src/agenda-crosscheck.ts`). A CivicClerk tree is what the
    clerk built in the platform, and it can differ from the agenda the clerk published (Palm
    Beach's tree numbered an item 24 that the PDF printed as 10; San Juan Co WA's and Brooklyn CT's
    trees were unedited templates). `ADMIN_SECRET=proxy-injected node
projects/gap-map/scripts/agenda-crosscheck.mjs [--limit N] [--tenant T] [--ids FILE] [--all] [--max-minutes 100] [--count]`
    lists CivicClerk meetings with live items and a published agenda (`GET
/admin/agenda-items/crosscheck`, pending by default), fetches each `meetings.agenda_url`
    politely (robots first, one request at a time over all tenants, 2 s apart, ≤ 10 MB; the first
    refusal, or a database still busy after the retries, ends the run; never 03:45 to 06:45 UTC; `--ids
    FILE` reads the meetings it lists that are due, in its order, e.g. biggest governments first), takes the text out with
    `pdftotext -layout`, and posts PDF + text to `POST /admin/agenda-items/crosscheck`: the PDF is
    stored raw (`sources/agenda_pdf_civicclerk/` + `source_snapshots`), then judged. Verdicts are
    `flow_runs` rows (flow `agenda_crosscheck`, subject `meeting:<id>`): `match` (every live item's
    first 10 title words appear right after its number, and every numbered line of the PDF is a
    number the raw tree prints, read from R2), `mismatch` (misses listed in `detail`, up to
    `MAX_MISSING_LISTED`; verdicts before 2026-12-24 list 10),
    Number styles read alike (matcher v2): "(1)", "4.a" with no dot, "4a" = 4.a, "a Title"
    with a wide gap; a number at a column start counts whole only (Burlington's packet table); a
    file number may stand before the title ("4.a. 2027-107 Approval of Minutes"); a presenter
    column beside a title is read past; an item may sit under its section printed with no number
    (Delta Co, by its exact name, nearest heading only); a lone sibling printed less indented is
    passed over (Ascension). A PDF that prints no numbers still holds a numbered tree back: nothing
    there proves the tree covers the agenda (title-only reading was tried and dropped after review).
    Coverage reads every numbered line style above ("(3)", "4c.", "10 Title"), and leaves out
    (packet-sublists, 2026-12-03): lines before the tree's opening act (call to order, roll call,
    pledge, invocation; its line before every other row's) and after a line that is wholly its
    closing "Adjournment" (after every other row's line) - call-in steps, notices, packet pages -
    unless the line could be the agenda's own (before the opening act: any number when the tree
    numbers in digits; after: past the closing row's or the tree's highest number, in the closing
    line's style; a sub-number whose parent the tree numbers); and lines the row they are printed
    under (the nearest tree row above them in the PDF) holds: 4+ whole words in its name, or the
    line's list number ("2." / "6.3") right before its words in its name or description (not
    "Attachment 2 Grants"; not another row's quoted minutes), no text used twice. Never the start
    of a numbered row's title (Clovis: two permits printed, one in the tree), nor a number in the
    tree's own numbering at any depth ("3." beside VI.1, VI.2; "4.c" beside 4.a, 4.b). Every
    loosening has a test that a wrong tree is still refused. After a matcher change run with
    `--verdict mismatch` (only meetings whose latest verdict is a mismatch; a loosening can flip
    only those) or `--all` (a verdict names the tree, not the matcher).
    `template` (crosscheck-v2: the tenant's unedited agenda template, `isTemplateTree`: every
    item's title holds a blank - "held on \_\_\_\_", "MONTH DD, YYYY" - or is live word for word
    in ≥ 3 other meetings of the tenant, the read is a mismatch, and nothing of the tree is
    printed or a row holds a blank; a match is never a template; never publishable, counted apart
    from mismatches on `/status`),
    `unreadable` (a scan or empty shell), `fetch_failed`. Each verdict's `detail` also lists the
    raw tree's numbered topics with nothing under them and no item (`sectionOnly`,
    `sectionOnlyCount`: Ada OK's "5. Discussion of and action on appointment ..."): a `match`
    proves every stored item right, not that every printed topic is an item. Crosscheck-v2 also
    reads a number printed alone on its line over its title (Hamden CT; the title may be its own
    one-entry list, "1. May 13th, 2026"), and a time between number and title ("1. 5:15 PM Call
    to Order", Mitchell SD), a committee abbreviation before a restarting number ("B&G 1.",
    Brecksville OH; each such line must be one of the tree's items, and only when the PDF prints
    two or more), and a flat parent beside its child under an indented grandparent (Pinehurst NC);
    the CivicClerk parser drops rows named with no letter or digit
    ("\_\_\_\_\_\_", Watertown MA), so run the CivicClerk reshape (`POST
/admin/agenda-items/reshape {platform: "civicclerk"}`, dry run first) before re-checking. Each verdict names the tree it judged
    (`treeKey` = live items : newest item snapshot), so a re-read that changes the tree makes it
    stale. **The publishing gate** is `agendaItemPublishableSql(alias)`: every live
    item except AgendaCenter's from a reader that has not passed its check and those of a meeting whose latest verdict is `template`. Every
    export of agenda items must filter with it and show `agendaCheckSql(alias)` beside each item:
    the public `agenda_check` column (`AGENDA_CHECKS`: `matched`, `not_matched`, `not_checked`,
    `not_needed`, `read_from_pdf`), per item where the verdict names every miss, else per
    meeting. Nothing compares a new or re-read meeting by itself, so its items stay
    `not_checked`, and an unedited template among them is published, until the cross-check runs. `GET /admin/agenda-items/status?part=crosscheck`
    reports verdict counts and publishable items by platform under `crosscheck`. After a
    CivicClerk re-read or reshape, run the cross-check again (pending picks up the changed trees). Publishing
    itself is the principal's decision.

## What not to do

- Do not mark a location confirmed from the detector: it measured recall 0.61 / precision
  0.66 on the pilot. Verification (fetch the target, check its content) confirms it.
- Do not read "rejected" as "the category is absent": it rejects one proposed page only.
- Do not record an absence from a blocked or partial crawl.
- Do not treat a crawl absence as proof, or record a research "none" without searching the site:
  `confirmed_none` is a claim the directory publishes.
- Do not change detector rules without running `essentials-pilot.test.ts`; raise its floor
  when accuracy improves, never lower it to make a change pass.
