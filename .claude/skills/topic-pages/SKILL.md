---
name: topic-pages
description: Topic page publisher. ALWAYS invoke this skill when publishing, refreshing, checking or adding a public topic tracker on /topics (data centers, tax breaks, opioid settlement money, police surveillance technology). Do not edit the generated topics.json, write a topic page as HTML or record a check that was not made — use this skill first so a topic is public only with the principal's approval and a passing hand check on its current data file.
---

# Topic pages

`/topics`, `/topics/<slug>` and `/topics/<slug>.csv` are rendered by the site worker
(`workers/site/src/topics-page.ts`) from one registry, `projects/gap-map/core/src/topics.ts`
(`TOPICS`), and one generated file, `workers/site/src/data/topics.json`. Without a passing check a
topic is in none of them, nor in the sitemap or the block on `/findings`, and its addresses answer 404.

## Publish or refresh a topic

1. Refresh the evidence CSV in `docs/research/<folder>/` (columns: `row_id`, `state`, `government`,
   `gov_id`, `date`, `quote`, `evidence`, the topic's facet columns; `body`, and the outcome and
   amount columns where the registry says so).
2. Hand check a fresh seeded sample of that exact file (skill `accuracy-check`): is the quote in the
   official record, and are the place, date and kind right? Look for private people's names too: the
   name screen misses many. Fix a name in the CSV, then check the new file.
3. Write `docs/research/<folder>/check.json` with `data_sha256` (`sha256sum` of the CSV), `read_at`,
   `checked_at`, `seed`, `n`, `right` and `method` (plain words; it is shown on the page).
   The floor is `TOPIC_MIN_SAMPLE` rows and `TOPIC_MIN_AGREEMENT`.
4. `pnpm turbo build --filter=@gap-map/core && node projects/gap-map/scripts/topic-pages.mjs`. It
   prints each topic as published or left out, with the reason. Commit the generated file.
5. Any later change to the CSV, even one row, voids the check: go back to step 2.

To take a topic down, delete its `check.json` and run step 4.

## Add a topic

One entry in `TOPICS`: the approval ruling's id (the principal approves each topic), the address, a
plain first sentence, facets with a label for every code, and where we did and did not look. Then add
it to the approved list in `core/src/__tests__/topics.test.ts`. No HTML.

## Rules

- Say what the record says, never an allegation. Counts are "found in the meetings we read", never
  "all". No figures or dates in the registry: the page counts them from the data.
- Quotes go through `publicText` (names masked, emails and phone numbers removed). A kind whose
  quote is a resident's own words goes in `withholdQuote`.
- Look at the page in a browser before publishing, at phone and desktop width.
