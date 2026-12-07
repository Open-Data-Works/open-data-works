# Swagit published transcripts: pilot (2026-12-03)

Follow-up to [`../transcripts-feasibility/`](../transcripts-feasibility/README.md) (route a: take
the text a host already publishes, where its robots.txt allows). Research only: no video or audio
was downloaded, nothing was stored in R2 (it waits on Granicus; see "Storage" below), no money was spent. Every
request went through [`check-fetch.mjs`](../../../projects/gap-map/scripts/check-fetch.mjs)
(robots.txt read first, our User-Agent, at least 5 s per host).

## The answer

- **A full Swagit load would yield about 1,450 meetings and 2,900 hours of transcript a year, from
  about 59 governments** (estimate, method below). Transcript text costs nothing to compute and
  **under $0.01 a month in R2** per year of archive.
- **Swagit is in 85 directory governments** (11.0M people, 21 states), 31 of them with Swagit links
  on 12 months of ODW meetings rows ([`tenants.csv`](tenants.csv)).
- **Who publishes text:** of 29 governments whose meetings rows link a Swagit video page, **20
  published a transcript** on at least one of 3 sampled meetings (17 on all 3). By meetings, 49 of
  78 video pages (63%); by hours, 71 of 110 h (65%). The 20 cover 4.4M of the 5.3M people.
- **Quality:** usable for search and "find the moment", not as a record. On 20 passages checked
  against the official minutes, the motion's wording matched in 18 (2 partial), and the
  timestamp fell inside the right agenda item in 20 of 20. But the outcome matched fully in only 10
  of 16 votes (6 lack the tally), and the mover and seconder were recoverable in full in only 7 of 16. There are no reliable speaker names; surnames are often misspelled.
- **Linking to ODW meetings is direct** for rows that link `/videos/<id>` (1,183 rows in 12 months,
  31 governments): the page is the meeting. Rows that link `/events/<id>` (396 rows, 10
  governments) **cannot be joined**: the event page carries no video id.
- **Ask before bulk use.** robots.txt allows everything, but Granicus's site terms say "individual
  and private use" (feasibility §2). A written OK from Granicus should come before a full load.

## 1. Sample

- **Frame:** every ODW meetings row (dated 2025-12-01 to 2026-12-02, not cancelled) whose
  `video_url` is on `*.new.swagit.com` and is a `/videos/` or `/events/` link. That is 31
  governments.
- **Draw:** 3 rows per government, ordered by `(id * 2654435761 + 20261203) % 2^32` (seeded, fixed).
  93 meetings: [`sample.csv`](sample.csv). Query:

  ```sql
  WITH c AS (SELECT m.id, m.government_id, ((m.id * 2654435761 + 20261203) % 4294967296) AS h
    FROM meetings m WHERE m.video_url LIKE '%.new.swagit.com/%'
      AND (m.video_url LIKE '%/videos/%' OR m.video_url LIKE '%/events/%')
      AND m.meeting_date BETWEEN '2025-12-01' AND '2026-12-02' AND m.cancelled = 0)
  SELECT * FROM (SELECT *, row_number() OVER (PARTITION BY government_id ORDER BY h) rn FROM c)
  WHERE rn <= 3;
  ```

- **Fetch:** one GET per meeting (93), all `fetched`, no robots refusal, no 4xx/5xx.
  [`parse_pages.py`](parse_pages.py) measures each page without keeping its text:
  [`pages.csv`](pages.csv).

## 2. What a Swagit video page carries

| Part                                                                              | Where                                  | Seen in sample                              |
| --------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------- |
| Transcript, each fragment with a start time (seconds)                             | `#transcript-fragments` on the page    | 49 of 78 video pages                        |
| Same text as a plain file, with `[hh:mm:ss]` every ~5 min and agenda-item headers | `/videos/<id>/transcript` (text/plain) | checked on 1 video                          |
| Agenda index: item titles with start and end seconds                              | `playerControl` elements               | 72 of 93 pages                              |
| Agenda document link                                                              | `iframe#document`                      | Swagit upload 54, Legistar 18, CivicClerk 3 |
| Video                                                                             | HLS stream                             | not touched                                 |

- **What the text is:** every transcript is upper case (78.8–100% of letters), the house style of
  broadcast closed captioning. Two styles show up: line captions (~330–2,000 fragments an hour,
  33 meetings) and word-chunk captions (~8,400–11,600 an hour, 16 meetings at Dallas, Dickinson,
  Hilton Head, Hopewell, Jackson County and York County). Both say the text "has not been edited" (feasibility §2).
- **Speakers:** 7 of 49 transcripts mark speaker changes with `>>`; one (Baton Rouge) names
  speakers in line ("NAME:"), another (Midland) sometimes names the judge, once wrongly. None
  gives reliable speaker identity.
- **Gaps:** the median longest silence between fragments is 25 s; 3 transcripts have gaps over 2
  minutes (7 gaps, longest 282 s). One Midland transcript stops at 1 h 46 m of a 2 h 39 m indexed
  meeting.
- **Pace:** median 149 words a minute of meeting; median transcript 11,300 words.
- **Not seen:** caption files (`.vtt`, `.srt`). The player's captions are in-band in the video
  stream, so reading them means taking the video, which we do not do.

## 3. Quality: 20 passages against the official minutes

