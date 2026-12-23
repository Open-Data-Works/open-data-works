---
name: fact-video
description: Fact video maker. ALWAYS invoke this skill when making, checking or changing the daily "fact from the data" short videos, the fact finder (core/src/fact-finder.ts), GET /admin/fact-candidates or the review page. Do not write fact SQL ad hoc, post a video, or put a fact in front of anyone before its hand check — use this skill first so every fact is guarded, cited, checked against its source and never repeated.
---

# Fact video

Nothing is posted, published or uploaded to any platform. Videos go to one private review page,
https://claude.ai/artifact/redacted (the Desk ruling for task
`odw-daily-fact-video`); a person decides what, if anything, leaves it. Never share that page.

## What a video is (principal, 2026-12-05)

A surprise about one specific, real place, with the hook in the first line. Rank leaders of a
big-city table ("NYC permits, then Houston") are not the product: those 14 stay on the page as
`v1`; new videos go to the `v2` section. The kinds that make v2 are the place kinds in
`FACT_KINDS` (odd agenda items, an item that keeps coming back, the only government with one,
close and unanimous roll calls, small-town outliers per resident, town-vs-town contrasts,
small-town water). The novelty rule (`core/src/fact-novelty.ts`, `NOVELTY_RULES`) picks:

- no fact kind twice in 7 days, and no place (by government id) twice in 7 days;
- no fact family twice in 7 days (`FACT_KIND_FAMILY` in `core/src/data-wonder.ts`: table, field
  and shape; the three odd-agenda kinds are one family, as are close and unanimous roll calls);
- never the same table, state or shape (`FACT_SHAPES`) as the video before it;
- big cities (`BIG_CITY_POPULATION` and up) at most 1 video in 5;
- among what passes, the highest surprise x specificity. It never relaxes a rule: on a day it
  allows nothing, add nothing and say so.

## The daily run: add 1 video and its manifest row, never a repeat

Run from the repo root with the core built (`pnpm turbo build --filter=@gap-map/core`). `$S` is
your scratchpad; `$P` is the page as saved by step 1.

1. **Read the page.** Artifact tool, `action: "read"`, `url` = the review page. The result names
   the file it saved the full HTML to: that is `$P`. This read also lets you republish later.
2. **List the facts already on it** (the page embeds its queue as JSON in
   `<script id="fact-video-queue">`):

   ```sh
   node projects/gap-map/scripts/fact-video-page.mjs --page "$P" --used-out "$S/used.json" \
     --history-out "$S/history.json"
   ```

3. **Pick one new fact** with the novelty rule against the page's history. The api runs every
   kind; a kind that fails (D1 busy) comes back in `errors` and the others still answer. The
   pick is `videos[0].fact` in `$S/pick/manifest.json`; if the rule allows none, the script says
   so: add nothing today.

   ```sh
   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/fact-video.mjs --out "$S/pick" \
     --count 1 --used "$S/used.json" --history "$S/history.json" \
     --save-candidates "$S/candidates.json" --no-render
   ```

4. **Hand check it against the public source file** named in that manifest. Download the file;
   do not trust our own table. Check the figure, the year, the rank claim and every word of an
   agenda example. For an agenda fact, open the item at its source (Legistar `eventitems`, the
   CivicClerk `/v1/Meetings/{id}` JSON, the eScribe page): the title, the meeting date and body,
   and for a roll call the tally (CivicClerk `minutesItemVotes`, Legistar `/votes`). Fail it when
   the odd word is only part of a name (a street, team or business) or the title names a private
   person. Counts of governments read ("1 of the 22 Colorado governments") are our index, as v1's
   pickleball count was: say so in the note. Write `$S/checks.json` as
   `{"<fact id>": {"verdict": "pass", "note": "what you checked, with the numbers"}}`. If it
   fails, write `"verdict": "fail"` with the reason, run step 5 with `--no-render`, skip step 6,
   run steps 7 and 8 (the page records the fact as skipped so no later day picks it again), and
   start over at step 1.
5. **Render that fact** from the same candidates, with your verdict. The video must be 30-60 s;
   the script marks it `fail` otherwise.

   ```sh
   node projects/gap-map/scripts/fact-video.mjs --facts "$S/candidates.json" \
     --only "<fact id>" --checks "$S/checks.json" --out "$S/day"
   ```

6. **Upload the video** to the page: Artifact tool, `url` = the review page, `asset: true`,
   `file_path` = the `.mp4` in `$S/day`. Write the returned `/_blob/<id>` to `$S/urls.json` as
   `{"<video file name>": "/_blob/<id>"}`.
7. **Append it.** `pass` entries are added to the `v2` section, `fail` ones recorded as skipped;
   a fact already on the page is refused; a passed video with no uploaded URL stops it.

   ```sh
   node projects/gap-map/scripts/fact-video-page.mjs --page "$P" --add "$S/day/manifest.json" \
     --urls "$S/urls.json" --out "$S/review.html"
   ```

8. **Republish** `$S/review.html` with the Artifact tool and `url` = the review page (no
   `capabilities`: the page keeps `assets`). Then add one timeline event on the Desk.

## Held facts

