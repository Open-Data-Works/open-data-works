# AI-reader name screen pilot (Workers AI) — benchmark

Task `odw-ai-name-screen-pilot`, PR #25. Counts only; no titles or names are in git (sheets, readings
and verdicts stay outside the repo). Nothing was applied to public titles.

## Method

- Reader `ai:name-screen/2026-12-15.1@@cf/meta/llama-3.3-70b-instruct-fp8-fast` (Workers AI), 20 titles
  per call, extractive: each name must be printed verbatim in the title it cites, else dropped.
  Band `agreed` = the rule screen (`names-v2`, no officials list) masked the same name; else `grounded`.
- Hard budget $5.00 in an `AiSpendLedger` (reserve, settle, one attempt per call). Spent $0.023.
- Fresh holdout, disjoint from PR #20's pools (its uniform hashes 17, 311, 523, 777, 144, 905 and rich
  hash%100 in 0-7, 40-47, 60-66, 80-86): R = keyword-rich titles (appeal, claim, variance, applicant,
  owner, honoring, memory, petition, permit, resident, grantee, presenter, " from ") with
  `(id*7919)%100 = 20` (373 titles); U = uniform, `(id*7919)%1000` in (250, 450) (845 titles).
  Non-superseded, title ≤ 160 chars, 419,190 eligible titles.
- Judged blind by six separate Claude Opus agents (private individual or not; officials, board
  appointees, staff, businesses and famous people count as not private), shown only the titles, mixed
  across pools. 4 titles were unreadable (null) and left out. The judge is a model, not a human, and
  judges differed on borderline cases (named new hires, a K-9 handover were counted private by some).
- Scoring is per title: a title counts as caught when any name in it was flagged.
- Smoke probes first: 5 titles (no names, correct empty answer), then 5 rule-flagged titles (4 names, all grounded).

## Results (1,214 judged titles, 71 private)

| Screen                   |  TP |  FP |  FN | Recall (95% CI)   | Precision (95% CI) |
| ------------------------ | --: | --: | --: | ----------------- | ------------------ |
| Rules (names-v2)         |  42 |  43 |  29 | 59.2% (47.5-69.8) | 49.4% (39.0-59.8)  |
| AI reader (all bands)    |  62 |  87 |   9 | 87.3% (77.6-93.2) | 41.6% (34.0-49.6)  |
| Rules or AI              |  64 | 106 |   7 | 90.1% (81.0-95.1) | 37.6% (30.7-45.1)  |
| AI, `agreed` band only   |  38 |  23 |  33 | 53.5% (42.0-64.6) | 62.3% (49.7-73.4)  |
| AI, `grounded` band only |  24 |  64 |  47 | 33.8% (23.9-45.4) | 27.3% (19.1-37.4)  |

By pool: rich R (44 private) AI recall 79.5% (65.5-88.8), precision 63.6%; uniform U (27 private) AI
recall 100% (87.5-100), precision 28.7% (20.6-38.6). The rule screen's recall (59%) matches PR #20's
holdout (59-61%), so the judge is comparable.

## Reading it

- The AI reader finds about 87% of private titles against the rules' 59%, but it is not close to the
  95% bar on either side: recall interval 78-93%, precision 42%.
- Its false positives are mostly named people in a role: appointees, presenters, directors, a
  treasurer, a named new hire. The prompt excludes them but a title alone rarely says the role.
  Precision is the problem, not recall. The reader is a detector for a review step, not a masker:
  masking its flags would hide a lot of official names (the rule screen also over-masks, 49%).
- 20 titles (one batch) were an `ai_empty` error (the model listed nothing where the rule screen
  flagged 2 titles); they count as AI misses above.
- Bands do not clear `AI_READER_GATE` (95% on ≥ 60 judged): neither is publishable.

## Cost

- Measured: $0.019 per 1,000 titles ($0.0228 for 1,218 titles in 61 calls, 58k tokens).
- Full run over all 616,524 titles: about $12 (titles over 160 chars cost more; call it $12-15).
- The capitalized-word-pair filter does not help: 74% of uniform titles have a pair, and it misses
  6 of 27 private ones (21 of 27 caught).

## Next

- A second pass to cut false positives (drop names whose title carries an official-role word, or
  name a roster/officials list) before judging again; re-run after any version bump.
- A human re-judge of a subsample; the judge here is a model.
