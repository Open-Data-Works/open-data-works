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
| `status`, `hold_reason`                       | Show only `shown` rows. `held` rows are kept with the reason                                                                                               |
| `added_on`                                    | The run that added the row                                                                                                                                 |

`meta.json` has the title, definition, `as_of` date, what was `searched` (items, governments,
states, people), `counts` of the shown rows, the hand check (`accuracy`, with its 95% interval), what
the search is estimated to miss (`missed`) and the `limits`. **Publish a page only when `publishable`
is true.**
