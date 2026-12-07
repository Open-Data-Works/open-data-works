# Vendor-platform hand check, 2026-12-03 (meetings, agenda items, votes)

Read-only; no data changed. A seeded random sample of 600 rows from the meetings, agenda items
and votes loaded from Legistar, CivicClerk, eScribe and AgendaCenter. Each row was read against
the official record. Per-row verdicts: [`2026-12-vendor-handcheck/checks.csv`](2026-12-vendor-handcheck/checks.csv).
Draw: [`2026-12-vendor-handcheck/sample.sql`](2026-12-vendor-handcheck/sample.sql).
Sample name `vendor-handcheck-2026-12-seed20261203`.

## Results

95% Wilson intervals. "Judged" leaves out rows with no readable record (see below). Wrong and
stale both count against accuracy.

| Dataset      | Platform     | Judged / n | Correct | Accuracy | 95% CI    |
| ------------ | ------------ | ---------: | ------: | -------: | --------- |
| Meetings     | AgendaCenter |    50 / 50 |      49 |    98.0% | 89.5–99.6 |
| Meetings     | CivicClerk   |    50 / 50 |      48 |    96.0% | 86.5–98.9 |
| Meetings     | Legistar     |    50 / 50 |      49 |    98.0% | 89.5–99.6 |
| Meetings     | eScribe      |    37 / 50 |      37 |     100% | 90.6–100  |
| Agenda items | CivicClerk   |   95 / 100 |      89 |    93.7% | 86.9–97.1 |
| Agenda items | Legistar     |    50 / 50 |      50 |     100% | 92.9–100  |
| Agenda items | eScribe      |    50 / 50 |      50 |     100% | 92.9–100  |
| Votes        | CivicClerk   |   86 / 150 |      86 |     100% | 95.7–100  |
| Votes        | Legistar     |    50 / 50 |      50 |     100% | 92.9–100  |

Pooled, unweighted: meetings 183/187 (97.9%, 94.6–99.2), items 189/195 (96.9%, 93.5–98.6), votes
136/136 (100%, 97.3–100). The strata are not in proportion to each platform's size, so quote the
per-platform rows, not the pooled ones.

### By field

| Field                         | Platform     | Right / judged | 95% CI    |
| ----------------------------- | ------------ | -------------: | --------- |
| Meeting date                  | all four     |        186/187 | 97.0–99.9 |
| Meeting start time            | Legistar     |          50/50 | 92.9–100  |
| Meeting start time            | CivicClerk   |          50/50 | 92.9–100  |
| Meeting start time            | eScribe      |          20/20 | 83.9–100  |
| Meeting body (board) name     | Legistar     |          50/50 | 92.9–100  |
| Meeting body (board) name     | AgendaCenter |          48/48 | 92.6–100  |
| Meeting body (board) name     | CivicClerk   |          43/49 | 75.8–94.3 |
| Meeting body (board) name     | eScribe      |          34/37 | 78.7–97.2 |
| Agenda / minutes links        | AgendaCenter |          49/50 | 89.5–99.6 |
| Agenda / minutes links        | CivicClerk   |          49/50 | 89.5–99.6 |
| Agenda / minutes links        | Legistar     |          50/50 | 92.9–100  |
| Item title                    | CivicClerk   |          91/95 | 89.7–98.4 |
| Item title                    | Legistar     |          50/50 | 92.9–100  |
| Item title                    | eScribe      |          50/50 | 92.9–100  |
| Item number                   | CivicClerk   |          90/92 | 92.4–99.4 |
| Item number                   | Legistar     |          49/50 | 89.5–99.6 |
| Item number                   | eScribe      |          50/50 | 92.9–100  |
| Item outcome (passed, failed) | Legistar     |          50/50 | 92.9–100  |
| Member and vote value         | CivicClerk   |          86/86 | 95.7–100  |
| Member and vote value         | Legistar     |          50/50 | 92.9–100  |

Not field-checked: item section headings (all platforms) and CivicClerk item outcomes (they come
from minutes motions; the votes sample covers them). eScribe agenda links were not opened (they
answer 403 to our crawler).

## What was wrong (10 of 518 judged rows)

| Dataset  | Platform     |   n | Cause                                                                                                                                    |
| -------- | ------------ | --: | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Items    | CivicClerk   |   2 | Empty template heading with no number and nothing under it ("Legal", "Miscellaneous") stored as an item. One government, two meetings    |
| Items    | CivicClerk   |   1 | Placeholder row "See Uploaded Agenda" stored as an item. 74 live rows carry that title                                                   |
| Items    | CivicClerk   |   2 | Item number wrong: a parent "Agenda" row prefixed ("1.5" for a printed "5"), and "12" for a printed "XI"                                 |
| Items    | CivicClerk   |   1 | The portal's item title differs from the agenda PDF the clerk posted (site)                                                              |
| Meetings | CivicClerk   |   1 | A streaming-test event the portal lists, stored as a meeting                                                                             |
| Meetings | CivicClerk   |   1 | The "Minutes" link is the previous meeting's draft minutes, as the portal labels it (site; known CivicClerk caveat)                      |
| Meetings | AgendaCenter |   1 | The town posted another meeting's agenda under this date (site)                                                                          |
| Meetings | Legistar     |   1 | Cancelled on Legistar after our last read (2026-12-02 20:55 UTC); stored as not cancelled. Stale, not misread: the next load picks it up |

