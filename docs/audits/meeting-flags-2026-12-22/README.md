# Cancelled meetings and wrong minutes links: which rules are ready

Counts and ids only (ruling `odw-no-private-names`); reader sheets stayed outside git. Follows
[the check of new meetings](../new-meetings-check-2026-12-22/README.md). Nothing was fetched from a
platform and nothing was written to production.

## Result

| Rule                                                        | Hits | Judged | Right | Share | Wilson 95% | Verdict   |
| ----------------------------------------------------------- | ---: | -----: | ----: | ----: | ---------: | --------- |
| (a) cancelled, read from the platform's own record          |  501 |     96 |    95 | 99.0% | 94.3-99.8% | Ready     |
| (a) cancelled, read from document text (`not_held`)         |   10 |     10 |     9 | 90.0% | 59.6-98.2% | Not ready |
| (b) minutes that name another meeting's date (`other_date`) |   48 |     48 |    44 | 91.7% | 80.4-96.7% | Not ready |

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

**Text-based (a) is not used for the flag.** One of its 10 hits is a notice for another date (3444211).

All of this is self-hosted text. None of it shows how the rules do on platform documents.

## Proposed, not done

1. **Read what is already in R2.** The 31,326 stored CivicClerk agenda PDFs can test text-based (a) with no
   request to CivicClerk (`scripts/agenda-pdf-cancelled.mjs`, `core/src/doc-cancelled.ts`).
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

## Run card and what to mechanize next

- 212 rows read once each by three blind readers: 114 for the record (18 decoys), 73 for (b) (25 decoys),
  25 for text-based (a) (15 decoys). Decoys were in random order and not announced. 382,000 reader tokens.
- Seeds: `odw-v-meeting-flags-2026-12-22` and `odw-v-meeting-flags-c`; the record's hits stratified by
  platform, the other two rules in full.
- Mechanize next: a report after each load of new flags that also have minutes, a video or decided items,
  since those contradict a cancellation.
