---
name: accuracy-check
description: Accuracy-check runner. ALWAYS invoke this skill when running a seeded hand check of published data (websites, civic essentials, Legistar agenda items, a finding's sample, the town page's numbers) or writing a docs/benchmarks/*.json for /accuracy. Do not draw samples by pasting D1 output, fetch with curl, hand-judge rows a rule settles, or tally in ad-hoc Python — use this skill first so the draw reproduces, readers see only the rows that need judgement, and the benchmark is generated and validated.
---

# Accuracy check

One harness runs every hand check (ruling `odw-efficiency-ratchet-2026-12-21`):
`projects/gap-map/scripts/check-harness.mjs` over `core/src/check-harness.ts`, with the draw served
by `GET /admin/check-sample`. Build core first (`pnpm turbo build --filter=@gap-map/core`).

## Steps

Pick a working folder **outside the repository** (the scratchpad): it holds page and item text,
which never goes into git. The script refuses a folder inside the repo.

```bash
H="node projects/gap-map/scripts/check-harness.mjs"
D=/tmp/.../check-essentials-meetings-20261222      # outside the repo
$H draw   --dir $D --type essentials --category meetings --seed 20261222 --n 80 [--exclude ids.txt]
$H draw   --dir $D --type websites --seed 20261222 --n 100
$H draw   --dir $D --type agenda_items --platform legistar --seed 20261222 --n 60
$H draw   --dir $D --type meeting_sources --since 2026-12-21T08:00:00Z --seed 20261222 \
          --strata agendacenter=36,civicclerk=28,legistar=20,escribe=6      # new portals: whose are they?
$H draw   --dir $D --type meetings --since ... --seed ... --strata ...       # the meetings of new sources
$H draw   --dir $D --type packet_minutes --seed 20261222 --n 60 --controls 12   # minutes inside later packets
$H draw   --dir $D --type rows --rows finding-sample.json --seed 20261222 --n 40   # a finding
$H fetch  --dir $D            # check-fetch etiquette; resumable; Municode never fetched while paused
$H triage --dir $D            # certain verdicts; packets.jsonl for the readers
# two readers, blind to each other, each answer packets.jsonl into a.json / b.json
$H third  --dir $D --a a.json --b b.json [--on-fail]   # third-packets.jsonl
$H tally  --dir $D --a a.json --b b.json --third t.json \
   --benchmark docs/benchmarks/<name>.json --checked-on 2026-12-22 \
   --scope "Civic essential: Meetings, re-check on 2026-12-22 data" \
   --source docs/audits/<folder>/README.md --id-name location_id
node projects/gap-map/scripts/release-v1-docs.mjs     # regenerate TRUST.md and /accuracy
```

A page re-read by hand goes through `scripts/check-fetch.mjs`. A host that refuses once (401, 403, 429
or a wall page, robots.txt included) answers `host_stopped` to every later command for a day: judge
that row "could not check" and go on. Never ask the host another way.

- **Seed:** the date (YYYYMMDD). Each type keeps its historical key (`SEED_KEYS`), so the same seed
  reproduces an earlier draw: essentials (seed 20261220) and websites (seed 20261219) were
  reproduced on D1 when the harness was built.
- **Rows checked before are left out** (websites, essentials, agenda items): the draw reads the ids in
  the committed `docs/benchmarks/*.json`, so commit each check's benchmark. `--include-checked`
  keeps them, to reproduce an earlier draw; `--exclude FILE` adds row ids no benchmark lists.
- **Same-named places:** a website packet carries the government's county (`stored.county_name`)
  and every page packet ends with `pageEnd`, the footer's address, which `text` leaves out. Read both.
- **Meetings types:** drawn per platform (`--strata`) from sources first loaded since `--since`. A
  row is judged on several pages: a source on its portal, the own site and its newest agenda; a
  meeting on the platform's record and page 1 of its agenda and minutes. Until the route is
  deployed, `--print-sql` prints the draw's SQL for the D1 connector and `--d1-rows FILE` takes its
  rows (refused when not in the seed's order, or short without `--frame-complete PLATFORM`). A sample finds a rate, not every bad source: also
  scan the whole frame for the pattern (`docs/audits/new-meetings-check-2026-12-22/README.md`).
- **Minutes inside later packets** (`packet_minutes`): the page is right when it is the minutes of
  that board for that date, starting there or a page earlier. The controls are real minutes claimed
  for another date, mixed in and not counted: never tell a reader they exist. A benchmark is refused
  when either reader calls one correct or catches none. Packets are large (about 12 MB each).
- **D1 reads:** run the harness's own SQL. An ad-hoc frame query that referenced one CTE twice read
  30 million rows on 2026-12-22; look at `rows_read` on a narrow version first.
- **Who breaks ties:** say it with `--reader-note` (it goes into the benchmark's notes, which
  /accuracy shows). Add there anything that would change the status, such as a third reading that
  used a page the readers did not have.
- **Readers with web access:** the first step of their instructions, on its own: "Ask the site's robots.txt
  first, alone, and read the answer. If it closes the page to AI readers (`Claude*`, `anthropic-ai`) or
  to `*`, stop: ask nothing else there and answer uncertain. Never put robots.txt and a page in one
  command." On 2026-12-25 a reader asked for both at once, and the site was closed. Where the stored
  files can settle the question, give the reader no web at all.
- **Reader answers:** a JSON array of `{n, verdict, kind?}`, one per packet; the verdict is one of
  `READER_VERDICTS` (correct, wrong, uncertain, unreadable). Wrong and uncertain count against; unreadable is not judged. Give
  each reader the check's written rubric and `packets.jsonl` only, never `triage.json`, never the
  other reader's file. When the check judges a parser or other code change, at least one of the two
  readers runs on a different model from the change's author. If the author does the third reading,
  the benchmark's notes say so (as 2026-12-21's do).
- **Tally** refuses a disagreement without a third reading. It writes `tally.json` (with the run
  card: rows settled by each rule, reader rows before and after) and, with `--benchmark`, a file
  `isAccuracyBenchmark` accepts, with ids and verdicts only. For a finding (`--type rows`) it
  writes `finding-sample.json` (n, agree, Wilson) for `core/src/findings.ts`.
- Put the run card in the Desk task result: rows, rule-settled rows, reader rows, reader tokens.

## The numbers (town page datasets)

Values, not verdicts: `scripts/numbers-check.mjs` over `core/src/numbers-check.ts`.

```bash
N="node projects/gap-map/scripts/numbers-check.mjs"
$N draw --dir $D --seed 20261223 --datasets money,jobs      # public or draft datasets
# download the files named in $D/blind/README.md into $D/blind, then give a reader $D/blind only
$N compare --dir $D --out docs/audits/numbers-<name>/sample.json
# a card whose data ships as a file (bridges, grants): no api, before it is deployed; $R is a fresh
# folder, not under $D, that ends up holding all the reader needs. Sewage reads its file from R2: add
# --stored wastewater=DIR/wastewater.json, the file the pin names
$N draw --local --governments GUS.csv --states places.txt --dir $D --reader $R --files RAW1,RAW2 \
  --seed 20261223 --datasets grants
$N compare --dir $D --reader $R --out docs/audits/numbers-<name>/sample.json
```

- The draw starts from matched governments, so it cannot find one we missed. For a card built by
  matching names, also list what matched nothing and read the largest
  (`unmatched_names.py` in `docs/research/federal-grants` and `docs/research/wastewater`), before the first release.

- **Single records, for a card built by matching names** (sewage; `core/src/records-check.ts`): run this
  with every new build, beside the values. One list mixes every record the new build matches differently,
  60 we match to no government, and 20 decoys. Never tell the reader there are groups.

  ```bash
  $N draw-records --dir $D --reader $R --seed 20261223 --datasets sewage --files RAW1,RAW2 \
    --stored wastewater=NEW/wastewater.json --before OLD/wastewater.json
  $N compare-records --dir $D --reader $R --out docs/audits/numbers-<name>/records.json
  ```

  Every changed record and decoy must be read as we show it. The share of unmatched records that belong
  to a government is how many we miss: publish it, and fix its kinds in the next build.

- The reader runs on a different model from the card's author and gets `$D/blind` only. `$D/ours`
  holds our values. The draw stops if a question carries one of them.
- `compare` first changes every right answer by the smallest step the page shows; if one still
  passes it gives no result. Then: at least 60 values in all, 12 per dataset, 95% right.
- A new dataset is drawn with others, or with larger counts in `NUMBER_CHECKS`, to reach 60.
- Look at every "wrong" row in the official file yourself before changing code or a rule. If a rule
  changes, draw again with a new seed.
- The reader is told the publisher's definitions, so the check shows that we apply them, not that
  they are right. Say so in the record's README, with what was not tested.
- Each draw reads the dataset's table once; the script prints the rows read.

## What a rule may decide

Only what is certain (`TRIAGE_RULES`): nothing to read (robots, walls, no answer, HTTP errors, a
paused host: not judged); a dead page (404/410) for a published website or location (wrong);
Legistar rows equal to the live answer on a flat, fully numbered agenda whose outcome comes from
the pass flag alone, with the whole title and every public attachment (right). Any difference from
the live answer goes to the readers: it can be the platform's later edit.

A new rule starts as a **shadow rule** (`SHADOW_RULES`): it records its call in `triage.json`, the
readers still judge the row, and the tally reports how often it agreed. Move it to `TRIAGE_RULES`
(with a test) only after it agreed on every one of at least `SHADOW_GRADUATION_ROWS` judged rows
across runs; note the evidence in the commit. The first two: `legistar_nearest_heading` (11 of 11
right on the 2026-12-21 back-test) and `legistar_not_an_item` (a row today's parser drops; 40 of
40 were headings in the 2026-12-21 kept-row sample).

`fetch --retry` asks again for answers that can pass (no answer, 429, 5xx); a wall, a robots block
or a 404 is an answer and is never retried. A packet for a PDF or other file names the saved file
(`file`, relative to the working folder): give that folder's file to the reader, never a new fetch.
