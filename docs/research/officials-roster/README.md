# Local elected officials roster: plan and pilot

Status: **built and published.** Migration 0027 is applied, the roster is loaded, and since
2026-12-23 the government pages and the `odw-officials` files show it by name (see "Published"
below). The rest of this file is the plan and the record of each step.

## Goal

A free roster of local elected officials for the governments in the directory: name, office, body,
term where a source states one, and the source of each fact. Each official links to the roll-call
votes ODW already holds (`agenda_item_votes`).

Public officials' names and offices only. No home addresses, personal phones or personal emails,
in D1 or in anything we publish (see "Privacy" for raw answers that carry them).

## What the pilot found (stored data only, no vendor traffic)

All numbers come from `pilot.sql` and `person_ids.py` in this folder, run on 2026-12-03. CivicClerk
votes were still being loaded while the pilot ran, so its counts moved slightly between queries.

**Votes we hold.** Legistar: 106,617 votes in 135 governments (39.1M people), 2,917 distinct
(government, name) pairs. CivicClerk: about 73,500 votes in 198 governments (10.2M people), about
2,420 pairs. eScribe answers carry no votes.

**Not every voter is an elected official.** By body name (Q1, a first-pass rule; "Names" counts a
name once per body kind it voted in):

| Platform   | Body kind | Governments |  Votes | Names |
| ---------- | --------- | ----------: | -----: | ----: |
| Legistar   | governing |         129 | 79,170 | 1,160 |
| Legistar   | committee |          46 | 13,258 |   569 |
| Legistar   | appointed |          75 | 11,737 | 1,453 |
| Legistar   | unknown   |          29 |  2,452 |   368 |
| CivicClerk | governing |         172 | 47,339 | 1,198 |
| CivicClerk | committee |          32 | 12,028 |   329 |
| CivicClerk | appointed |          89 |  9,286 |   946 |
| CivicClerk | unknown   |          72 |  4,822 |   496 |

Names that voted only on appointed bodies (planning, zoning, appeals and the like, never on the
governing body or a committee): 1,255 of 2,917 on Legistar (43%), 840 of 2,420 on CivicClerk (35%;
Q2). The name rule also lets other bodies through as "council" (the Olympia and Contra Costa lists
hold far more names than seats, likely youth councils), so the design classifies bodies from the
vendor's body type, not from the name.

**The votes say nothing about terms.** Every stored Legistar vote falls between 2026-10-05 and
2026-12-02 (CivicClerk: 2026-01-08 to 2026-12-02, 96% from October on). Nearly every voter looks
current, and seats that changed hands in the November 2026 elections are not seen yet. Votes can
show "voted as a member of X between two dates", never "holds office until".

**Names are not keys.** 90 pairs of names, each pair in one government (54 governments), share a
last word (Q3, leaving out "(D-5)"-style names and pairs that match only on Jr, Sr, II and the
like).
Reading the pairs, all but a handful have different first names: different people, such as family
members or a common surname. A surname match would wrongly merge them. The true variants are of
other kinds:

- punctuation and spacing: "Jennifer Torres" / "Jennifer. Torres"; a double space
- middle initials and full first names: "Tim A. Drumm" / "Tim Drumm", "Greg" / "Gregory Fenner"
- a title in place of a first name: "Mayor Lago", "Commissioner O'Brien", "ALD. BAUMAN"
- a title that changes with the role: "Mayor Avila-Vazquez" / "Vice Mayor Avila-Vazquez", next to a
  "Mayor Avila" in the same city that may or may not be the same person
- role prefixes ("Chairman …", "President …"), "Last, First" order, all capitals, and party plus
  district suffixes ("(D-5)") that are themselves useful office data

Names that are not a person at all are rare: 1 Legistar governing-body name ("Vacant Seat"-style,
a number, no space) and none on CivicClerk (Q2).

**Legistar person ids are reliable within a client.** Stored items answers carry
`EventItemMoverId`/`EventItemSeconderId` with the person's name. In 267 stored answers (for each of
the 135 governments, the lowest and highest snapshot among its voted items; 127 clients; sha256
spot-checked 5/5 against `source_snapshots`): 735 person ids, **0 ids with two spellings, 0 names
with two ids**. In a 40-client sample, 250/250 mover names equal a roll-call name of the same
client (249 exact, 1 after collapsing a double space; Q4). So a Legistar roll-call name is the
vendor's own person record, and the vendor id can key it. Those 267 answers give ids for only 250
of the 891 voters in the sample clients (28%). Legistar **votes** answers carry `VotePersonId`
beside each name (as in the stored Round Rock fixture), but the read-back route
(`GET /admin/agenda-items/snapshot/:id`) serves only `agenda_items_*` sources today, so this pilot
could not read them (next task 1).

