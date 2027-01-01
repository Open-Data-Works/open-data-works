# Website verification and audits

Part of the ops-admin skill. How to run a query, definitions and admin keys are in `SKILL.md`.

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