- **How picked:** 10 meetings with a transcript and minutes we may fetch (AgendaCenter or
  CivicClerk; Legistar PDF hosts disallow crawlers), the first in sample order per government
  (Hopewell's minutes are a scanned image, so Galveston replaced it). In each, the **first two
  motions in the minutes**, or for a workshop without motions the first two summarised points.
- **How judged:** the transcript window at that moment against the minutes. Results per passage:
  [`quality_check.csv`](quality_check.csv). No transcript text is committed: spoken text names
  residents (rulings/odw-no-private-names); the time code points to the passage on the public page.

| Check                                      | Match | Partial | Miss | n/a (workshop) |
| ------------------------------------------ | ----: | ------: | ---: | -------------: |
| Passage inside the right agenda-index item |    20 |       0 |    0 |              0 |
| Motion wording or summarised point         |    18 |       2 |    0 |              0 |
| Outcome (passed, tally, who voted no)      |    10 |       6 |    0 |              4 |
| Mover and seconder                         |     7 |       4 |    5 |              4 |

- **What goes wrong:** named terms misheard ("Rural Estate" as "rural in a state", "Bayou" as
  "bio", "Route 206" as "route 26", a statute cite off by one digit); surnames spelled by sound;
  voice votes ("all in favor") give no tally, and a 3–2 split shows only as one "aye" after "any
  opposed"; "so moved, second" carries no names. Roll-call bodies (York, Wasco) come out best: the
  clerk restates mover, seconder and each vote.
- **Not checked:** accuracy of discussion text in general (only motion moments and two workshop
  summaries), and the 29 video pages with no transcript (no text to check).

## 4. Linking transcripts to ODW meetings

- **`/videos/<id>` rows (78 of 93 in the sample):** the fetched page is that meeting's video;
  `meeting_id` joins directly. 1,183 such rows in 12 months across 31 governments.
- **`/events/<id>` rows (15 of 93; all 3 at Coral Gables and Harlingen):** the event page is a
  finished live stream with no video id or transcript. 396 such rows in 12 months across 10
  governments. Joining them needs the tenant's archive listing (`/views/<n>`, server-rendered with
  date, title and duration, seen at Bay City), matched on date and body. Not built.
- **Below the meeting:** the agenda index gives each item's start and end, and 18 pages link the
  Legistar agenda; Legistar item titles in the index carry the file number (e.g. `15-8640`), which
  could tie a transcript span to an ODW agenda item. Not built.
- **Old hosts:** 57 rows link `*.swagit.com/play/...` (6 governments, all before 2025). Not
  sampled.

## 5. What a full load would yield

|                                     | Per year (estimate) | How                                                                            |
| ----------------------------------- | ------------------: | ------------------------------------------------------------------------------ |
| Swagit governments in the directory |                  85 | [`tenants.csv`](tenants.csv)                                                   |
| Meetings on video                   |              ~2,230 | 19 tenants measured in feasibility (712 videos) + 66 others at the median (23) |
| Hours of video                      |              ~4,430 | 19 measured (1,728 h) + 66 at the median (41 h)                                |
| Governments with transcripts        |                 ~59 | 69% (20 of 29 in the sample)                                                   |
| Meetings with transcripts           |              ~1,450 | 65% of meetings                                                                |
| Hours of transcript                 |              ~2,900 | 65% of hours                                                                   |
| Words                               |                ~26M | 149 words a minute                                                             |

- **Archive depth:** archives go back years (Bay City lists videos from 2020). Whether older
  videos have transcripts was **not checked**; the sample covers 12 months only.
- **Uncertainty:** the 66 tenants not measured are assumed median, and Dallas alone is 865 h a
  year, so the hours could be off by a third either way.

### R2 cost

- **Plain transcript file** (`/videos/<id>/transcript`): ~55 KB an hour, byte-identical on
  re-fetch. 2,900 h ≈ 160 MB a year ≈ **$0.002 a month** at $0.015/GB.
- **Whole video page** (fine timestamps and the agenda index): ~0.86 MB a transcribed hour, ≈ 2.5 GB
  a year ≈ **$0.04 a month**. Its bytes change on every fetch (a per-request
  `authenticity_token`), so the archive's sha-match check (`research-snapshots.mjs verify`) cannot
  store it as is.
- **Requests:** about 1,450 transcript GETs plus up to 2,230 page GETs a year, spread over 85
  hosts; R2 writes under $0.01.

## 6. Storage (not done)

The sources rule wants each file stored raw in R2. The research archive's registry has no topic
for transcripts, so storing needs a small code PR (like #273) adding one. Recommended: store the
plain `/transcript` file (stable bytes) for the 49 transcribed sample meetings, plus the 11 minutes
PDFs used in §3: about 60 GETs, under 30 MB.

**Storage waits on written permission from Granicus/Swagit** (decided 2026-12-03). Their terms
say "individual and private use", and a raw archive copy goes beyond a one-off read. Nothing from
this pilot is stored until Granicus confirms in writing; the question is with the principal.

## Files

- [`sample.csv`](sample.csv): the 93 sampled meetings rows.
- [`pages.csv`](pages.csv): one row per sampled page (no text), with the page's sha256.
- [`quality_check.csv`](quality_check.csv): the 20 passages and verdicts.
- [`tenants.csv`](tenants.csv): every directory government with a Swagit link.
- [`parse_pages.py`](parse_pages.py): `python3 -I parse_pages.py FETCH_DIR sample.csv > pages.csv`.
