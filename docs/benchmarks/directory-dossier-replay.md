# Directory pre-pass: replay plan (round 37)

The gate before the dossier pre-pass (`scripts/directory-dossier.mjs`, website-research skill)
replaces the current directory rounds. Principal's decision 2026-12-09 (Desk
`needs/odw-directory-script-prepass`, option A): replay round 37, then one live round; adopt only
if **0 missed sites, ≥ 19/20 blind agreement, cost ≤ half**.

## What round 37 recorded (the answer key)

Desk `tasks/odw-directory-push-37`: 45 governments, queue 709-753 (pop 341-336), three Opus
researchers + an Opus blind check of 20 (20/20 agree). Snapshots 326572-326574.

- 1 site: Clyde Park MT, `https://clydeparkmt.net/` (candidate 133656, accepted).
- 40 nones.
- 4 skips: Bryant Twp SD (Roberts County site walls 403), Tribbey OK (civiciq link 403), Liberty
  TN (MTAS directory walls 403), Gomer Twp MO (county site serves empty pages).
- Cost: about $9-12 on Opus (round 38's measure: ~840k tokens, researchers 70%, check 23%).

The 45 ids (looked up 2026-12-09; the 41 recorded ones from `flow_runs` by snapshot, the 4 skips
by name, state and county, since the api does not store `skipped`):

- site (1): 169466 (Clyde Park MT)
- none (40): 100365, 102914, 106942, 126107, 126678, 128798, 128887, 128981, 138650, 162409,
  162550, 162613, 164858, 164950, 165089, 165701, 166051, 167145, 167798, 168454, 168508, 168604,
  169842, 173124, 174677, 175432, 176332, 177465, 186247, 191880, 193354, 202389, 202568, 204417,
  208199, 208571, 209179, 209577, 211865, 225792
- skipped (4): 175571 (Bryant Twp, Roberts Co SD), 209175 (Tribbey OK), 113325 (Liberty TN),
  202071 (Gomer Twp, Caldwell Co MO)

To re-derive the 41 (read-only, `d1_database_query`):

```sql
SELECT subject_id, status FROM flow_runs
WHERE flow = 'website_research'
  AND json_extract(detail, '$.snapshot_id') IN (326572, 326573, 326574);
```

## Replay steps (no writes)

Needs this branch merged and deployed (the `?ids=&before=` queue mode and `absences`).

1. Put the 45 ids above in `r37-ids.txt` (one per line).
2. `node projects/gap-map/scripts/directory-dossier.mjs --out r37 --ids r37-ids.txt --before 2026-12-09T00:25:00Z`
   (record wall time and fetch count from its last line). `--before` is round 37's start (its task
   was created 00:25Z; its results were written 00:56Z; round 36's last write was 00:22Z). It hides
   the candidates and absences round 37 recorded, and shows candidates judged since then as `pending` (Clyde Park's accepted `ai` candidate, the 40
   research nones), so the replay cannot read its own answer key. Check `dossiers.md` shows no
   `absence: research` dated from round 37 and no `ai` candidate for 169466 before going on.
3. Researchers (same model as round 37: Opus) get `r37/dossiers.md` and the website-research
   protocol, 1-3 searches each, and write a results file. **Do not run `research.mjs propose`.**
   Auto-skipped governments (`r37/auto-skips.json`) are not researched.
4. A separate Opus blind check of 20 (the site(s) + least-certain nones), with its own searches.
5. Record tokens per agent (researchers and checker separately).

## Compare

| Measure           | Pass when                                                                           |
| ----------------- | ----------------------------------------------------------------------------------- |
| Sites             | every round-37 site (Clyde Park) found again: **0 missed**                          |
| New sites         | each one hand-checked; a real one is a win, not a miss                              |
| Verdict agreement | replay vs round 37 per government; disagreements listed with both notes             |
| Auto-skips        | every auto-skip was a round-37 skip or none with a wall; **no** auto-skip of a site |
| Blind check       | ≥ 19 of 20 agree                                                                    |
| Cost              | total tokens ≤ half of round 37's (round 38's 840k is the nearest measured figure)  |

Then one live round on fresh queue governments with the usual 20-item blind check, same gate.
Write the outcome here (counts and ids only) and on the Desk.

## Known limits of dossier-v1

- No web search (the model's job); only the first 6 likely addresses.
- Wikipedia: one guessed article title; a miss is reported as "no article at", not as no website.
- County: homepage links, `/sitemap.xml` (an index is not followed), up to 3 clerk/election hosts
  and up to 5 named pages. JavaScript menus are not read.
