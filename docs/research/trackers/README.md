# Topic trackers

Four topics followed through agenda items: data centers, tax incentives, opioid settlement money
and police surveillance technology. Each began as a pilot (`../<topic>-pilot/`, 2026-12-03), whose
files stay as they were. Here all four share one format, one script and one check.

- `topics.json`: what each topic covers, its categories, search terms and limits.
- `<topic>/rows.json` and `<topic>/meta.json`: the published format, below. Generated, never edited.

## Format

`rows.json` is `{format, topic, as_of, rows}`, one row per line. A row is one matter at one
government, at the meeting it reports.

| Field                                         | Meaning                                                                                                                                                    |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`, `topic`                                 | The row's lasting id (`dc-0001`), never used again for another row                                                                                         |
| `gov_id`, `government`, `state`, `population` | The government in the directory, its name as Census writes it                                                                                              |
| `date`, `body`, `platform`                    | The meeting. `dates` lists every meeting that took the matter up                                                                                           |
| `category`                                    | A key of the meta file's `categories`                                                                                                                      |
| `title`                                       | A short neutral description                                                                                                                                |
| `detail`                                      | Topic fields read from the quote (`technology`, `vendor`, `instrument`, `recipient`, `settlement`, ...), named in `detail_labels`                          |
| `outcome`                                     | `passed`, `failed`, `other`, or null: no outcome recorded. `outcome_text` is the record's own word, `outcome_basis` where it is (`platform` or `document`) |
| `amount_usd`, `amounts`                       | The largest dollar amount in the quote, and all of them. Null when none is stated. Never add them up                                                       |
| `quote`                                       | The record's words, exact, except that a private person's name is `[name withheld]`; the site reads it from the published title                            |
| `record_url`                                  | The government's public page for the item or meeting                                                                                                       |
| `source_url`, `sha256`, `stored_copy`         | The file the quote was found in, the hash of the copy stored, and its `source_snapshots` id                                                                |
| `item_ids`, `matter_key`                      | Agenda item ids in the public files; the key that groups one matter's rows                                                                                 |
| `evidence`                                    | `document`, `record` or `partial` (`evidence_levels` in the meta file)                                                                                     |
| `status`, `hold_reason`                       | Show only `shown` rows. `held` rows are kept with the reason                                                                                               |
| `label`                                       | Only when the row needs a note. `agenda_not_matched`: the meeting system's record, whose full item list we have not matched to the printed agenda          |
| `resident_words`                              | `true` when the item only reports what a member of the public said or signed up to say; the page and the CSV say so                                        |
| `added_on`                                    | The run that added the row                                                                                                                                 |

`meta.json` has the title, definition, `as_of` date, what was `searched` (items, governments,
states, people), `counts` of the shown rows, the hand check (`accuracy`), what the search is estimated
to miss (`missed`), the `limits`, and `reviewed_names`: places and firms in the quotes that a name
screen takes for people. **Publish a page only when `publishable` is true.**

- `accuracy` holds for one exact `rows.json` (`data_sha256`); any change to the rows makes it null.
  Its numbers are written by the script from the verdicts. `checks.json` keeps every round, also
  those that failed, with the rows found wrong. `corrected_after` lists the rows corrected after a
  passed check; each one that was in the check counts as wrong in the figure.
- `full_read` in `checks.json`: every row was read against its stored record (`read`, `wrong`) and
  mended before the one check that `accuracy` gives. `earlier` keeps the rounds of the files before
  it; none of them counts in the figure.
- `additions` in `checks.json`: rows added to a checked file, each read, with one check of their own.
  Added rows that failed it are not in `rows.json` as shown rows.
- One of the `limits` says how many known rows are not shown, and why.
- `minutes_check` in `topics.json` is the comparison of "passed" rows with the published minutes
  (seeded; ids of the rows that differed). The build writes it into every topic's `limits`.
- Quotes are at most 300 characters, exact, with "..." where cut.

## Reading it

- `outcome` follows the record's own action word. `other` means the matter was not settled (put off,
  recommended, a first reading, a hearing set, a direction to staff, a committee's or planning body's
  vote; the step stands in brackets after the record's word), or that word and mark disagree: show `outcome_text` with it. "; motion failed"
  after a wording means that motion did not carry. Results that stand only in running text were read
  by hand (`read_outcomes` in `topics.json`, `outcome_basis` `document`).
- When the portal lists the votes on a plain motion to approve but gives no result, the row is
  `passed` if at least three voted in favour and they are two thirds or more (`carriedByCount`);
  otherwise it stays `other` with the count. A committee's vote, a first reading and a title that
  denies the matter never count. On 2026-12-24 that rule gave the portal's own result on
  all 5,198 stored motions that have both. Of 7,314 motions of any kind with a result and more votes
  in favour than against, 8 had failed, so a bare majority is not enough.
- Held rows are not for showing and carry no quote. `not_in_public_data`: a pilot row whose item is
  not in the nightly public files, mostly CivicClerk items whose agenda has not been cross-checked
  against its PDF yet. Such a row comes back by itself when the item is published.
  `minutes_differ`: the final minutes say something else than the portal. `other_money`: the item is
  about another fund.
- `judgements.csv` has the reader's call per item, by title and not only by id, so a re-read keeps it.
- `topics.json` also has `withheld_names` (hashes of private people's names, masked in every
  output), `not_names` (words the screen hides by mistake) and `removed_rows` (ids taken out for good).

## Refresh

Skill `topic-trackers`. The search runs over the nightly public files, so it reads no database. Those
files print names as published; private names are masked before anything is written here.

## What a reader of a check must be given

Packets are made by one script, the same way for every row: each stored entry of the item, the
headings above it (a Legistar answer has an agenda order and a minutes order, never mixed), motions
on those headings, the meeting's consent entries, motions elsewhere that name the item, or the
document's text, and the whole meeting as a file to search. Someone who knows no result compares 20
packets with the stored files first. On 2026-12-24 a check was read on packets without some of this,
and had to be read again.

## The label rule, as the readers of a check get it

A label must be named in the record: the published titles, the quote and the item's own text
(description, action text, motions). It is never a fallback, never a guess, and never taken from a
company's or program's name. Other words with the same plain meaning count ("ALPR" is a license
plate reader). A kind with several parts is named when the record says any one of them. What the
kinds mean:

- "Discussion, update or other agenda item" claims only that the item was on the agenda.
- "New contract or purchase" is a contract or purchase that the record does not call a renewal, an
  extension or an amendment.
- "Study, statement, committee or discussion" includes an update, a presentation, a survey, a
  hearing and a communication to the body. A bare subject ("Data Centers") names none of them.
- "Kind not named in the record" is right only when no other kind in the list is named.

## How a surveillance row is read (fixed 2026-12-24, before the full read)

The definition is the one in `topics.json`. The label rule above holds, and for this topic:

- On the topic by itself, also when no police are named: license plate readers ("Flock cameras" and
  "Flock Safety" too), facial recognition, gunshot detection, a real-time crime center, a cell-site
  simulator, "drone as first responder", and local rules on surveillance technology.
- Only when the record ties it to police, a sheriff, another law enforcement body or public safety:
  a data platform, any other drone, security cameras, a camera trailer. A tie can stand in the item,
  the headings above it, its description or its department.
- Off the topic, whatever it names: a use that the record gives to a fire department, parking,
  permits, traffic counts or a private owner; body cameras alone; counter-drone equipment. A
  company's name without a technology is not enough, Flock Safety excepted. A remark on
  "surveillance" in general is not enough.
  (Made clearer on 2026-12-24 after the first pass of the full read and before the rows were judged
  again: the sentence before it asked for a tie to police of every item, and readers applied it
  differently.)
- "New contract or purchase": also a request for proposals, a trial and an equipment buy.
- "Grant, budget or payment": applying for or accepting a grant, a budget change, forfeiture funds,
  a payment.
- "Audit, report or oversight": an audit, a report on use, an answer to a grand jury or an auditor,
  the work of an oversight board.
- "Policy or rules": an ordinance, policy or standard on use, data or retention.
- When the record names several kinds, any one of them is right.
- Outcome: what the record says of this item at this meeting. "The file itself is marked ..." tells
  the status of the matter's file, which is not tied to the meeting; it is right when the record
  shows that status and no result of the meeting.
- A company is named only when the record names it. A technology is never taken from a company.
