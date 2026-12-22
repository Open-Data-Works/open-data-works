---
name: accuracy-check
description: Accuracy-check runner. ALWAYS invoke this skill when running a seeded hand check of published data (websites, civic essentials, Legistar agenda items, a finding's sample) or writing a docs/benchmarks/*.json for /accuracy. Do not draw samples by pasting D1 output, fetch with curl, hand-judge rows a rule settles, or tally in ad-hoc Python — use this skill first so the draw reproduces, readers see only the rows that need judgement, and the benchmark is generated and validated.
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

- **Seed:** the date (YYYYMMDD). Each type keeps its historical key (`SEED_KEYS`), so the same seed
  reproduces an earlier draw: essentials (seed 20261220) and websites (seed 20261219) were
  reproduced on D1 when the harness was built.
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