**Nothing stored gives an office or a term.** ODW never fetched Legistar `/persons`,
`/officerecords` or `/bodies`, and CivicClerk and eScribe answers carry no member lists. Offices and
terms need one of the sources below.

## Sources, ranked

Coverage: what share of directory governments a source can reach. Rights: whether we may store and
republish the facts.

| Rank | Source                                                                                   | Gives                                                           | Coverage                                                                                                              | Rights                                                  | Cost                                              |
| ---: | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------- |
|    1 | Legistar Web API `/v1/{client}/bodies`, `/officerecords` (and `/persons` only if needed) | person id, body and body type, office title, start and end date | 180 governments with a Legistar source, 49.6M people; 135 already have votes                                          | public API, public records; facts are not copyrightable | ~2–3 GETs per client, ~400 at ≥5 s (about 35 min) |
|    2 | The government's own council or board page ("Meet the Council"), on its verified website | name, office, district, sometimes term                          | any government with an accepted website (Goal 1); the only route for CivicClerk, eScribe and AgendaCenter governments | public facts; store the page raw in R2                  | crawl + extraction + a hand-check per pattern     |
|    3 | State election results files                                                             | who won which local office, the term                            | varies by state: some publish every local contest, many leave municipal races to counties                             | public records                                          | one loader per state                              |
|    4 | Roll-call names already stored (Legistar, CivicClerk)                                    | name, body, vote dates                                          | 135 + 198 governments                                                                                                 | ours, from stored answers                               | none                                              |
|    5 | Wikidata (P39 position held)                                                             | mayors and county executives of larger places                   | thin below big cities                                                                                                 | CC0                                                     | one bulk query; cross-check only                  |

Not used: Ballotpedia (terms of use restrict reuse), the Google Civic Information representatives
endpoint (retired in 2025), commercial lists (Cicero and similar: paid, licensed).

## Bodies

A roster row needs to know whether a body is elected. Rule, in order:

1. Legistar `/bodies` `BodyTypeName` ("Primary Legislative Body", "Committee", "Board/Commission",
   per client): primary legislative body = governing; a committee whose members all hold a
   governing-body seat = committee of the governing body; the rest = appointed.
2. Elsewhere, the body the government's own roster page names as its council, board or commission.
3. The name rule in `pilot.sql` only as a first pass to sort work, never to publish.

