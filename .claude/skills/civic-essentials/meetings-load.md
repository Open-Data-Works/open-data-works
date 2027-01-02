# Meetings index: load, daily reload, platforms, platform moves

Part of the civic-essentials skill. The layer rule and the etiquette rules in `SKILL.md` apply here too. A name this page does not explain is in the table there.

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
