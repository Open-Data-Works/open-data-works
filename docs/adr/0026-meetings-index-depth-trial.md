# ADR 0026: Meetings index depth trial — vendor census, next platforms, trial plan

**Status:** Proposed · **Date:** 2026-12-01
**Builds on:** meetings index v1 (migration `0020_meetings.sql`, approved 2026-11-26 in
`docs/decisions.md`; `core/src/meetings.ts`; `scripts/meetings-load.mjs`; the "Meetings index"
section of `.claude/skills/civic-essentials/SKILL.md`), `.claude/rules/sources.md`, Desk ruling
`odw-robots-vendor-portals`, Desk ruling `odw-meetings-tables-approved` (2026-12-01: the principal
approved additive new D1 tables for the meetings index; no changes to existing tables).
**Corrected 2026-12-23:** the Municode Meetings and iQM2 rows below; see "Correction, 2026-12-23".
**Design only.** No migration file, code or data writes in this ADR. The migration it describes is
approved in scope; the trial runs after it merges.

---

## Context

The principal chose the meetings index as the first depth trial (2026-12-01). Meetings index v1
already exists: tables `meeting_sources` and `meetings` (metadata and links only), parsers for
Legistar, CivicClerk and CivicPlus AgendaCenter, and a polite loader that stores every raw response
in R2 + `source_snapshots` before shaping it. This ADR does not re-propose v1. It measures where v1
stands, sizes what is left, and proposes a two-week trial that turns v1 into something we can
publish and keep fresh.

### What is live (read 2026-12-01, read-only admin endpoints)

| Platform     | Sources (`GET /admin/meetings/sources`)                 | Last loaded   |
| ------------ | ------------------------------------------------------- | ------------- |
| Legistar     | 127 (121 active, 6 failing)                             | 2026-11-26/27 |
| CivicClerk   | 302 (all active)                                        | 2026-11-26/27 |
| AgendaCenter | ≥ 500 (page cap; 498 active, 2 failing, 2 never loaded) | 2026-11-26    |

- **No reload since the first load.** Nothing schedules `meetings-load.mjs`; every source is 5 days old.
- **Sources lag the confirmed locations.** The release export lists 180 Legistar, 426 CivicClerk
  and 1,879 AgendaCenter meetings locations; the sources table has 127 / 302 / ≥ 500. A
  `--refresh` has not run since layer 2 added them.
- **We cannot count `meetings` rows without D1.** There is no read-only status endpoint for the
  index, so meeting counts, the share with an agenda link and per-platform failure reasons are
  unknown today.

## Vendor census

From the release export (`GET /admin/export/page`, 38,736 governments, 2026-12-01): 17,128
governments have a confirmed meetings location. Each
government has **one** meetings URL, often its own page that links or iframes the vendor, so vendor
counts are lower bounds (Granicus most of all: its archive is usually iframed). "People" sums
each government's population, so a county and its cities count twice (total 436.7M); use it to
compare rows, not as a share of the US.

| Where the confirmed meetings page lives       |   Govs | People | Share of govs |
| --------------------------------------------- | -----: | -----: | ------------: |
| Self-hosted page on the government's site     | 14,410 | 292.2M |         84.1% |
| CivicPlus AgendaCenter (`/AgendaCenter`) — v1 |  1,879 |  57.4M |         11.0% |
| CivicClerk (`*.portal.civicclerk.com`) — v1   |    426 |  22.1M |          2.5% |
| Legistar (`*.legistar.com`) — v1              |    180 |  49.6M |          1.1% |
| CivicPlus Archive Center (`/Archive.aspx`)    |     79 |   1.9M |          0.5% |
| Swagit (video archive)                        |     48 |   5.3M |          0.3% |
| BoardDocs                                     |     30 |   0.7M |          0.2% |
| PrimeGov                                      |     25 |   3.9M |          0.1% |
| Municode Meetings                             |     19 |   0.3M |          0.1% |
| eScribe                                       |     18 |   2.4M |          0.1% |
| NovusAGENDA                                   |     10 |   0.8M |          0.1% |
| Granicus, iQM2, Diligent                      |      4 | < 0.1M |             — |
| iCompass / CivicWeb                           |      0 |      — |             — |

