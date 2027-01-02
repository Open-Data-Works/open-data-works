---
name: topic-pages
description: Topic page publisher. ALWAYS invoke this skill when publishing, refreshing, checking or adding a public topic tracker on /topics (data centers, tax breaks, opioid settlement money, police surveillance technology). Do not edit the generated topics.json, write a topic page as HTML or record a check that was not made — use this skill first so a topic is public only with the principal's approval and a passing hand check on its current data file.
---

# Topic pages

`/topics`, `/topics/<slug>` and `/topics/<slug>.csv` are rendered by the site worker
(`workers/site/src/topics-page.ts`) from one registry, `projects/gap-map/core/src/topics.ts`
(`TOPICS`), and one generated file, `workers/site/src/data/topics.json`. Without a passing check a
topic is in none of them, nor in the sitemap or the block on `/findings`, and its addresses answer 404.

The data is `docs/research/trackers/<folder>/rows.json` and `meta.json`; that folder's README has
every field. Only rows with status `shown` are read, for the page and the download alike.

## Publish or refresh a topic

1. Refresh `rows.json` and `meta.json` with the trackers' own script (skill `topic-trackers`). Both files are public, so they
   must already be clean: no private person's name, email, phone or home address. A row that only
   reports a resident's words is marked `resident_words` and shown with a note. A quote is at most 300 characters (`TOPIC_QUOTE_MAX`): the
   words that show the point, with "..." where cut.
2. Hand check a fresh seeded sample of that exact `rows.json` (`trackers.mjs sample`): 60 rows, or
   every shown row when there are fewer. Is the quote in the official record, and are the place,
   date, kind and outcome right? Look for private people's names: the name screen misses many.
3. Record it: `trackers.mjs tally`, then `build`, write `accuracy` and `publishable` into
   `meta.json`. Never type them:

   | Field                 | Meaning                                                                |
   | --------------------- | ---------------------------------------------------------------------- |
   | `data_sha256`         | `sha256sum rows.json`                                                  |
   | `checked_at`, `seed`  | The day (YYYY-MM-DD) and the sample's seed                             |
   | `n`, `right`          | Rows judged, and rows with every part right (95% needed)               |
   | `private_names_found` | Must be 0                                                              |
   | `checks`              | The parts judged, in plain words: `["the quote", "the date"]`          |
   | `method`              | How the sample was drawn and judged, in plain words; shown on the page |

   The page computes the 95% interval itself. `missed` is null or `{ "note": "<one sentence>" }`.
   `reviewed_names` lists places and firms a reader cleared, so the page's name screen leaves them.

4. `pnpm turbo build --filter=@gap-map/core && node projects/gap-map/scripts/topic-pages.mjs`. It
   prints each topic as published or left out, with the reason, and notes: rows its guard dropped,
   names it still had to mask, contact details to remove. A contact detail or a long quote in a topic
   that would publish stops the run. Fix every note in the source, then check again. Commit the
   generated file.
5. Any later change to `rows.json`, even one row, voids the check: go back to step 2. CI runs the
   script on every PR and fails when the committed file is not what it writes.

To take a topic down, set `publishable` to false and run step 4.

## Add a topic

One entry in `TOPICS`: the approval ruling's id (the principal approves each topic), the address, a
plain first sentence, the data folder and, if useful, a second filter (`facet`, a key of the rows'
`detail`). Kinds, limits and coverage come from `meta.json`. Then add it to the approved list in
`core/src/__tests__/topics.test.ts`. No HTML.

## Rules

- Say what the record says, never an allegation. Counts are "found in the meetings we read", never
  "all". No figures or dates in the registry: the page counts them from the data.
- The guards in `topics.ts` (`publicText`, `contactDetail`, `isResidentComment`) are a second line,
  not the fix.
- Look at the page in a browser before publishing, at phone and desktop width.

## Names and links on the page

The bundled data file masks private people's names. `withNames` (topics-page.ts) fills them in from
the published titles, for the page and the CSV, and keeps them for five minutes; when the api does
not answer, the mask stays. Each row links its "Official record" (the page for people) and, when it
is another address, the "Data source" the words were read from. `/topics` is in `SITE_NAV`, and the
home page lists the published topics (`HOME_TOPICS` in app.js; a test compares them).
