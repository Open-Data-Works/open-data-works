# Agenda items: load, what is kept, files, topics, checks

Part of the civic-essentials skill. The layer rule and the etiquette rules in `SKILL.md` apply here too. A name this page does not explain is in the table there.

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

4. **Files.** Legistar and eScribe give lasting links. CivicClerk item files are served only as
   signed links that expire within a day: `agenda_item_attachments.url` is NULL there, the name and
   CivicClerk's id are kept.
5. **Type and topic** (`tagAgendaItem`, tagger `rules-v1`): the platform's matter type, then the
   research's keyword rules. Held-out accuracy in the research was about 71% (type) and 67% (topic):
   use them to sort and filter, never publish them as fact. `topic_tag_source` is not published;
   a better tagger writes its own source name and the rules never overwrite its tags; rules tags
   (`rules-*`, `matter_type`) are re-computed on every read, so a new rules version re-tags. No LLM or
   Anthropic API calls (principal's ruling: no credits).
6. **Measure** with `GET /admin/agenda-items/status` (read-only), one part a request: the bare URL
   lists the part URLs; fetch each. `part=platform&platform=<p>`: items of one platform (meetings,
   governments, matter-linked, outcomes, votes, files); `part=totals` (and votes by attribution);
   `part=tags` (by type and topic); `part=loads` (the last week's loads, meetings loaded vs
   meetings on these platforms); `part=crosscheck`. Never add a part that asks for all of it at
   once: the one-shot status took ~13 s of D1 time and answered 500 (tasks/odw-agenda-status-500).
7. **Hand checks** (a seeded sample read against the official agenda, whole record: a real item;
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
8. **Backfill after a rules change** (no refetch): `POST /admin/agenda-items/backfill {after_id,
limit, dry_run}` pages through stored rows (≤ 1,000 a call, repeat with `after_id` =
   `nextAfterId` until null), gives Legistar items with no result one from their stored action
   text, and marks eScribe empty section headings superseded (`empty_heading`: a top-level,
   matter-less row of a meeting that has sections, whose title is ALL CAPS or a section's name such
   as "Report of Committees", "Old Business", "Presentations"; never deleted). Never Legistar: a
   stored Legistar row cannot tell a department heading from a lettered section (Contra Costa,
   #245), so Legistar headings come only from a re-read through the parser. Run it with
   `dry_run: true` first and read the examples.
9. **CivicClerk cross-check** (`core/src/agenda-crosscheck.ts`). A CivicClerk tree is what the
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
