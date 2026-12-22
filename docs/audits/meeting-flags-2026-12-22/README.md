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

| Rule                                                                |  Read | Hits | Right | Share | Wilson 95% | Verdict          |
| ------------------------------------------------------------------- | ----: | ---: | ----: | ----: | ---------: | ---------------- |
| (a) cancelled, from page 1 (`docSaysCancelled`), CivicClerk agendas | 2,956 |   30 |    30 |  100% |  88.6-100% | Passes, few hits |
| (b) minutes' date, CivicClerk and AgendaCenter                      |   774 |   16 |    14 | 87.5% | 64.0-96.5% | Not ready        |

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

1. **Read what is already in R2.** Done for a sample of 3,000, see "Stored agendas" below: the rule passes.
2. **A minutes sample for (b).** Done, see "Fresh minutes" below: the rule does not pass.
3. **Where a text-based result would live.** `meetings.cancelled` and the links are overwritten by every
   load, so neither can hold it. It needs a migration, which needs approval: a table
   `meeting_doc_findings` (meeting_id, kind `cancelled` or `minutes_other_meeting`, document URL,
   snapshot_id, rule version, date found, status), unique on meeting, kind and URL. Pages would treat an
   active `cancelled` finding like the flag, and leave out a minutes link only while the row still has
   the URL the finding names. Nothing is deleted, and a finding can be switched off.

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
- At this rate about 320 of the 31,326 stored agendas (Wilson 220-450) are for a cancelled meeting that we
  show as held.
- Limits: 30 hits are fewer than the 60 asked for, so the lower bound is 88.6%. One blind reader. Only
  CivicClerk, and only agendas stored for the agenda-items cross-check: 741635 has no stored PDF and is still not caught.

Hits, by meeting id: 29687, 48286, 50531, 63871, 64218, 66066, 66395, 75534, 96479, 99085, 103797, 103831,
103918, 110534, 110578, 110672, 116457, 129397, 155459, 299903, 316082, 316544, 317881, 380072, 380094,
380108, 389639, 392419, 393723, 394300.

**Nothing is applied from this.** The flag column is rewritten by every load, so these results need the
table in proposal 3.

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

## Run card and what to mechanize next

- 212 rows read once each by three blind readers: 114 for the record (18 decoys), 73 for (b) (25 decoys),
  25 for text-based (a) (15 decoys). Decoys were in random order and not announced. 382,000 reader tokens.
- Seeds: `odw-v-meeting-flags-2026-12-22` and `odw-v-meeting-flags-c`; the record's hits stratified by
  platform, the other two rules in full.
- Fresh rows: 73 read for minutes and 70 for stored agendas, one blind reader each, about 290,000 reader
  tokens. Seeds: `odw-agenda-pdf-cancelled-2026-12-22` for the draw, `odw-agenda-pdf-sheet-2026-12-22` for the sheet.
- Mechanize next: run `docSaysCancelled` when the agenda cross-check stores a PDF, once there is a place to
  keep the answer.
- Also: a report after each load of new flags that also have minutes, a video or decided items,
  since those contradict a cancellation.