**Caveat (step 3 run, 2026-12-03):** `official_terms.body_kind` follows each Legistar client's own
typing and is never guessed. `shapeLegistarTerms` (core `official-terms.ts`) reads it this way:
"Primary Legislative Body" = governing; a body typed as a committee whose members all hold a
governing seat = committee; anything else = appointed; a body the client's /bodies answer does
not list = NULL. Some clients type their governing body otherwise (Dane County's "County Board"
is not typed Primary Legislative Body, so its seats read `appointed`), and some list meeting types
as bodies ("Study Session", "City Commission Workshop"). So `body_kind` is a label as each client
types it, not a verified fact: the names, offices and dates are what the source states (30/30 hand
check against Legistar's live records). Anything published as "elected official" needs rule 2 or
a person's check for these clients.

Only governing-body seats (and mayors, county executives and other offices a source names as
elected) go in the roster. Appointed-board voters stay as names on their votes.

## Matching a person across votes, without guessing

1. **Vendor id first.** Within one Legistar client, `VotePersonId` = `EventItemMoverId` =
   `OfficeRecordPersonId` = one person. Key: `(government_id, platform, tenant, vendor_person_id)`.
   Ids are per client, so never across clients; and a client that serves two governments (135
   governments sit on 127 clients) gives each government its own person row.
2. **Exact normalized name, same government** (across that government's sources, so its Legistar
   and CivicClerk names can meet). One person per normalized name per government: suffixes (Jr,
   Sr, II) stay in the key, so father and son stay apart. Normalize: Unicode NFC, collapse
   whitespace, case-fold, trim edge punctuation. Lift a trailing "(D-5)" into party and district
   hints and a leading role word (Mayor, Vice Mayor, Commissioner, Ald., Alder, Councilmember,
   Supervisor, Chairman, President, Hon., Honorable, Dr.) into a role hint, then compare what is
   left. "Last, First" is reordered only with exactly one comma and no suffix (Jr, Sr, II, III,
   MD, P.E.).
3. **Everything else goes to review, never to a merge:** surname-only forms ("Mayor Lago"), middle
   initials, nicknames, a first name that differs. A review is settled only by a vendor id, an
   official roster page listing one name for the seat, or a person reading both sources, and the
   rule that settled it is recorded.
4. **Never across governments.** The same name in two governments is two people unless a source
   ties them (an elected county commissioner who also sits on a city council is two seats).
5. A name that is not a person ("Vacant Seat", "District 3") is never a person row.

## Verifying a name that appears only in votes

A name from votes alone is an **observed voter**: "voted N times as a member of the City Council
between 2026-10-05 and 2026-12-02", with links to the votes. It becomes a **verified official**
only when a second, independent source names the same person in that office:

- a Legistar office record in a governing body whose dates cover the vote dates, or
- the government's own roster page (on its accepted website), stored raw in R2, or
- a state election results file.

**The rule as built (task odw-officials-verify; core `official-verify.ts`, POST
`/admin/officials/verify`, `scripts/officials-verify.mjs`).** An official is `verified` only where
a stated governing term covers every date they are recorded voting:

- Vote dates: the distinct `meetings.meeting_date` of every live vote (`LIVE_VOTE_SQL`: a
  misattributed vote is not one, nor a vote on a superseded agenda item) whose name links to the official in `official_vote_names` (same
  government, platform and client), Legistar and CivicClerk alike.
- Terms: `official_terms` rows with `source = legistar_officerecords`, `body_kind = governing` and a
  stated `start_date`; or `source = roster_page` (below), read as the span from the official's
  first live vote in that body's meetings to the page's date. Both ends are inclusive. An end the source does not state is open (as
  `isCurrentRecord` reads it); such verifications are counted apart (`verifiedOpenEnded`). Several
  terms cover together; a gap between them does not.
- Everything else stays `observed`, counted by reason: `no_votes`, `no_governing_term`,
  `vote_before_term`, `vote_after_term`, `vote_between_terms`, `unreadable_vote_date`. `retired` is
  never touched.
- The evidence is the covering term rows: their `verified_at` is set (and kept on a re-run), and each
  carries its `snapshot_id`. `officials` has no `verified_at` column, so no migration. A verified
  official whose later votes fall outside every term goes back to `observed` and its terms'
  `verified_at` is cleared.
- Known gap: a term whose Legistar record has since disappeared upstream (`termsStale` in the shaper's
  report) is kept and still counts as evidence. None today; a later task can flag stale terms and
  exclude them.
- `verified` means the person held a governing seat on every date they voted, not that they hold
  it today: a term may have ended since their last vote (the hand check met three that ended in
  November or December 2026). Whether a seat is current is a separate question (`isCurrentRecord`).
- Because `body_kind` is each client's label (caveat above), a governing body a client types
  otherwise leaves its members `observed`: conservative, never a false `verified`.

**Clients to retry.** Six Legistar clients failed during step 3 and have no stored roster answer:
`brokenarrow` (403), `douglasville`, `harrisoncounty`, `lackawanna`, `placer`, `roch` (500). Retry
them with `scripts/officials-terms.mjs --client <name>` once the meetings index sees them recover
(`meeting_sources.status` back to `active` with a fresh `last_fetched_at`; on 2026-12-03 all six
read `failing` / `fetch_failed`), then rerun the verify script:

```sql
SELECT tenant, status, last_fetched_at, last_outcome FROM meeting_sources
WHERE platform = 'legistar'
  AND tenant IN ('brokenarrow', 'douglasville', 'harrisoncounty', 'lackawanna', 'placer', 'roch');
```

### Round 2: the largest unverified governments (task odw-officials-verify-2, 2026-12-03)

Scope: governments over 50,000 people. Stored sources only, round-1 rule unchanged, 0 vendor
GETs, nothing written to D1.

**Before = after: 624 of 3,485 officials verified (17.9%), in 77 of 178 governments.** A fresh
dry run of the deployed rule over all 358 governments matches round 1 exactly (738 verified,
nothing newly verified or cleared). The rule has reached what stored data supports. Every
Legistar roll-call name in these governments already links to an official (1 exception); the
six retry clients are still `failing` and hold no officials, so retrying them adds nothing here.

Why the other 2,861 stay `observed`:

| Reason                                                                    | Officials | Governments |
| ------------------------------------------------------------------------- | --------: | ----------: |
| CivicClerk only: no source states a term                                  |     1,012 |          61 |
| Legistar, holds only non-governing seats (mostly appointed boards: right) |     1,705 |          61 |
| …of which sit on the real governing body, typed otherwise by the client   |       211 |          23 |
| Governing term but no stored vote (`no_votes`)                            |       130 |          26 |
| A vote outside every term (`vote_before_term`, `vote_after_term`)         |        14 |           9 |

**The one lever left in stored data: governing bodies a client typed otherwise.** In 23
governments over 50k (7.9M people) the client's own council or board is not typed "Primary
Legislative Body", so `body_kind` reads `appointed` and no member can verify: Dane County's 37
supervisors, Denver's 13 council members, the San Bernardino and Santa Barbara boards of
supervisors, Jackson County's legislature, and others (`round2.sql` lists each body). Picked by
body name and a member count that matches the seat count; youth councils, joint meetings,
retreats and work sessions left out. Counting those bodies as governing and applying the same
coverage rule (`round2.sql`, read-only) would verify **211 more officials: 835 of 3,485 (24.0%)
in 100 governments.** 5 others have a vote outside their term and stay `observed`.

**Hand check (`handcheck-round2.json`).** 30 of the 211, seeded (`ORDER BY official_id *
2654435761 % 2^32`), across 18 governments, each compared with the stored raw Legistar
officerecords answer (`/receipts/snapshot/:id`): 30/30 match on person id, name, body, start and
end date. Two clients use placeholder ends (Arapahoe 2100-01-01, Columbia MO 9999-09-09): open
terms, counted as `verifiedOpenEnded`.

**Not done here, and why.** Writing these needs a rule change, not a data fix: `body_kind` is the
client's own label and a re-shape would overwrite a hand edit. Proposed build: a code-owned list
of reviewed governing bodies `(government_id, tenant, body name)` with the evidence for each (the
government's own council page), read by `shapeLegistarTerms`, plus tests; then re-shape and
re-verify. CivicClerk governments need roster pages (Sources, rank 2).

### Reviewed governing bodies (task odw-officials-governing-bodies-list, 2026-12-03)

The round-2 lever, built. `core/src/governing-bodies.ts` holds `REVIEWED_GOVERNING_BODIES`: 26
bodies in 23 governments that are the council or board although the client did not type them
"Primary Legislative Body" (most renamed Legistar's default legislative type, BodyTypeId 42, to
"City Council", "County Board" and the like; none of the 23 has a body typed Primary Legislative
Body). Each entry is keyed (client, BodyId) and cites the stored raw `/bodies` answer it was judged
from (snapshot id + sha256 prefix; all 23 answers re-read, every sha256 matches) with the name and
label that answer states. `shapeLegistarTerms` counts an entry governing only when the client's
latest stored answer still holds that BodyId under exactly that name, the client serves exactly
that one government, and neither name nor label reads as a committee, youth body, joint or work
session (`NOT_GOVERNING_BODY_RE`); otherwise the shape result lists it in `reviewedMismatches`
and the api logs a warning. Never add a committee: a governing seat is what lets an official
verify.

**Dry run, before merge (stored data only, 0 vendor GETs).** The new `classifyBodies` over the 23
clients' stored answers (32 officerecords pages, 16,585 records), joined with D1: 428 term rows
of 216 officials in 23 governments move `appointed → governing` (round2.sql's population: 211
would verify, 5 have a vote outside every term). Side effect, by the existing rule: 693 rows of
102 officials in 8 governments move `appointed → committee`, all bodies the client types as a
committee whose every member sits on the newly governing body (Jackson County's 32, Orland
Park's 17, Olympia's 8...). Of 209 current governing seats, 206 already belong to an official;
at most 3 new officials (only if their names pass the usual rules). No other body changes.

**Hand check (`handcheck-reviewed-bodies.json`).** 30 of the 428 rows, seeded (`ORDER BY id *
2654435761 % 2^32`), across 15 governments: each compared with its stored raw officerecords page
(record present, name, body, start and end date) and the stored `/bodies` answer its reviewed
entry cites: 30/30.

**Known limits.** Three entries are meeting types of the board, not separate bodies (San
Bernardino Special and Emergency Meeting, Matanuska Assembly Special Meeting); their records hold
the same members with spans inside or beside their regular-board terms, no open ends, but a few
far placeholder ends (San Bernardino 2030, 2200) widen the union of terms the way any open end
does. The cited snapshot id and sha256 are checked by hand, not by code. The name guard is a net
for future entries; human review is the real gate.

**After merge and deploy:** `ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/
officials-terms.mjs --all --shape-only` (a dry run; check `reviewed-governing` on the 23 clients,
no `REVIEWED-NOT-APPLIED`, other clients unchanged), the same with `--write`, then
`officials-verify.mjs` dry run and `--write`. Expected: 835 of 3,485 officials verified in
governments over 50k (24.0%).

### Roster pages: CivicClerk-only governments (task odw-officials-civicclerk-rosters, 2026-12-03)

Round 2 left 1,012 officials in 61 CivicClerk-only governments over 50k with no term source.

**What CivicClerk gives.** Stored meeting answers carry only the names in each motion's vote lists:
no member list, no office, no term. The public API's `$metadata` (one GET, Edina) lists no members
or boards entity set (`Events`, `EventCategories`, `Meetings`, `Sections`, `Search`, …). So the
source is each government's own council page (Sources, rank 2).

**How (core `roster-pages.ts`).** `ROSTER_PAGES` is a reviewed, code-owned list: government, the page
URL (on its accepted website), the body's name, and the labels its CivicClerk meetings carry
(`meetingBodies`; a Committee of the Whole is listed where one exists, since it is the whole body).
`scripts/officials-roster-pages.mjs` fetches each page politely (robots.txt first, its redirects
followed up to 5; ≥2 s per host; a page's redirect is not followed but reported; a bot wall skips
the page; the run stops at the first 429 or 5xx) and posts the bytes as sent (base64, any charset)
to `POST /admin/officials/roster-page` (R2 + `source_snapshots`, source `roster_page`; only the
registered URL, on the government's site or a subdomain of it, is accepted). Every fetch is
stored, an unchanged page too: its `fetched_at` is what a roster term covers up to. Pages are decoded
as a browser would (byte-order mark, then the Content-Type charset, then a `<meta>` charset, else
UTF-8). Known limit: two posts of one government's page in the same second, run concurrently,
could pick the same R2 key; the script posts one page at a time. `POST /admin/officials/roster-terms` then writes one
`roster_page` term (`body_kind = governing`, no dates, no office) for each official **already in
the roster from votes** whose full name the page prints: exactly, with one extra middle initial, or
"Last, First", never across two list entries, cells or paragraphs (only inline tags such as
`<span>` or `<b>` join words). No name is read off the page to create a person; a surname-only or initials-only
name never matches; a different first name ("Rick" for "Richard") is a miss, not a guess.

**The rule for a roster term.** The page proves the seat on the day it was fetched; the votes in
that body's meetings prove it on the days they were cast. So a roster term covers the days from the
official's first live vote in a `meetingBodies` meeting to the page's `fetched_at`
(`rosterTermSpan`), and the round-1 coverage rule is unchanged. Consequences, all conservative: a
vote before the first vote in the body (an early-January committee meeting) stays uncovered; a vote
after the page's date un-verifies until a newer page is stored; a government removed from
`ROSTER_PAGES` stops verifying. A name matches anywhere on the page, so a page that also names
former members or staff could list them: the registry review and the hand check guard this, not
the code. A term of an official a newer page no longer lists is kept as it was
(it still says what the older page showed on its date).

**Pages.** 56 of the 61 governments vote in a governing body on CivicClerk (Edina, Brookline,
Hoffman Estates, Chemung and Portage hold only board or committee votes). For those 56: 41 pages
read and registered; 14 answered with a bot wall (403: Kalamazoo, Ontario NY, York SC, Pueblo,
Rice, Scott MN, Brookhaven, Huntersville, Brownsville, Winnebago WI, Tuolumne, Buffalo, St Peters,
New Castle), never worked around; Westfield IN's page names no members. 122 GETs in all (CivicClerk
robots.txt + `$metadata`, then the pages and their robots.txt). The apply run re-fetches the 41
pages (about 82 GETs). The probe's first version read a redirected robots.txt as "no rules"
(fixed after review); the apply run reads each host's robots.txt again, redirects followed, before
any page is stored.

**Dry run (`roster-pages-dryrun.sql`, read-only).** The pages list 282 of the officials; **247 would
verify, in 40 governments (4.58M people)**; 32 have a vote before their first vote in the body; 3
never voted in it. Governments over 50k: 624 → 871 of 3,485 officials verified (17.9% → 25.0%),
independent of the 211 the reviewed-governing-bodies list (#319) adds in Legistar governments:
with both applied, 1,082 of 3,485 (31.0%).

**Hand check (`handcheck-roster-pages.json`).** 30 of the 247, seeded (`official_id * 2654435761
% 2^32`), across 22 governments: each page lists the person as a member of the governing body
(district, ward, seat or office beside the name). **30/30.**

**Privacy.** Nothing but the term (body, kind, source, URL, snapshot) is shaped. Some pages print
members' phones and emails, and a few print street addresses (Springfield MA, St Croix WI); the raw
page in R2 carries what the government printed. This code never shapes or serves it.

**Apply (after merge and deploy).** `ADMIN_SECRET=proxy-injected node
projects/gap-map/scripts/officials-roster-pages.mjs --all` (dry run: stores pages, counts terms),
then again with `--write --shape-only`, then `scripts/officials-verify.mjs` dry run and write.

**Published (2026-12-23, Desk ruling odw-show-and-label-2026-12-23).** The government pages and the
`odw-officials` files show every person here by name with the office a source states, checked or
not, labelled (`core/src/officials-public.ts`). The gate that was planned below is replaced by the
blind check in `docs/audits/officials-names-2026-12-23/README.md`.

Unverified rows are not published as "elected official". Each check stores its evidence
(`snapshot_id`), as every other ODW fact does. A hand-check of 100 random verified rows against the
live official page gates publishing, with the same 95% (Wilson lower bound) bar as the meetings
index.

## Privacy

Names, offices, bodies, districts, party where the source prints it, term dates, and official
work contact only if a later decision asks for it (none now). Never home addresses, personal
phones or personal emails.

Legistar `/persons` answers can carry `PersonAddress1`, `PersonPhone`, `PersonEmail` and similar
fields. The raw-store rule (`.claude/rules/sources.md`) would put them in R2 byte for byte.
`/officerecords` can carry contact fields too (an office record email, for one). Proposed: skip
`/persons`; fetch `/bodies` and `/officerecords`; and before any bulk run, read one client's
`/officerecords` answer and list its fields. Storing an answer that carries contact data is the
maintainer's decision (the raw file is not published, but it is kept), and contact fields are never shaped into
D1.

## Proposed tables (NOT APPLIED; maintainer approval needed)

Additive only: new tables, plus one new index on `agenda_item_votes` (no column change) so an
official's votes can be found by name. Lane B's range; number
`0027` if still free when approved. Vocabularies are code-owned, no CHECKs, as in 0020 and 0024.

```sql
-- 0027_officials.sql — local officials roster (task odw-officials-roster-plan). Additive only.
-- A person in one government. Never shared across governments (README "Matching").
CREATE TABLE officials (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  government_id  TEXT NOT NULL REFERENCES governments(id),
  display_name   TEXT NOT NULL,   -- the best-sourced spelling
  name_key       TEXT NOT NULL,   -- normalized name (README "Matching" step 2)
  status         TEXT NOT NULL,   -- observed | verified | retired (code-owned vocabulary)
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_officials_gov_name ON officials(government_id, name_key);

-- A vendor's id for that person (Legistar PersonId), per client and government.
CREATE TABLE official_vendor_ids (
  official_id       INTEGER NOT NULL REFERENCES officials(id),
  government_id     TEXT NOT NULL REFERENCES governments(id),
  platform          TEXT NOT NULL,   -- legistar
  tenant            TEXT NOT NULL,   -- the Legistar client
  vendor_person_id  TEXT NOT NULL,
  snapshot_id       INTEGER NOT NULL REFERENCES source_snapshots(id),
  UNIQUE (government_id, platform, tenant, vendor_person_id)
);
CREATE INDEX idx_official_vendor_ids_official ON official_vendor_ids(official_id);

-- How a roll-call name links to a person: one row per (government, platform, tenant, name), so
-- agenda_item_votes needs no new column.
CREATE TABLE official_vote_names (
  government_id  TEXT NOT NULL REFERENCES governments(id),
  platform       TEXT NOT NULL,
  tenant         TEXT NOT NULL,
  person_name    TEXT NOT NULL,   -- exactly as agenda_item_votes.person_name
  official_id    INTEGER REFERENCES officials(id), -- NULL = not a person, or in review
  match_rule     TEXT NOT NULL,   -- vendor_id | exact_name | reviewed | not_a_person | review
  updated_at     TEXT NOT NULL,
  UNIQUE (government_id, platform, tenant, person_name)
);
CREATE INDEX idx_official_vote_names_official ON official_vote_names(official_id);
-- agenda_item_votes' only index starts with agenda_item_id; this finds a name's votes.
CREATE INDEX idx_agenda_item_votes_person ON agenda_item_votes(person_name);

-- A seat held: office, body, term, and the source that states it.
CREATE TABLE official_terms (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  official_id       INTEGER NOT NULL REFERENCES officials(id),
  government_id     TEXT NOT NULL REFERENCES governments(id),
  body              TEXT,           -- as the source names it
  body_kind         TEXT,           -- governing | committee | appointed (README "Bodies")
  office_title      TEXT,           -- "Council Member", "Mayor", "Supervisor, District 3"
  district          TEXT,
  party             TEXT,           -- only where the source prints it
  start_date        TEXT,           -- YYYY-MM-DD as stated; NULL = not stated
  end_date          TEXT,           -- as stated; NULL = not stated (never inferred)
  source            TEXT NOT NULL,  -- legistar_officerecords | roster_page | election_results
                                    -- | votes
  source_url        TEXT,
  snapshot_id       INTEGER REFERENCES source_snapshots(id), -- NULL only for source = votes, whose
                                    -- evidence is each vote row's own snapshot_id, reached through
                                    -- official_vote_names
  first_vote_date   TEXT,           -- source = votes: the observed span
  last_vote_date    TEXT,
  verified_at       TEXT,
  updated_at        TEXT NOT NULL
);
CREATE INDEX idx_official_terms_gov ON official_terms(government_id, body_kind);
CREATE INDEX idx_official_terms_official ON official_terms(official_id);
```

## Proposed next tasks

1. **Read `VotePersonId` from stored votes answers** (build, no vendor traffic): let the snapshot
   read-back serve `agenda_votes_legistar` too (one source list plus a test), then re-read the
   10,850 stored votes answers. Expected: a vendor id for nearly every Legistar voter.
2. **Approve migration 0027** (maintainer), exact SQL above.
3. **Legistar `/bodies` + `/officerecords`** for the 180 Legistar governments (~400 GETs at ≥5 s,
   robots respected), after reading one client's field list (Privacy). Gives offices, body types
   and stated terms for 49.6M people.
4. **Roster pages** for CivicClerk governments with votes (198): find the council page on the
   accepted website, store it raw, extract name + office, hand-check.
5. **Publish gate**: 100-row hand-check, 95% Wilson lower bound.

## Files

| File                             | What                                                                                                                                                                |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pilot.sql`                      | Q1–Q5, the read-only queries behind every number above                                                                                                              |
| `person_ids.py`                  | Reads stored Legistar items answers; checks person id ↔ name consistency                                                                                            |
| `person_ids.json`                | Its output on the 267 answers: counts, the 735 (client, id, name) triples that fill Q4, and two empty conflict lists. The sha256 check was run by hand on 5 answers |
| `round2.sql`                     | Round 2: the read-only simulation of the coverage rule with the reviewed governing bodies                                                                           |
| `handcheck-round2.json`          | Round 2: the seeded 30-row hand check against stored raw officerecords answers                                                                                      |
| `handcheck-reviewed-bodies.json` | Reviewed governing bodies: seeded 30-row hand check of rows that become governing                                                                                   |
| `roster-pages-dryrun.sql`        | Roster pages: the read-only dry run of the rule over the 41 registered pages                                                                                        |
| `handcheck-roster-pages.json`    | Roster pages: the seeded 30-row hand check against the fetched pages                                                                                                |
