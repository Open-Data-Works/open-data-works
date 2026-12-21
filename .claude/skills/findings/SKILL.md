---
name: findings
description: Findings editor. ALWAYS invoke this skill when adding, changing or checking a public finding on /findings (core/src/findings.ts). Do not write a finding as HTML or publish one without its hand check — use this skill first so every finding has coverage, caveats, a seeded sample at 90% or better, the exact SQL and a way to reproduce it.
---

# Findings

`/findings` is rendered by the site worker from one registry: `projects/gap-map/core/src/findings.ts`
(`FINDINGS`). A new round adds entries there; never edit HTML.

## Add a finding

1. Answer a question the data can answer. Draft it on the Desk first (`drafts/<task>`), with `ready`
   only after the hand check.
2. Hand check: a seeded sample (`ORDER BY ((<id>*1103515245 + <seed>) % 2147483647)`), at least
   `FINDING_MIN_SAMPLE` (30) rows **judged** against the original source, agreement at least
   `FINDING_MIN_AGREEMENT` (90%). Rows behind a wall (403) are not retried or counted: `n` is the
   rows judged, and the method says how many were drawn. Run it with the `accuracy-check` skill
   (`scripts/check-harness.mjs --type rows`: the seeded draw from the sample SQL's rows, fetch, tally).
3. Add the entry. `wilson95` must equal `wilson(agree, n)` from `trust.ts` (a test checks it).
4. Wording: never overclaim; "in the governments we index" wherever coverage says so; "had an item
   on" a moratorium, never "adopted"; counts only, no names of private individuals or officials.
5. `reproduce` must be true of the public files in `/data`: say so where a public file is gated
   or lacks a column the finding used.
6. `pnpm turbo run lint type-check test` (the registry test and the site test render every entry).

Findings that fail the floor (platform-driven rates, populations under 30) stay on the Desk.
