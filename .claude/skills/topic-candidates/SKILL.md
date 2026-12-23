---
name: topic-candidates
description: Topic candidate builder. ALWAYS invoke this skill when refreshing, checking or changing the topic candidates of docs/research/topic-candidates (housing and zoning, no-bid contracts, government AI, energy siting, immigration enforcement) or when adding a candidate topic. Do not edit rows.json by hand, scan agenda_items in D1 or publish a candidate — use this skill first so every row comes from the nightly public files, is screened for names and passes a blind check.
---

# Topic candidates

What the rows mean: `docs/research/topic-candidates/README.md`. Publishing is another skill
(`topic-pages`) and needs the principal's approval.

```bash
pnpm turbo build --filter=@gap-map/core
T="node projects/gap-map/scripts/topic-candidates.mjs"
D=<a folder outside the repository>          # holds titles and the results ($D/data); never inside
$T fetch  --dir $D                            # the nightly public files, no database read
$T find   --dir $D [--topic T]                # $D/<topic>.found.jsonl: read it
$T build  --dir $D                            # needs ADMIN_SECRET: reads the stored copies
$T sample --dir $D --topic T --seed YYYYMMDD  # $D/<topic>.packets-<seed>.txt for the readers
$T tally  --dir $D --topic T --seed YYYYMMDD --verdicts F --on YYYY-MM-DD
$T build  --dir $D                            # writes the result into meta.json
```

1. **Change a rule** in `scripts/lib/topic-candidates/<topic>.mjs` (what is on topic) or
   `outcome.mjs` (what an action means), with a test on invented names in
   `core/src/__tests__/topic-candidates-script.test.ts`. One odd item gets a line in `rulings.json`
   (`"<key from found.jsonl>": {"drop": "<reason>"}` or `{"kind": "<kind>"}`), not a rule.
2. **Check blind.** Two readers, at least one on a different model from the rules' author, get the
   packets, the topic's definition and kinds, and nothing else. Each answers `<id> ok` or
   `<id> wrong <reason>` per row. A row is wrong if either says so: give `tally` the union. A
   private name is written `wrong private_name`.
3. **Pass:** read every row once and fix first; samples keep finding new causes. Then 114 of 120 (95%
   of every row, in a smaller file) and no private name, all on one unchanged `rows.json`; rounds on
   the same file add up, and any change starts again.
4. Keep `$D/data` between runs: row ids and "already read" depend on it.
5. **Names:** the screen misses some. Before freezing, list every "First Last" in the quotes and read
   them: presenters after a dash ("sole source item - Pat Sample") and people on vendor lists got through.
6. `node scripts/research-privacy.mjs` before the commit; read each hit before `--review`.

New topic: a module with the shape of the others, a line in `topics.mjs`, and first a count: under
about 100 good rows, or rules that cannot be made precise, means no topic.