v1's three platforms cover 2,485 governments (14.5%) and 129.1M people (29.6% of the population
with a meetings page). **Self-hosted pages are the bulk: 84% of governments, 67% of people.** Their
URLs are heterogeneous: 683 are CivicPlus numbered pages (`/129/Agendas-Minutes`), 195 Vision
`index.asp`, 800 static `.html`, ~134 WordPress-like, and 12,810 other paths
(`/government/...`, `/agendas-minutes`, `/meetings`).

## Vendors: access, robots and terms (sampled live 2026-12-01, our User-Agent)

| Vendor                   | Access                                                                                           | robots.txt for us                                                                             | Fields                                                                                                      | Verdict                                                                                                                                                                |
| ------------------------ | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Legistar                 | `webapi.legistar.com/v1/<client>/events` OData JSON, anonymous (San José, Monterey, Kane: 200)   | 404 (none)                                                                                    | 23: body, date, time, location, agenda/minutes file, video path, `EventLastModifiedUtc`, detail URL         | v1. Incremental by last-modified. Token clients (NYC) are a wall: skip                                                                                                 |
| CivicClerk               | `<tenant>.api.civicclerk.com/v1/Events` OData JSON (Los Altos, St Lucie: 200 from the container) | `Allow: /` for `*`; `Content-Signal: search=yes, ai-train=no`; AI crawlers disallowed by name | 102: name, category, start, agenda/minutes file objects, published files, YouTube id, location, `isDeleted` | v1. Refuses Worker IPs: load from container/CI. Our use is a link index (search/reference), never training. CivicPlus API AUP bans "excessive" calls: stay incremental |
| AgendaCenter             | HTML on the government's own host; file URLs `_MMDDYYYY-<id>` (Alhambra: 200, 460 KB)            | the government's robots                                                                       | board, date (from file URL), agenda/minutes links                                                           | v1. RSS unreliable. Largest page weight                                                                                                                                |
| eScribe                  | `POST /MeetingsCalendarView.aspx/GetCalendarMeetings` JSON (Hollister: 200)                      | 404 (none)                                                                                    | name, start/end, location, type, `MeetingDocumentLink` (agenda PDF/HTML, video), detail URL                 | **Add next.** Clean JSON, 18 govs / 2.4M, no schema change                                                                                                             |
| CivicPlus Archive Center | HTML on own site (`Archive.aspx?ADID=`)                                                          | the government's robots                                                                       | document title + link; date in title                                                                        | Phase 2, with the self-hosted extractor                                                                                                                                |
| Swagit                   | HTML video archive (`*.new.swagit.com/views/N`, Carmel: 200)                                     | default file, nothing disallowed                                                              | video links, titles with dates                                                                              | Phase 3: `video_url` enrichment only                                                                                                                                   |
| NovusAGENDA              | ASP.NET postback pages                                                                           | 404 (none)                                                                                    | HTML table behind postbacks                                                                                 | Defer: 10 govs, fragile, fake-tenant shells seen                                                                                                                       |
| Municode Meetings        | Drupal HTML, one page per meeting                                                                | `Crawl-delay: 15`                                                                             | title, body, files                                                                                          | Skip: ruling `odw-robots-vendor-portals` (403 to our UA earlier; Madison AL answered 200 today — revisit only through the chief)                                       |
| PrimeGov                 | —                                                                                                | `User-agent: * Disallow: /`                                                                   | —                                                                                                           | Skip (robots)                                                                                                                                                          |
| Granicus ViewPublisher   | —                                                                                                | `User-agent: * Disallow: /` (San José, San Diego)                                             | —                                                                                                           | Skip (robots); its clients often also run Legistar                                                                                                                     |
| iQM2                     | —                                                                                                | disallowed (Desk timeline 2026-11-29)                                                         | —                                                                                                           | Skip                                                                                                                                                                   |
| BoardDocs                | —                                                                                                | 403 (CloudFront block)                                                                        | —                                                                                                           | Skip (ruling)                                                                                                                                                          |