A fact with `hold` needs an explanation before anyone sees it, so the daily pick never takes it; the
run prints each one with its reason. Held today: a debt figure more than `maxSurveyJump` times the
last survey's (or under that share of it, or with no earlier figure), a vote whose record names no
board, and a close vote with no passed or failed result. To use one, find the reason in the public
source, then render it by name (step 5's `--only`) and put the reason in the check's note. Staffing
has one survey loaded (2022), so nothing holds a staffing jump yet.

Per-resident figures use one population source, the Census directory, and say its year
(`core/src/directory-population.ts`). Known limit: that is 2021 for nearly every
government, so a fast-growing place's rate is overstated (Horace, ND: $58,389 of debt per resident
on 2021's 3,358 people, $45,843 on the 4,277 in the 2024 finance file). Storing the finance file's
own population needs a migration, which the principal has not approved: keep "as of 2021" on every
such fact. A vote names the board when it is not the governing body.

## Marking a video already on the page

When a later check finds a video wrong or unclear, mark it; never delete it. Read the page (step 1),
write `$S/marks.json` as `{"<fact id>": {"status": "do_not_post", "why": "one line"}}` (`wait` = hold
until the reason is settled, `note` = say this when posting), run
`node projects/gap-map/scripts/fact-video-page.mjs --page "$P" --mark "$S/marks.json" --out "$S/review.html"`,
then republish (step 8).

When a person says they posted a video, record it the same way with `--posted posted.json`
(`{"<fact id>": {"date": "YYYY-MM-DD", "where": "..."}}`). Each card says "posted on" or "no posting
recorded"; the second does not prove it was never posted. Never infer a posting.

## Measuring how diverse the data is (the data-wonder index)

A model-free benchmark, re-run to see whether new data widens what the videos can say
(`docs/benchmarks/data-wonder-YYYY-MM-DD.md`; definitions in `core/src/data-wonder.ts`).

1. `node projects/gap-map/scripts/data-wonder.mjs --sql` prints one read-only statement per family
   and a row count. Run each with the D1 MCP `d1_database_query` on `civic-directory` (never the
   Cloudflare API `execute` tool). The agenda statements take about 5 s.
2. Save the rows as `docs/benchmarks/data-wonder-YYYY-MM-DD.json`
   (`{"tableRows": {...}, "results": [...]}`, kept next to the document as its evidence) and run
   `node projects/gap-map/scripts/data-wonder.mjs --results <file> --date YYYY-MM-DD`. It refuses a
   file missing a family or a table.
3. Compare the index and facts per 100k rows with the last baseline. Add a family to
   `WONDER_FAMILIES` only with new data (a table or a field a fact could state), never to move the
   number.

Rarity is mechanical: it does not check that a figure is right, and a reporting gap is rare too.
A qualifying fact is a candidate, not a video; the hand check below still decides.

## Steps behind the run

- `GET /admin/fact-candidates[?kinds=a,b][&as_of=YYYY-MM-DD]` runs core's fixed queries
  (`FACT_QUERIES`) with their guards, never caller SQL. Each fact carries its SQL, parameters
  and `source_snapshots` rows; `rejected` lists what the guards dropped (`FACT_REJECT_REASONS`);
  `errors` lists kinds whose queries failed. It never answers 500 for one kind's failure.
- **Pace:** the public site shares this database. `findFacts` runs one statement at a time, rests
  three times as long as each took (`FACT_REST_FACTOR`), and reads `agenda_items` in steps of
  `AGENDA_SCAN_IDS` ids (`scanAgenda`). Once D1 says it is overloaded or out of time nothing more is asked: the
  facts found so far are returned and the other kinds say `not run`. Wait some minutes, then ask for
  those with `--kinds`. A run of all kinds takes well over half a minute; a second one
  meanwhile is refused with a 409 (`run_marker`, subject `facts`; loads are not affected). (On 2026-12-23 one run took the site down for some seconds.)
- A failed kind is logged at warn (`error_kind: "fact_kind_failed"`) and listed in the
  manifest's `errors`; the run goes on with the other kinds.
- The agenda kind reads each of `agenda_items` once (a LIKE prefilter over every search term, then
  the keywords on the few thousand hits). Per-keyword scans overloaded D1.

## What hand checks have caught (keep the guards that came from them)

- An odd term inside a name: Ice Cream Way, Faribault Ducks Unlimited, Pirates 12U, The Zombie
  Stop, a d/b/a (`isNamedThing`, rejected as `named_thing`).
- A first name alone after "from" ("Communication from Maddie ...": `from_person`).
- Close votes on procedural headers ("Committee Reports" 3 to 3): skipped as not substantive.
- Directory populations lag fast-growing places (Horace, ND: 3,358 listed, 4,277 in the 2024
  finance file), so place narration attributes the population to the directory.
- "The latest" only when the shown item is the newest; longer later titles are not shown.
- Census names some places without their suffix ("CITY OF GROVE" is Grove City, OH): read the
  place name in the hook against the source.

- The newest finance file was 2024, not 2022: years come from the data, never the code.
- Per-resident permit rates used a stale population (Celina, TX); permits rank homes per
  government, and NYC is five borough rows.
- EPA lead 90th values above 0.1 mg/L are unit errors (Dayton 0.47, Troy 0.11).
- Agenda titles name people in many shapes; an example is shown only when no pattern in
  `personalInfoReasons` fires, and the count never depends on the example.

Adding a fact kind: add it to `FACT_KINDS`, `FACT_QUERIES` and `KIND_PROFILES` (its shape,
table and base surprise for the novelty rule), set `place_ids` and `population` on its facts, put
the hook (the place) in the first sentence, use `latest()` for the snapshot, seed it in
`core/src/__tests__/fact-finder.test.ts`, and hand-check its first live facts. Odd agenda terms
live in `ODD_AGENDA_TERMS` (one shared LIKE pass, about 3 s of database time: keep the list short).
A query that reads all of a large table goes through `scanAgenda` or steps of its own.
