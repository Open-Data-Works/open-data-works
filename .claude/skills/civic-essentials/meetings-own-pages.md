# Meetings on a government's own pages, link checks, hand checks

Part of the civic-essentials skill. The layer rule and the etiquette rules in `SKILL.md` apply here too. A name this page does not explain is in the table there.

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
  page-v19, a title's date in a file name's spelling (the 400-row check of 2026-12-25):
  "January-14-2025 Meeting Minutes" and "CC Agenda 11 22 2022" date their link when no ordinary
  date does, before the file name (Port Clinton OH adds the posting day to it) or a posting day
  beside the link (Guadalupe CA). A span of days ("Sept-12-16-2022-Commissioner-Minutes") is
  dated by its first day, no longer December 16. Two-digit years and a list number before a
  month ("03 - March 2024") are not read. Where such a title and the file name give different
  days, the row keeps the date it had without the title: two blind readers dated 63 such
  documents, and the title was right for 41, the file name for 17, neither for 5. In the public
  file of 2027-01-01, 274 rows are concerned: 260 change day, 14 keep theirs, none drops out.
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
  checks links with `meetings-link-rounds.mjs`, for `--link-minutes` (45): the new meetings' first, then those
  of every current row that waits only for them (`GET /admin/meetings/unchecked-links`, core `uncheckedLinks`), in a new
  order each day. What one run does not reach, the next lists again; `left` in its last line says how many
  wait. Five sites refusing in one round end the day's checks (`linkCheck`), which is no failure. The stop is
  known only in the folder the run worked in, so do not start the job again elsewhere that day. A meeting still listed moves to the new copy and keeps its id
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
