---
name: topic-trackers
description: Topic tracker refresher. ALWAYS invoke this skill when refreshing, correcting or hand checking a topic tracker's data (docs/research/trackers — data centers, tax incentives, opioid settlements, surveillance technology) or adding a topic to it. Do not edit rows.json or meta.json, search D1 for items or type a check's numbers by hand — use this skill first so every row traces to a stored record, only new items are read, and a topic is publishable only on the exact file that was checked.
---

# Topic trackers

One script, `projects/gap-map/scripts/trackers.mjs`, and one config, `docs/research/trackers/topics.json`.
It reads the nightly public files, never D1. The fields are in `docs/research/trackers/README.md`;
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
7. `$T probe` and `$T missed` estimate what the search did not find.

## Outcomes

`matterOutcome` reads the record's own action word, not the portal's mark alone: "Pass" beside
"Tabled" settled nothing. A portal lists an item once per motion; the row reports the one that
decided it. A result that stands only in running text goes into the topic's `read_outcomes`, by row id, with `on`, the date of the meeting it was read from: a later meeting
replaces it. An entry can also mend one `detail` (null takes it away) or `hold` the row. "(first reading)", "(sets a hearing)", "(a committee's vote)", "(a direction to staff)", "; motion failed" and "; vote 7 to 0" are
the script's own notes. A document often reprints an earlier meeting's minutes: use that date.

## Names

`withheld_names` holds hashes of private people's names (`nameHash`), never the names; use the
topic's own list for a short or common one. `not_names` are places and firms the screen hides by
mistake. Held rows carry no quote.
