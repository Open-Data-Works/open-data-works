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
| `quote`                                       | The record's words, exact, except that a private person's name is `[name withheld]`                                                                        |
| `record_url`                                  | The government's public page for the item or meeting                                                                                                       |
| `source_url`, `sha256`, `stored_copy`         | The file the quote was found in, the hash of the copy stored, and its `source_snapshots` id                                                                |
| `item_ids`, `matter_key`                      | Agenda item ids in the public files; the key that groups one matter's rows                                                                                 |
| `evidence`                                    | `document`, `record` or `partial` (`evidence_levels` in the meta file)                                                                                     |
| `label`                                       | `agenda_not_matched`: the meeting system lists the item, but it was not matched to the printed agenda. The page must say so                                |
| `label_from`                                  | Where the record names the kind: `title`, `heading` (of the agenda section) or `motion`. On rows of topics with a rules module                             |
| `label_words`                                 | The heading or motion the kind was read from. Only beside `label_from` `heading` or `motion`; never in a topic with `titles: published_only`               |
| `status`, `hold_reason`                       | Show only `shown` rows. `held` rows are kept with the reason                                                                                               |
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
- One of the `limits` says how many known rows are not shown, and why.
- `minutes_check` in `topics.json` is the comparison of "passed" rows with the published minutes
  (seeded; ids of the rows that differed). The build writes it into every topic's `limits`.
- Quotes are at most 300 characters, exact, with "..." where cut.

Six more topics have an entry with `rules`; none is a page yet: government AI,
housing and zoning, contracts without bidding, energy siting, immigration enforcement, and claims and
lawsuits. A module in `scripts/lib/topic-candidates/` decides what is on the topic; the skill has the
details. Settlements goes to the principal as a private preview first, and its rows have no quote but
`title_item_id` (the item whose published title the page shows) and `stored_copy` (the snapshot
that was checked; the title is hidden once the item points at another).

## Reading it

- `outcome` follows the record's own action word. `other` means the matter was not settled (put off,
  recommended, a first reading, a hearing set, a direction to staff, a committee's or planning body's
  vote; the step stands in brackets after the record's word), or that word and mark disagree: show `outcome_text` with it. "; motion failed"
  after a wording means that motion did not carry. Results that stand only in running text were read
  by hand (`read_outcomes` in `topics.json`, `outcome_basis` `document`).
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
