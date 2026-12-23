# Cancelled meetings and wrong minutes links: which rules are ready

Counts and ids only (ruling `odw-no-private-names`); reader sheets stayed outside git. Follows
[the check of new meetings](../new-meetings-check-2026-12-22/README.md). The first check fetched nothing
and wrote nothing; the 1,000 fetched minutes, the 3,000 stored agendas and the flags applied came after it.

## Result

First check, on the material the rules were tuned on:

| Rule                                                        | Hits | Judged | Right | Share | Wilson 95% | Verdict   |
| ----------------------------------------------------------- | ---: | -----: | ----: | ----: | ---------: | --------- |
| (a) cancelled, read from the platform's own record          |  501 |     96 |    95 | 99.0% | 94.3-99.8% | Applied   |
| (a) cancelled, read from document text (`not_held`)         |   10 |     10 |     9 | 90.0% | 59.6-98.2% | Replaced  |
| (b) minutes that name another meeting's date (`other_date`) |   48 |     48 |    44 | 91.7% | 80.4-96.7% | Not ready |

Then on fresh rows, never used for tuning:

| Rule                                                         |   Read | Hits |     Right | Share | Wilson 95% | Verdict       |
| ------------------------------------------------------------ | -----: | ---: | --------: | ----: | ---------: | ------------- |
| (a) cancelled, from page 1 (`docSaysCancelled`), first 3,000 |  2,956 |   30 |        30 |  100% |  88.6-100% | Too few hits  |
| (a) the same rule, frozen, on the other 28,108 agendas       | 27,655 |  183 | 94 of 100 | 94.0% | 87.5-97.2% | **Not ready** |
| (b) minutes' date, CivicClerk and AgendaCenter               |    774 |   16 |        14 | 87.5% | 64.0-96.5% | Not ready     |

**Neither known failure is caught.** 741635 (CivicClerk) and 764978 (AgendaCenter) can only be seen in
their documents, as far as the stored rows show: no text of either is stored, and their titles and
document labels are plain. The raw CivicClerk listing also has a file name, which the row does not keep
when the file has a type; for 741635 it was not checked.

## What is stored

| Platform     | Document texts stored | Of them readable |
| ------------ | --------------------: | ---------------: |
| AgendaCenter |                    29 |               18 |
| CivicClerk   |                     1 |                0 |
| Legistar     |                     0 |                0 |
| eScribe      |                     0 |                0 |
| Self-hosted  |                 7,553 |            4,852 |

These are document URLs, not meetings. The texts come from the check of self-hosted documents
(`/admin/meetings/doc-texts`), so the platform rows are strays. Also stored: 31,326 CivicClerk agenda
PDFs, raw in R2, which `GET /receipts/snapshot/:id` serves to the admin key; agenda items for CivicClerk, Legistar and eScribe, which
hold item titles and not the first page.

## Rule (a): the platform's record

`core/src/meeting-flags.ts`, called by all four listing parsers: on titles for AgendaCenter and
CivicClerk, on the body for Legistar, and on type, name and document labels for eScribe. Legistar's
agenda status and comment keep the old pattern, because neither is in D1 to test a wider one on; labels
on the other platforms gave no new flag. It adds misspellings ("Cancelation",
"CANCELLD"), Spanish, "- Cancel", Legistar bodies ("… - CANCELLED") and the "Notice of Cancellation"
document that eScribe lists on a meeting it never renames. A title in a newly read spelling, or any
document label, that names a date must name this meeting's. The cancellation of a thing (taxes, a
contract) no longer counts, unless the phrase goes on to name a meeting ("… of Tax Board Meeting").

Dry run over the 24,369 stored rows (a row per meeting and matching document) that are flagged or mention
a cancellation in their title, body or a document label:

| Platform     | Flags to set | To clear | Judged | Right |
| ------------ | -----------: | -------: | -----: | ----: |
| AgendaCenter |          251 |        7 |     40 |    39 |
| eScribe      |          187 |        0 |     30 |    30 |
| Legistar     |           57 |        0 |     20 |    20 |
| CivicClerk   |            6 |        0 |      6 |     6 |

- Weighted by platform the score is 98.7%. The miss, 171650, was judged unclear, not wrong: a notice for
  "March and April" on a March 31 row.
