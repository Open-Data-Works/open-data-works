# AI readers — one framework for every source read with a model

Principal's ruling 2026-12-06: a language model may read a source (a PDF agenda, a page, a
document) when rules alone fall short, under this one framework, so the rules are written once and
not per source. Code: `projects/gap-map/core/src/ai-reader.ts` (the rules as functions) and
`ai-reader-check.ts` (the hand check). First reader: AgendaCenter agenda items
(`core/src/agenda-ai.ts`). Second reader (a pilot, nothing applied): private names in agenda titles
(`core/src/name-screen-ai.ts`, `POST /admin/ai-read/name-screen`, run by
`scripts/name-screen-ai-pilot.mjs` under a hard `AiSpendLedger` budget, scored against a blind
holdout; sheets with titles stay outside git).

## The rules

1. **Workers AI only, within approved spend.** No Anthropic API calls from a reader. A reader runs a
   model listed in `AI_READER_MODELS` (with its list price), in the api worker (`env.AI`), from an
   admin route under `/admin/ai-read/`. Every call returns its cost (`aiCostUsd`); the caller keeps
   an `AiSpendLedger` with an explicit budget, `reserve`s each call's worst case before it (false =
   stop; this keeps parallel calls inside the budget) and `settle`s it after, counting a failed
   call at the cost the api reports (or its worst case when unknown), and never retries a call
   automatically. A model answer of nothing where an independent reader found values is an error
   (`ai_empty` for agendas), never a silent empty reading. A budget comes
   from the chief or the principal, never from the session.
2. **Extractive, never invented.** The model is shown the source as numbered lines
   (`fitSourceLines`, `formatSourceLines`) and must cite the lines each value is copied from. Every
   value passes `groundValue` (verbatim in the cited lines, after folding whitespace, quotes and
   dashes; case and words kept; on word boundaries, so a cut word such as "approve" from
   "Disapprove" fails; within exactly the cited lines) or it is dropped and counted, never repaired
   or completed. A reader also ties each value to its surroundings (`accept`): an agenda title must
   follow its own marker and nothing else (so a number and a title from different items are never
   paired) and end where its line ends, a sentence ends or a time/page column starts (so a title
   cut mid-phrase is refused). Values
   that cannot be copied (a judgement, a category) are not AI-read under this framework; ask the
   chief first.
3. **Provenance on every value.** A stored reading keeps the document (sha256, size, the official
   URL it came from, through the source's snapshot) and, per value, the page, the line ids and the
   quote (those lines' text as the model saw it, so provenance survives a pdf.js change). The reading is stored raw in R2 + `source_snapshots` like any answer
   (`.claude/rules/sources.md`).
4. **Confidence from evidence, not the model's say-so.** A value gets a band from what can be
   checked (`AI_CONFIDENCE`): `agreed` (an independent rule-based reader read the same value) or
   `grounded` (verbatim in the cited lines only). The model is never asked how sure it is.
5. **Versioned.** Every reading records `aiReaderVersion` — reader, prompt version and model. Bump
   the prompt version with any change to the prompt, schema or checks, so readings can be told
   apart and re-read.
6. **Hand-checked before anything is published.** AI-read values are unpublishable until a seeded
   sample (`drawAiCheckSample`) of fresh documents, disjoint from any used to tune the prompt, is
   judged blind against the source and scored per band (`scoreAiCheck`). A band is publishable only
   when it clears `AI_READER_GATE` (the standing 95% on at least 60 judged values), reported with
   its Wilson interval; failing bands stay unpublished. Re-check after any version bump.
7. **Privacy and walls as everywhere.** Readers see only documents the polite fetchers already
   fetched (robots, no walls). Check sheets with item text stay out of git; committed results carry
   counts and ids only (Desk ruling `odw-no-private-names`).

## Adding a reader

1. A module in `core/src/` (api-safe: no pdf.js) with an `AiReaderSpec`, the prompt, a JSON schema
   whose every value has a cited-lines field, and a check function that runs `groundValue` on every
   value and assigns the band. Tests with a scripted model: grounded values kept, invented, unnumbered
   and malformed ones dropped and counted.
2. A route under `/admin/ai-read/<reader>` (stateless; returns the reading, its cost and the worst
   case per call) and a test with a mock `AI`.
3. The loader posts the reading through the source's existing route with the version as `parser`;
   the source's format check requires per-value provenance when `parser` starts with `ai:`.
4. **A live smoke probe before any sample.** Tests run a scripted model, so they never exercise
   the real model API. After the route deploys, run the reader on ≤ 5 real documents (≤ $0.05)
   and confirm it returns real grounded values before spending on a sample. (The first
   AgendaCenter sample read 132 agendas and got `{"items": []}` every time from Workers AI's
   `response_format: json_schema`; `runAiJson` now puts the schema in the prompt instead.)
5. A hand check per rule 6 before anything is loaded as publishable; results to `docs/benchmarks/`
   (counts only) and the Desk.

## Before an AI reader's values are published

- The band passes the hand check (rule 6).
- Every public surface that describes how a value was read says it was read by an AI model (for
  AgendaCenter: the trust receipt's "How it was checked" line in `workers/api/src/routes/trust.ts`
  says only "read from the text of the published agenda PDF" today).
- Switching a source between the rule reader and an AI reader changes item ids (`3/b` → `L12`),
  so the next load supersedes that meeting's items; do it once per meeting, not back and forth.

## Where the stored fields live

No migration was needed for the first reader: page, lines, quote, evidence and confidence live in the
stored reading (the snapshot every row points at). A column for them needs a migration — ask the
chief first.
