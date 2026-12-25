---
name: topic-trackers
description: Topic tracker refresher. ALWAYS invoke this skill when refreshing, correcting or hand checking a topic tracker's data (docs/research/trackers — data centers, tax incentives, opioid settlements, surveillance technology, and the topics with a rules module: government AI, housing and zoning, no-bid contracts, energy siting, immigration enforcement, settlements) or adding a topic to it. Do not edit rows.json or meta.json, search D1 for items or type a check's numbers by hand — use this skill first so every row traces to a stored record, only new items are read, and a topic is publishable only on the exact file that was checked.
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

## Topics with a rules module

An entry in `topics.json` with `rules` takes its title, kinds, limits and page texts from
`scripts/lib/topic-candidates/<rules>.mjs`, and that module's `classify(title)` decides every title:
`candidates` leaves nothing to read. A line `by` `hand` in `judgements.csv` still wins, under any item id.

- Change what is on the topic in the module, and what counts as a step in `steps.mjs` there, with a
  test on invented names in `core/src/__tests__/topic-rules.test.ts`. One odd title is a hand line.
- **Every label is named in the record, or the cell says it is not** (`NOT_NAMED`, `NAMED` in each module).
  A company's name is no evidence (`withoutCompanies`), and no kind is a fallback. Tell the readers and the
  blind checkers this rule in words: in December 2026 they were not told, and passed about 100 guessed labels.
- An amount is given only when the quote shows every amount in the title.
- `"titles": "published_only"` (settlements): the titles name private people and the name screen misses
  about a third of them, so no file here holds anything made from a title, not even a hash:
  `rows.json` has `title_item_id` and `stored_copy`, and `judgements.csv` the item id alone. The page
  fills in the published title while the item still points at that stored copy. The readers use
  `$D/<topic>/rows.full.json`.
  Reasons (verdicts, corrections, hand calls) are the fixed `REASON_CODES`, and an outcome worded with
  anything but plain voting words is replaced: free words can name a claimant, so the script refuses them.
  Give the other topics' quotes a read for private names before each commit.
- An item with `agenda_check` `not_matched` in the public file gets `"label": "agenda_not_matched"`: it is
  shown, and the page says that its meeting's list does not match the printed agenda.
- `"awaiting_data": true`: no rows are committed yet; remove it with the first `rows.json`.

## Reading candidates

Keep an item only when the record's own words put it in the topic. A title you have judged is not
asked again, even under a new item id. When the same call comes up three times, make it a rule in
`topics.json` (`search`, `drop_rules`), not another judgement. A rule reaches items judged before,
except those a reader called by hand: change those in `judgements.csv`. A kept item whose outcome
changed is asked again.

## A government new to a topic

Every row from a government that is new to the topic gets a full reading, by two readers who do not see
each other's answers: title, kind, outcome, amounts, quote and masks. Never the rules alone. On
2026-12-25 the rules had passed their check, and yet 102 of 765 new rows were wrong: they had only met
the wording of the places they were written on. Turn each cause into a rule with a test, run it over all
earlier rows, and have two readers confirm every earlier row it changes.

A label may also come from the heading over the item or the recorded motion: `label_from` says which and
`label_words` keeps the words. Never from another item or from general knowledge.

`probe` looks only at the `near` words. To learn what the rules miss, also read a seeded 300 items that
hold a broad word of the topic and that the rules left out.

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
   topic stays off, one check only (the script refuses a second). The build wants every wrong row in `corrected_after` or, with a reason, in `settled`. Mend what it finds with `correct --after`. The label rule is also a test: `build` stops when a title holds none of the words its label stands on (`lib/topic-labels.mjs`), and `$T labels` lists such rows for any topic without changing it. It is a floor, so the readers still get the rule in words. When the check fails for a cause that was then corrected in **all** rows, the chief may allow one second check: `$T recheck --seed S --why "..."` fixes the file and seed, commit that, then `sample` draws from rows not checked before. The page tells both figures; there is no third. On 2026-12-23 the
   first reading found 8 to 14% of rows wrong after many rounds of 60; the four checks after it gave
   115 to 117 of 120.
8. The readers need the whole context in the packet: every motion on the item with its vote, the
   heading and its vote, the consent agenda's motions, the action's running text. A doubt about the
   packet is a wrong verdict, so a thin packet costs rows.
   `$T packets --topic ... [--seed S]` (after `build`) writes them, for every shown row or for a drawn
   sample: `$D/<topic>/packets-*.jsonl`. They hold names as published, so they stay in `$D`.
9. `$T probe` and `$T missed` estimate what the search did not find.

## Outcomes

`matterOutcome` reads the record's own action word, not the portal's mark alone: "Pass" beside
"Tabled" settled nothing. A portal lists an item once per motion; the row reports the one that
decided it. A result that stands only in running text goes into the topic's `read_outcomes`, by row id, with `on`, the date of the meeting it was read from: a later meeting
replaces it, but a `hold` stays until a person lifts it. An entry can also mend one `detail` (null takes it away) or `hold` the row. "(first reading)", "(sets a hearing)", "(a committee's vote)", "(a direction to staff)", "; motion failed" and "; vote 7 to 0" are
the script's own notes. A document often reprints an earlier meeting's minutes: use that date.
An entry can also change the `category` (the title follows) or the `quote`, which must stand in the
stored copy and fit 300 characters.

An item on a consent agenda that passed reads "approved with the consent agenda"; when the record
speaks of an item taken off and does not say which, "no result recorded for this item; it was on the
consent agenda". Causes the readers found most, to look for first: "No action was taken" only in the running text,
a section heading's vote, second readings, a development authority's or zone board's vote on a plan
that the council decides, acknowledgements, a motion worded in the negative, a recipient cut from
the wrong words, a quote that starts inside a company's name.

## Names

`withheld_names` holds hashes of private people's names (`nameHash`), never the names; use the
topic's own list for a short or common one. `not_names` are places and firms the screen hides by
mistake. Held rows carry no quote.