- The 7 to clear are all "Request for Cancellation of Taxes". They were read by the builder, not blind.
- The rule still misses some. Of 18 unflagged rows mixed in as decoys, the reader called 8 cancelled.
- Two independent reviews of the code then found wrong flags on made-up labels and titles (another day
  with no year, reports that mention cancellations, boards named after taxes). The rule was tightened; the
  dry run gives the same 501 and 7, so the blind check still applies.
- Cross-check of the 501: 1 has minutes (219435), 3 have a video link, none has a decided item.

**Limits.** The rule was tuned on this same list, so the check is blind but not a fresh holdout. It
judges what the platform's record says, not the documents. One reader, no second.

**How it shows.** It sets the existing `meetings.cancelled`, whose source is the row's own listing
snapshot. Public pages already hide cancelled meetings, so these 501 would leave the lists.

- **Merging changes production by itself:** each later load writes the flag for the meetings it reads.
- For the rest, after the deploy: `meetings-reshape.mjs --platform <p> --field cancelled`, a dry run
  unless `--apply` is given. It may show fewer than 501, because a stored listing can be older than the
  notice.

## Rules on document text

**(b) is not ready.** Of the 4 not right, one is a stale header on the right minutes (3452511), two name
a date that may be a typo (3245787, 3267125) and one opens with notices of other meetings (3507604).
Requiring a larger gap between the dates does not help: over 7 days, 21 of 24 are right.

Two misreadings were fixed first, both found on this same material: a scanner's "l3th", and spaces inside
"4 /3/2024". That took the hits from 50 to 48 and changed no other verdict among 7,671 row-documents. The classifier
still only holds back self-hosted rows, as before; there a wrong hit hides a row and never changes one.

**`not_held` is not used for the flag.** One of its 10 hits is a notice for another date (3444211). A narrower
rule replaces it, see "Stored agendas".

All of this is self-hosted text. How the rules do on platform documents is in the two
sections on fresh rows below.

## Proposed, not done

1. **Read what is already in R2.** Done for all of them, see "All stored agendas"
   below: the rule does not pass.
2. **A minutes sample for (b).** Done, see "Fresh minutes" below: the rule does not pass.
3. **Where a text-based result would live.** `meetings.cancelled` and the links are overwritten by every
   load, so neither can hold it. See "Design: a findings table" below. It needs a migration, which needs
   approval.

## Fresh minutes: rule (b) on platform documents

After the first check, 500 minutes each from CivicClerk and AgendaCenter were drawn by seed and fetched
politely (at least 2 s per host, robots.txt honoured, no walls or robots blocks met). None of them was used
to tune the rule. Page 1 had text in 774; 193 are scans, 16 were not PDFs, 15 were too large and 1 gave no
answer.

| Platform     | Readable | Flagged | Rate |   Right |
| ------------ | -------: | ------: | ---: | ------: |
| CivicClerk   |      404 |      11 | 2.7% |  9 / 11 |
| AgendaCenter |      370 |       5 | 1.4% |   5 / 5 |
| Both         |      774 |      16 | 2.1% | 14 / 16 |

- **87.5% (Wilson 64.0-96.5%): not ready.** No link is hidden by this rule. The two wrong hits are a stale
  header on the right minutes (772265) and a mistyped header on the right, cancelled, meeting (393443).
- Confirmed links to another meeting's minutes: CivicClerk 772169, 731806, 12617, 19498, 96741, 91364,
  79002, 106123, 45790; AgendaCenter 161461, 3811, 197123, 125237, 182126. The reader found one more among
  the 50 decoys, 112484.
- The same classifier's `other_type` (5) and `other_government` (1) hits were all wrong here. They must not
  be used on platform documents.
- One blind reader, 73 rows. Seeds: `20261222` for the draw, `odw-minutes-fresh-2026-12-22` for the sheet.

A reviewed list, where a person or reader confirms each hit, would work at this rate. It needs the table in
proposal 3, so it waits for that decision.

## Stored agendas: cancelled, from page 1

`core/src/doc-cancelled.ts` replaces `not_held` for this purpose. It takes only cancellations, not
postponements or date changes, and only of the meeting's own day. It was written on the self-hosted texts
and the fetched minutes, then run once, unchanged, over CivicClerk agenda PDFs it had never seen
(`scripts/agenda-pdf-cancelled.mjs`, read-only, nothing fetched from CivicClerk).

