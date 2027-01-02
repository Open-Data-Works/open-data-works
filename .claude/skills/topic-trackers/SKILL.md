---
name: topic-trackers
description: Topic tracker refresher. ALWAYS invoke this skill when refreshing, correcting or hand checking a topic tracker's data (docs/research/trackers — data centers, tax incentives, opioid settlements, surveillance technology) or adding a topic to it. Do not edit rows.json or meta.json, search D1 for items or type a check's numbers by hand — use this skill first so every row traces to a stored record, only new items are read, and a topic is publishable only on the exact file that was checked.
---

# Topic trackers

One script, `projects/gap-map/scripts/trackers.mjs`, and one config, `docs/research/trackers/topics.json`.
It reads the nightly public files, never D1. Those files print names as published and
this repository may not, so `readExport` and `buildRows` mask private names (core's `repoText`)
before anything is written. The mask is a floor: read every new quote, and add a missed name to
`withheld_names`. The fields are in `docs/research/trackers/README.md`;
the public pages are skill `topic-pages`.

```bash
pnpm turbo build --filter=@gap-map/core
export ADMIN_SECRET=proxy-injected          # stored copies come from the api worker
T="node projects/gap-map/scripts/trackers.mjs"; D=/tmp/.../trackers   # outside the repo
$T fetch      --dir $D                       # last night's export
$T candidates --dir $D --topic data-centers  # new or changed titles only: $D/<topic>/read.jsonl
$T judge      --dir $D --topic ... --answers answers.txt    # lines "n kind" or "n - reason"
$T build      --dir $D --topic ...           # rows.json, meta.json; runs the pages' guards
node scripts/research-privacy.mjs            # read every hit before --review
```

Topics do not share state: run them side by side.

## Reading candidates

Keep an item only when the record's own words put it in the topic. A title you have judged is not
asked again, even under a new item id. When the same call comes up three times, make it a rule in
`topics.json` (`search`, `drop_rules`), not another judgement. A rule reaches items judged before,
except those a reader called by hand: change those in `judgements.csv`. A kept item whose outcome
changed is asked again.

## The hand check

1. Finish every correction and look for the known error causes in **all** rows first, then `$T sample --topic ... --seed <new seed>`: 60 shown rows, none
   checked before.
2. Judge each against the stored record, blind: topic, kind, government, date, outcome, amounts,
   exact quote, link, private names. Read the action's running text too: "APPROVED" can be the vote
   to withdraw. Count a doubt as wrong.
3. `$T tally --topic ... --seed ... --verdicts F --on YYYY-MM-DD` (one line per row: `<id> ok` or
   `<id> wrong <reason>`; start the reason with `private_name` for a name), then `build` again.
4. Below 95%, or with any private name: look for each cause in **all** rows, fix it by rule, and go
   to 1. All rounds stay in `checks.json`; report them all.
5. Passed: a change voids the check, and `build` says so. To correct rows after a pass of two joined
   rounds, `$T correct --after --before OLD_ROWS --reasons FILE [--count-wrong FILE]` records each fix
   and counts the figure again: a corrected row that was in the check was wrong, whatever the reader
   said. Under 95% the topic is not publishable. Never patch a figure by hand.
6. A topic that needed more than two rounds passes only with a **confirming round**: correct the
   known wrong rows one by one, record them and the next seed with `$T correct` **before** drawing,
   then `sample` and `tally --confirms`. Both rounds together must reach 95% of 120. One draw only:
   a miss goes back to the chief. One round of 120, or of every row not read before, also stands alone. Packets for the readers must carry the parent's consent-agenda vote.
7. **Sampling keeps finding new causes? Read the whole topic.** Every shown row is read once
   against its stored record by AI readers (packets of about 70, one reader each), and every wrong
   row is corrected or held. Then `$T fullread --read N --wrong M --on DAY` ends the old rounds, `$T sample --n 120` draws
   from all rows, and **different** readers who see only the row and its record check it: 95% or the
   topic stays off, one check only (the script refuses a second, but for `--again` below). The build wants every wrong row in `corrected_after` or, with a reason, in `settled`. Mend what it finds with `correct --after`. On 2026-12-23 the
   first reading found 8 to 14% of rows wrong after many rounds of 60; the four checks after it gave
   115 to 117 of 120.
8. The readers need the whole context in the packet: every motion on the item with its vote, the
   heading and its vote, the consent agenda's motions, the action's running text. A doubt about the
   packet is a wrong verdict, so a thin packet costs rows.
9. **Rows added to a file that passed** (new items, or `--extra`): read every one, `build`, then
   `$T addition --before CHECKED_ROWS --read N --wrong M --on DAY`, `$T sample --added --n 120` (or
   all) and, with other readers, `$T tally --added`. The file's own check stands for its old rows; the page tells both.
   The script refuses it when an already checked row changed on its own or went away: record those
   with `correct --after` first (a row the public files dropped is "withdrawn", not wrong). A failed group
   gets one second check, only when the chief allows it and every row was read again: `--again WHY`. Under 95%: put
   `rows.json` and `judgements.csv` back; the page says how many rows failed and stay out.
10. `$T probe` and `$T missed` estimate what the search did not find.

## Outcomes

`matterOutcome` reads the record's own action word, not the portal's mark alone: "Pass" beside
"Tabled" settled nothing. A portal lists an item once per motion; the row reports the one that
decided it. A result that stands only in running text goes into the topic's `read_outcomes`, by row id, with `on`, the date of the meeting it was read from: a later meeting
replaces it, but a `hold` stays until a person lifts it. An entry can also mend one `detail` (null takes it away) or `hold` the row. "(first reading)", "(sets a hearing)", "(a committee's vote)", "(a direction to staff)", "; motion failed" and "; vote 7 to 0" are
the script's own notes. A document often reprints an earlier meeting's minutes: use that date.
An entry can also change the `category` (the title follows) or the `quote`, which must stand in the
stored copy and fit 300 characters.

**The description.** Labels (technology, kind of tax break, company) are read from the title only. When
the title names none, `build` lists what the item's own description names in `described.json` in the
working folder. Read each one: the words may be a board's name, a question or the history of a plan.
Record the answer in the topic's `read_outcomes`, by row id, with the list's own `on`:
`{"on": "2026-05-01", "detail": {"technology": "Drones"}}`, or `{"technology": null}` inside `detail`
when the record names none. The row then leaves the list, until a later meeting changes its date.
Never let a program write these: on 2026-12-24 the
description alone matched the title's own label for only 85% of surveillance rows and 91% of tax rows.

An item on a consent agenda that passed reads "approved with the consent agenda"; when the record
speaks of an item taken off and does not say which, "no result recorded for this item; it was on the
consent agenda". Causes the readers found most, to look for first: "No action was taken" only in the running text,
a section heading's vote, second readings, a development authority's or zone board's vote on a plan
that the council decides, acknowledgements, a motion worded in the negative, a recipient cut from
the wrong words, a quote that starts inside a company's name.

**When a check falls under 95% after a correction**, the topic is off. If the chief allows one more: correct the cause in **every** row, `correct --after`, then
`$T recheck --seed S --why "..."` fixes the file and the seed. Commit that before `sample --seed S --n 120`; it leaves out every row an earlier check of the file drew. Give a fresh
reader the label rule in words. The page tells both results, and there is no third.

## Labels come from the record's words

A technology, a kind of tax break or a settlement is shown only when the record names it, never
guessed from a company or product name: "Flock" alone is a company, not plate readers. A row without
one reads "not named in the title": only the title is searched. `trackers-script.test.ts` fails when a facet pattern in
`topics.json` matches a company alone; do the same for a `detail` mended by hand. (On 2026-12-24
this was the largest cause of wrong rows: 28 of 104.)

After such a rule changes checked rows, that file needs one new whole-file check, when the chief
allows it: read the changed rows, then `$T fullread --again WHY ...` (WHY is a sentence for the
page), `sample --n 120`, `tally`. Earlier results stay in `earlier` and on the page.

## Items whose agenda is not matched

The nightly files carry them with `agenda_check` `not_matched` or `not_checked`; `readExport` turns
that into the row's `label: "agenda_not_matched"`, and the page prints the note in `TOPIC_ROW_NOTES`
(core/src/topics.ts). An unknown value stops the run. `--extra FILE` still adds items the files lack.

## What residents said

An item that only reports what a member of the public said is kept. Judge it with the kind for
discussion and the reason `only records public comment` (`RESIDENT_WORDS`): the row then carries
`resident_words: true` and the page says so. A `drop_rules` entry with `keep: <kind>` does the same
by rule. Mask every resident's name. Do not judge an item this way before you have seen its title
unmasked: the mask once hid "UDC Revisions" and seven zoning items were dropped as a person's comment.

## Names

Titles are shown as published, names included (the principal's ruling, 2026-12-23), but the public
git repository holds no private person's name. So a name is masked here, the row keeps its
`item_ids`, and the site puts the name back from `GET /v1/agenda-items/titles` when every other word
of the quote matches. Never leave a row out because it names someone: mask the name. The screen
misses many, so read every new quote. `withhold` in `read_outcomes` masks a name in one row only.

`withheld_names` holds hashes of private people's names (`nameHash`), never the names; use the
topic's own list for a short or common one. `not_names` are places and firms the screen hides by
mistake. Held rows carry no quote.