Field problems that did not make a row wrong:

- **CivicClerk body "General"**: the portal's catch-all category is stored as the meeting's body
  (5 of 50 sampled meetings; 3,513 CivicClerk meetings in all). The meetings index skill says a
  catch-all is stored as no body; the CivicClerk parser does not apply that rule. One more row
  stores the category "Committee/Task Force".
- **eScribe HTML entities**: body names keep `&amp;` and `&#39;` undecoded (3 of 37; 63 eScribe
  meetings in all).
- **Legistar item numbers** are composed from their heading ("B.3" for a "3." under heading
  "B"). Counted as right, the same as CivicClerk outline numbers ("6.a.1"). One Legistar number
  ("8-r(as)") is not kept because the parser does not read it as an item number.

## What could not be judged (82 of 600 rows)

- **CivicClerk votes, 64 of 150.** No minutes file posted (27), minutes with no text layer or
  over 150 MB (19), item not in the posted minutes (5), voice vote with no names (4), an action
  recorded with no vote (6), or a vote we could not tie to the item (3). Judged votes are only those
  whose minutes name the member under the stored vote, or record a unanimous or n-0 vote with the
  member present.
- **eScribe meetings, 13 of 50.** No agenda posted and an empty public page (11); an agenda
  posted only as a PDF, which answers 403 to our crawler (2).
- **CivicClerk items, 5 of 100.** The posted file is a meeting notice that lists no items (1) or a
  cancellation notice (2); a supplemental item added after the PDF (1); a file holding two
  meetings' action summaries (1).

If every unjudged row were wrong: CivicClerk votes 86/150 (57%), eScribe meetings 37/50 (74%),
CivicClerk items 89/100 (89%). The unjudged rows are mostly records the government never posted, so
these floors are very pessimistic.

## Method

- **Draw.** One seeded order (seed 20261203; a hash of the row id, `sample.sql`) over each frame:
  meetings not withdrawn (50 per platform), live agenda items (CivicClerk 100, Legistar 50,
  eScribe 50; AgendaCenter has no items), live votes on live items (CivicClerk 150, Legistar 50;
  eScribe records none). 600 rows from 313 governments. Strata are not proportional to platform
  size; results are reported per platform.
- **Fetch.** Every record was fetched once on 2026-12-03 with `projects/gap-map/scripts/check-fetch.mjs`:
  our user agent, robots.txt read before every request, at least 2 s per host, walls recorded and
  never worked around. Each answer's sha256 is in `checks.csv`. The files themselves were not
  stored in R2 (no admin key in this session).
- **What counts as the official record.**
  - AgendaCenter meetings: the agenda file on the government's own site (scans read by eye).
  - CivicClerk meetings: the posted agenda PDF; for meetings with no files yet, the portal's
    event record (`/v1/Events/{id}`).
  - CivicClerk items: the posted agenda PDF. CivicClerk votes: the posted minutes PDF.
  - eScribe meetings and items: the public agenda page (`Meeting.aspx`).
  - Legistar: the Legistar web API (`webapi.legistar.com`), the route the project's crawl rules
    allow. Legistar's agenda and minutes PDFs (`legistar1.com`, `legistar2.granicus.com`) are
    closed to crawlers by robots.txt, so Legistar rows were checked against Legistar's own live
    data, not against the clerk's printed minutes. This shows we stored what Legistar says now; it
    does not show Legistar matches the printed record.
- **Verdicts.** A meeting is right when its date, time and links match and it is a real meeting;
  an item when it is on that meeting's agenda with the stored title and number; a vote when the
  record shows that member casting the stored vote on that item. A body name that is only a
  category is a field error, not a row error.
- **Reading.** A script found each item title and each member's name in the extracted text; every
  case the script could not settle was read in full by the checker (an agent session), and
  the 52 vote matches the script settled were spot-checked.
- **Legistar requests: 201** (plus one robots.txt read), at least 5 s apart while the roll-call
  pass ran, with the chief's approval above 150. 50 of them were wasted: the first item pass used
  `/v1/{client}/eventitems/{id}`, which Legistar answers 404 for every client; the items were then
  read with `/v1/{client}/events/{id}/eventitems`, the loader's own route. No 429 or 5xx.
- **Other requests:** 485 to 224 hosts (433 read, 38 eScribe document walls, 7 files over 30 MB
  re-read with a 150 MB cap, 2 still too large).

## Limits

- n = 50 per platform cannot show 95% at the 95% level unless every row is right; about 400 per
  platform and dataset would be needed to separate 95% from 97%.
- Legistar rows are a consistency check against Legistar's live data (see Method).
- Rows cluster by government and meeting; the intervals assume independence and are somewhat
  optimistic. Counts are unweighted by population.
- Private names: `checks.csv` holds ids, URLs, verdicts and short notes only, no item titles,
  following the project's no-private-names ruling.

## After the fixes (2026-12-04)

The errors this check found were fixed and the affected rows re-shaped from stored answers (PRs
#316, #317, #327): 4,487 CivicClerk body names, 82 eScribe body names, and 523 CivicClerk template
headings and placeholders superseded. Seeded 20-row re-checks after each fix found 0 wrong rows.
The numbers above are the check as run on 2026-12-03 and were not re-drawn. Details:
[`2026-12-05-results-log.md`](2026-12-05-results-log.md#vendor-platforms-hand-check-then-fixes).