- 3,000 of the 31,326 stored agendas, drawn by seed, one per meeting. 2,956 have readable text, 44 are scans.
- **30 hits (1.0%), all 30 right in a blind check** with 40 decoys, 30 of which also mention a cancellation.
  No hit has the platform's cancelled flag or "cancel" in its title.
- Among those 30 decoys the reader found one miss, 179495: a stamp at the foot of a full agenda. It rightly
  left alone two agendas where only one session was cancelled (378208, 183110).
- A code review then found invented inputs on which a held meeting would be called cancelled ("not
  cancelled", one session, another body, a condition). The rule was tightened for them; over the same 2,956
  texts it gives the same 30 hits.
- This sample suggested about 320 hits in all stored agendas. Reading them all gave 213.
- Limits: 30 hits are fewer than the 60 asked for, so the lower bound is 88.6%. One blind reader. Only
  CivicClerk, and only agendas stored for the agenda-items cross-check: 741635 has no stored PDF and is still not caught.

Hits, by meeting id: 29687, 48286, 50531, 63871, 64218, 66066, 66395, 75534, 96479, 99085, 103797, 103831,
103918, 110534, 110578, 110672, 116457, 129397, 155459, 299903, 316082, 316544, 317881, 380072, 380094,
380108, 389639, 392419, 393723, 394300.

**Nothing is applied from this.**

## All stored agendas: the rule is not ready

The chief then asked for the rest: 28,108 more agendas, one per meeting, with the rule frozen at commit
3ce2c7b. All were read with no failed reads; 27,655 have readable text and 453 are scans.

- **183 hits (0.7%) from 41 governments.** The platform flags none of them as cancelled. With the first sample: 213
  hits in 30,611 readable agendas.
- **94 of 100 sampled hits are right (94.0%, Wilson 87.5-97.2%), below the 95% bar.** The rule was not changed
  after this, and the result is not pooled with the first 30.
- All 6 wrong hits have one cause: **only part of the meeting is cancelled.** Four are one city's agendas where
  the 4:00 PM special meeting is cancelled and the listed 5:30 PM meeting is held (378213, 378217, 378220,
  378231). In one only the in-person format is cancelled (92074), in one an information session (138706). Two unjudged hits
  from that city have the same wording and are likely wrong too (378197, 378237).
- **It misses many.** Of 214 non-hits that contain "cancel", 100 were read: 34 are for a cancelled meeting
  (34%, 25.5-43.7), so about 73 of the 214. The rule finds roughly 70% of the cancellations whose page 1 says
  "cancel". Scans and other wordings are not counted.
- Sample: hits taken in turn from each government, so that no large one dominates; it is not a plain random
  share of all hits. Non-hits are a plain random draw. Mixed on two sheets, one blind reader per sheet.
- Not used in either sample: meetings whose minutes had served for tuning.

Judged hits: 999, 29490, 48046, 48269, 50655, 50671, 50673, 50696, 63870, 64338, 64423, 65037, 65946, 66348, 66690,
66692, 76204, 76303, 77397, 78588, 78602, 78607, 78713, 88455, 92074, 96256, 96259, 96260, 96430, 103798,
103799, 103809, 103917, 110439, 110553, 110670, 110679, 122533, 122534, 122545, 129410, 129414, 138706,
139918, 140000, 146664, 150635, 150644, 150726, 153184, 153188, 153190, 154214, 155277, 158450, 164618,
164624, 164693, 164696, 165500, 180842, 183256, 306560, 307272, 307273, 307479, 316453, 316880, 317318,
317890, 378213, 378217, 378220, 378231, 380084, 380105, 382318, 382891, 382895, 382921, 387491, 388650,
388674, 389083, 389099, 389410, 389791, 391777, 391826, 391828, 391938, 392411, 393733, 393741, 393749,
393752, 394274, 394290, 394326, 394489.

Judged non-hits: 18388, 33370, 33518, 33528, 34265, 49738, 49739, 49754, 49758, 49760, 49769, 49773, 49774, 49805, 49812,
49814, 49824, 49838, 49844, 49848, 49850, 49857, 51665, 52080, 52897, 64213, 66685, 67240, 90347, 92091,
94414, 96158, 97670, 99072, 104356, 104601, 109331, 110680, 111535, 111881, 111894, 116447, 116468, 117199,
117587, 120716, 122692, 122718, 122720, 122739, 122854, 123238, 123244, 123245, 123248, 123252, 123264,
123309, 123311, 125611, 126672, 131377, 139951, 140012, 146671, 146690, 148222, 150424, 153896, 161759,
165933, 165940, 170471, 180821, 181550, 181553, 182209, 182213, 182216, 298695, 300856, 305264, 306559,
316083, 316449, 317069, 317077, 317081, 317313, 377663, 378408, 378439, 381557, 381874, 382442, 387334,
387380, 387449, 388210, 392825.

A rule that runs without review needs a fix for part-meeting notices and a test on agendas stored after today,
because every agenda stored so far has now been used.

## The reviewed list

Every hit, and every non-hit whose page 1 contains "cancel", has now been read against the listed meeting's
body and day, one blind reader per sheet. The last 200 were also judged against its start time; of the earlier
"cancelled" ones, those whose page names another time were read again.

| Source                           | Read | Cancelled | Only a part |       Wrong | Unsure |
| -------------------------------- | ---: | --------: | ----------: | ----------: | -----: |
| All hits of the rule             |  213 |       202 |           7 |           1 |      3 |
| All non-hits containing "cancel" |  247 |        62 | not counted | not counted |      0 |

- **264 meetings are confirmed cancelled.** The platform flags none of them.
- The rule found 202 of the 264 (77%); the 62 it missed are mostly stamps and wordings it does not know. Agendas
  that are scans (497) or that never say "cancel" on page 1 were not read, so this is not every cancelled meeting.
- **Second look at the 10 close calls**, from the full PDF, the minutes, video and decided items on record and the
  body's other meetings that day. Eight are cancelled: five are large stamps across the agenda, which look
  like stray words in the extracted text. Two are now unsure: 64423 (the notice is for a special meeting, which the platform lists
  separately that evening as 64422) and 387491 (the notice names one of the two bodies in the listing).
- **The same evidence check on every confirmed meeting** found nine with minutes or a video. One is now unsure:
  64338 has a recording although its agenda says cancelled. Three have minutes that fit a cancellation: a notice
  (88455), "No Meeting was held" (170477) and an empty form (180821). Five have livestream links from one town, whose notices name the day (four show a posting date two weeks or more ahead) (103831, 103902, 103906, 103918, 103936); the videos were not opened.
- None of the 264 has a decided agenda item.
- The three unsure ones must not be shown. Counting them as not right, 202 of 213 hits are right (94.8%), which
  agrees with the sample: the rule is not ready to run without review.
- The list (meeting id, snapshot id, verdict, source) is on the Desk, `notes/odw-cancelled-reviewed`. Nothing is
  written to production; showing it needs the table below.
- For any later rule: a stamp is easy to see on the page and hard to see in its text, and a second listing of the
  same body on the same day must be checked.

## Design: a findings table

No migration is written. `meeting_doc_findings`, one row per meeting, kind and document:

| Column                               | Meaning                                                                 |
| ------------------------------------ | ----------------------------------------------------------------------- |
| `meeting_id`                         | The meeting                                                             |
| `kind`                               | `cancelled` or `minutes_other_meeting`                                  |
| `document_url`, `snapshot_id`        | The document as linked, and the stored file it was read from            |
| `quote`                              | The notice's words, so a reviewer and a reader of the page can check it |
| `rule_version`                       | Which rule found it                                                     |
| `status`                             | `proposed`, `confirmed`, `rejected` or `withdrawn`                      |
| `reviewed_by`, `reviewed_at`, `note` | The reader's or person's verdict                                        |
| `found_at`                           | When it was found                                                       |

- **Unique** on meeting, kind and document URL, so a rerun updates its own row and never touches a verdict.
- **How a load keeps it:** loads go on writing `meetings.cancelled` from the platform's record and never touch
  this table. A meeting shows as cancelled when the flag is set _or_ it has a `confirmed` cancelled finding.
- **When it lapses:** if the meeting's date, or the URL of the document, no longer matches, the finding stops
  counting and goes back to `proposed`. A cancelled meeting can be put back on.
- **Who reviews:** a blind reader confirms or rejects each `proposed` row, and the chief reads what the reader
  finds unclear. Nothing `proposed` is public. A rule may confirm by itself only after it passes 95% on at
  least 60 fresh hits.
- **Never deletes:** a wrong finding is set to `rejected` or `withdrawn`, and the page goes back to the
  platform's record.

## Applied to production

On 2026-12-22 the chief applied the record rule through the reshape route: **518 flags set, 7 cleared**.

| Platform     | Set | Cleared |
| ------------ | --: | ------: |
| AgendaCenter | 268 |       7 |
| eScribe      | 187 |       0 |
| Legistar     |  57 |       0 |
| CivicClerk   |   6 |       0 |

The dry run had said 501; newer loads added the rest. The chief read the record of every changed row before
applying. That was a full read by the same people who own the rule, **not a true holdout**. 219435, which has
minutes, was checked apart: its minutes say the meeting was cancelled.

## "No meeting" titles (2026-12-23)

Some sites list a notice that there is no meeting as if it were a meeting: "Zoning Board - NO MEETING", "No July
Meeting", "NOT HELD - Parks Committee". `titleSaysNoMeeting` (`core/src/meeting-flags.ts`) now reads such a title as
cancelled, on every platform that gives us a title. It leaves alone another gathering in the same title (a work
session when there is "no regular meeting"), another date, and a meeting that only lacks something ("no agenda").

**What it changes** on the public export of 2026-12-23: 519 meetings of 133 governments, none flagged before.

| Platform     | Titles read | Newly flagged |
| ------------ | ----------: | ------------: |
| AgendaCenter |     253,034 |           387 |
| CivicClerk   |     115,888 |           132 |
| Legistar     |      39,312 |             0 |
| eScribe      |       1,674 |             0 |

Legistar's comment and status are not in the export, so what the rule finds there was not measured.

**Check.** Two readers, blind to the rule, to each other and to the decoys, judged each listing from its documents.

- First draw (seed 20261223), 60 rows: 59 right. The one miss was titled "No Meeting Agenda": the agenda was missing, the
  meeting was held. The rule no longer reads those (13 fewer hits, ten of them read, nine of those held).
- Of those 60 rows, 58 are still hits, all right. A second draw after the change (seed 20261224, rows with no
  minutes or video) added 14, all right: **72 of 72** (95% interval 94.9% to 100%). All 20 decoys were read as held.
- A code review then named 30 made-up titles of held meetings that the rule flagged ("No meeting Nov 11, meeting moved
  to Nov 18", "Council Meeting (No Planning Commission Meeting)"). It now leaves those alone. On the export that took
  away two hits, neither of them judged.
- The rule was tuned on the list the first draw came from, so only the second draw is fresh.
- Hits with minutes or a video were read in full, since those contradict the title. Beside one in the
  first draw, 10 remain: 8 right, one unclear
  (814831, members met without a quorum), one wrong (58390: signed minutes show the meeting was held).

## Run card and what to mechanize next

- 212 rows read once each by three blind readers: 114 for the record (18 decoys), 73 for (b) (25 decoys),
  25 for text-based (a) (15 decoys). Decoys were in random order and not announced. 382,000 reader tokens.
- Seeds: `odw-v-meeting-flags-2026-12-22` and `odw-v-meeting-flags-c`; the record's hits stratified by
  platform, the other two rules in full.
- Fresh rows: 73 read for minutes and 70 for stored agendas, one blind reader each, about 290,000 reader
  tokens. Seeds: `odw-agenda-pdf-cancelled-2026-12-22` for the draw, `odw-agenda-pdf-sheet-2026-12-22` for the sheet.
- All stored agendas: 28,108 read in 50 minutes at 3 at a time; 200 rows judged by two readers, about
  281,000 reader tokens. Seed: `odw-agenda-pdf-full-2026-12-22`. The last sheet: 104 rows, one reader, about 135,000 tokens,
  seed `odw-cancelled-rest-2026-12-22`. Then 117 non-hits, one reader, about 169,000
  tokens, seed `odw-cancelled-rest117-2026-12-22`, and 14 full PDFs and 3 minutes files read by the builder, who knew
  the first verdicts.
- Mechanize next: propose findings with `docSaysCancelled` when the agenda cross-check stores a PDF, once there is a place to
  keep the answer.
- Also: a report after each load of new flags that also have minutes, a video or decided items,
  since those contradict a cancellation.