### Correction, 2026-12-23

robots.txt was read again with our User-Agent. Two rows above no longer hold:

- **iQM2** does not disallow us: `Crawl-delay: 60` and no `Disallow` on 6 of 6 tenants. The chief
  allowed it at that delay, listings only; no reader is built yet.
- **Municode Meetings** answered 200 on every page asked, `Crawl-delay: 15` and the listing allowed
  on 7 of 7 tenants. The chief allowed it at that delay, stopping at the first wall. Its terms could
  not be read (403 from civicplus.com).

Granicus and CivicWeb (iCompass) still answer `Disallow: /`, and stay out.

Rule for every row: a wall, robots refusal or 403 is recorded as a failure and never worked
around: no other egress, no other User-Agent, no cookies.

## Record shape

v1's `meetings` row already holds the brief's core shape: `body`, `title`, `meeting_date`,
`meeting_time` (local wall time), `cancelled`, `agenda_url`, `minutes_url`, `video_url`,
`detail_url`, `vendor_last_modified`; the source is `meeting_source_id` + `platform`; `fetched_at`
is the row's `snapshot_id` → `source_snapshots.fetched_at` and the raw file in R2 under
`sources/meetings_<platform>/`. Facts and links only; no document text stored or served.

The ruling allows **additive new tables only**, so `meetings` and `meeting_sources` stay as they
are. What the trial needs beyond them goes in four new tables, one migration
(`0021_meetings_depth.sql`, lane B's range 0020–0029). Every row points at the raw file it came
from (`snapshot_id` → `source_snapshots`), as the sources rule requires. Vocabularies stay
code-owned in `core/src/meetings.ts` (no CHECKs), as in 0020. New platforms such as eScribe need no
schema change: `MEETING_PLATFORMS` is a code-owned list.

```sql
-- Every document a platform lists for a meeting (agenda, packet, minutes, video, ...). v1 keeps
-- one agenda/minutes/video link on `meetings`; platforms list more (eScribe: cover page, agenda
-- PDF and HTML, video; CivicClerk publishedFiles; Legistar agenda vs packet). Links only.
CREATE TABLE meeting_documents (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  meeting_id   INTEGER NOT NULL REFERENCES meetings(id),
  kind         TEXT NOT NULL,      -- agenda | packet | minutes | video | audio | notice | other
  label        TEXT,               -- as the platform shows it ("Agenda (PDF)")
  url          TEXT NOT NULL,
  format       TEXT,               -- pdf | html | video | ... when the platform says
  snapshot_id  INTEGER NOT NULL REFERENCES source_snapshots(id),
  first_seen_at TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  UNIQUE (meeting_id, url)
);
CREATE INDEX idx_meeting_documents_kind ON meeting_documents(kind, meeting_id);

-- Per-meeting facts v1 does not keep, and whether the platform still lists the meeting.
-- One row per meeting; absent row = not yet read under the new loader.
CREATE TABLE meeting_details (
  meeting_id              INTEGER PRIMARY KEY REFERENCES meetings(id),
  meeting_type            TEXT,    -- regular | special | work_session | hearing | other
  location                TEXT,    -- as the platform gives it
  last_seen_at            TEXT NOT NULL,  -- last load whose listing included the meeting
  last_seen_snapshot_id   INTEGER NOT NULL REFERENCES source_snapshots(id),
  withdrawn_at            TEXT,    -- a full-window load no longer lists it (v1's known gap)
  withdrawn_snapshot_id   INTEGER REFERENCES source_snapshots(id),
  updated_at              TEXT NOT NULL
);
CREATE INDEX idx_meeting_details_withdrawn ON meeting_details(withdrawn_at);

-- Meetings read from a government's own (self-hosted) meetings page by the generic extractor.
-- Kept apart from `meetings` until the extractor passes the accuracy bar: these rows are not
-- published and never feed v1 tables. The page is the layer-2 confirmed location's stored copy.
CREATE TABLE page_meeting_extractions (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  government_id         TEXT NOT NULL REFERENCES governments(id),
  essential_location_id INTEGER NOT NULL REFERENCES essential_locations(id),
  page_url              TEXT NOT NULL,
  snapshot_id           INTEGER NOT NULL REFERENCES source_snapshots(id),
  extractor_version     TEXT NOT NULL,   -- e.g. page-v1; re-runs add rows under a new version
  meeting_date          TEXT NOT NULL,   -- YYYY-MM-DD, local
  meeting_time          TEXT,
  body                  TEXT,
  title                 TEXT,            -- the link text the date came from
  agenda_url            TEXT,
  minutes_url           TEXT,
  video_url             TEXT,
  date_source           TEXT NOT NULL,   -- link_text | file_name | heading
  confidence            REAL,            -- 0..1, the extractor's own score
  created_at            TEXT NOT NULL,
  UNIQUE (essential_location_id, extractor_version, meeting_date, agenda_url, minutes_url)
);
CREATE INDEX idx_page_meeting_extractions_gov ON page_meeting_extractions(government_id, meeting_date DESC);

-- The trial's hand checks: one row per sampled meeting, so accuracy is a query, not a note.
-- Exactly one of meeting_id / extraction_id is set.
CREATE TABLE meeting_checks (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  sample           TEXT NOT NULL,   -- e.g. trial-2026-12-seed20261201
  meeting_id       INTEGER REFERENCES meetings(id),
  extraction_id    INTEGER REFERENCES page_meeting_extractions(id),
  checked_url      TEXT NOT NULL,   -- the official page the checker read
  evidence_snapshot_id INTEGER REFERENCES source_snapshots(id), -- that page, stored raw
  date_ok          INTEGER,         -- 1 / 0 / NULL = could not tell
  time_ok          INTEGER,
  body_ok          INTEGER,
  agenda_ok        INTEGER,
  verdict          TEXT NOT NULL,   -- correct | wrong | dead | unclear
  note             TEXT,
  checked_by       TEXT NOT NULL,   -- session id
  checked_at       TEXT NOT NULL
);
CREATE INDEX idx_meeting_checks_sample ON meeting_checks(sample, verdict);
```

Why separate tables and not new columns: the ruling forbids changing existing tables, and each
table has one writer and one purpose (lane B loader for documents and details, the extractor for
page rows, the checker for checks). Dropping the trial later means dropping only new tables.

## Trial plan (two weeks)

**Step 0 — migrate, refresh, measure (day 1).** Merge migration 0021 (CI applies it). Teach the
loader to write `meeting_documents` and `meeting_details` alongside v1's rows. Run
`meetings-load.mjs --refresh` so sources match today's confirmed locations. Add a read-only
`GET /admin/meetings/status` (sources by platform and status, meetings rows, share with each
document kind, withdrawn count, last load per platform, page-extraction and check counts) so the
trial is measured from D1 without the D1 connector.

**Trial A — ~500 governments on the two largest platforms by population.** All Legistar sources
(~180 after refresh, 49.6M people) plus 320 AgendaCenter sources drawn with a fixed seed from the
1,879. Two loads, day 1 and day 8, then a freshness check on day 14.

**Trial B — one state end to end: Colorado.** 334 governments, 304 with a website, 152 with a
confirmed meetings page: 52 on v1 platforms, 2 eScribe, 98 self-hosted. Mid-sized, mixed vendors,
and large enough to say something. Every Colorado government ends in one bucket: indexed, vendor
skipped (named), self-hosted (prototype below), no meetings page, or no website.
For the 98 self-hosted pages, a generic extractor reads the meetings page already stored in R2 by
layer-2 verification (no new crawling), pairs agenda/minutes links with the date in their text or
filename, and writes `page_meeting_extractions` rows (provenance: the location and its snapshot).
They stay out of `meetings` and out of any release.

**Hand checks** go into `meeting_checks`, each with the official page stored raw as evidence.

**Metrics**

| Metric                        | Definition                                                                                                                                         | Bar                                         |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Extraction rate               | sources loaded OK ÷ sources attempted; meetings with ≥ 1 document link ÷ meetings                                                                  | report per platform                         |
| Accuracy                      | seeded sample of 50 meetings per platform (and 50 self-hosted rows), each checked by hand against the official page: date, time, body, agenda link | ≥ 95%, the accuracy-audit bar               |
| Freshness                     | on day 14: share of sources fetched OK in the last 7 days; share of meetings held in the last 14 days that have an agenda link                     | ≥ 90% / report                              |
| Cost per government per month | requests, R2 bytes, D1 rows written, wall time, per source per weekly load; plus Claude usage if an agent runs it                                  | report; target near zero outside agent time |

Expected cost, to be checked by the trial: 1–4 requests per source per load; ~0.5 MB of raw
AgendaCenter HTML per load (≈ 2 MB/month; JSON platforms ≈ 50 KB) — under $0.01/government/month in
R2 and D1. The real cost is who runs the loader: an agent session spends Claude usage; a CI job
does not.

## Maintenance and cadence

- **Reload twice a week** (open-meetings laws give 24–72 h notice, so weekly misses upcoming
  agendas): an incremental window from 30 days back to 90 days ahead. Legistar filters on
  `EventLastModifiedUtc`; CivicClerk on date; AgendaCenter is one page. Each load updates
  `meeting_details.last_seen_*`. **Monthly** full 12-month reload sets `withdrawn_at` on meetings
  it no longer sees (rows are kept, never deleted).
- **Update 2026-12-22:** the reload is `scripts/meetings-reload.mjs`, one command a day: every source
  again after 6 days, 30 days back to as far ahead as the platform lists, a year back every 28 days.
  `meeting_details.last_seen_*` is no longer moved for unchanged meetings (a pass rewrote 308,000
  rows); a complete load is one `flow_runs` row (`meetings_complete`).
- **Run from CI** (GitHub Actions cron), not a Worker: CivicClerk refuses Worker IPs. Legistar and
  AgendaCenter could later move to a Worker cron.
- **Refresh sources weekly** before the reload, so layer-1/2 changes flow in.
- **Failing sources:** 3 consecutive failures → `failing`, retried monthly. Walls never worked around.
- **Skip unchanged raw files:** the same sha256 as the source's last snapshot is not stored again
  (sources rule, step 2).
- **Monitoring:** `flow_runs` (`meetings_load`) plus the new status endpoint; a monthly seeded
  accuracy sample per platform, reported like `notes/odw-accuracy-audit-2026-12`.

## Decisions needed (principal)

1. **Scheduled reload in CI.** A new workflow that runs the loader twice a week needs the admin key
   as a GitHub Actions secret. Alternative: agents run loads (uses Claude usage, can lapse).
   Recommend CI.
2. ~~Migration for new meetings fields~~ — **approved 2026-12-01** (`odw-meetings-tables-approved`)
   as additive tables; the schema above is that migration's design.
3. **Promoting self-hosted extractions into the published index** (84% of governments). Only after
   Colorado's `meeting_checks` show ≥ 95% accuracy. Promotion is a data step between new and
   existing tables; whether it writes into `meetings` or stays a separate published table is the
   principal's call then.
4. **Publishing meetings in the public release** (`docs/release-checklist.md`), links and facts
   only, after the trial's accuracy check.
5. **Courtesy note to CivicPlus and Granicus** before scale (contact is ask-first). Recommend after
   the trial, with its request volumes.

The chief can decide (and may merge the migration once green, per the ruling): adding eScribe as
a fourth platform (code only), the status endpoint, the `--refresh` run and the trial loads.

## Consequences

- v1 becomes measurable and fresh before it grows; the trial's numbers decide whether to invest in
  the self-hosted extractor, which is the only path past ~30% of population.
- Vendors that disallow us (Granicus ViewPublisher, PrimeGov, BoardDocs; iQM2 and Municode Meetings
  until the correction of 2026-12-23) stay out; their governments are reported as "vendor skipped", not as gaps we
  failed to fill.
- The census here undercounts vendors behind iframes. A re-scan of crawl pages already in R2 for
  vendor links (v1 research, `notes/odw-meetings-research`) would give true counts; proposed as a
  separate task.
