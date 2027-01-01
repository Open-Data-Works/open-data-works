# Verification: a guess becomes a fact

Part of the civic-essentials skill. The layer rule and the etiquette rules in `SKILL.md` apply here too. A name this page does not explain is in the table there.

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
