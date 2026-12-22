# Confirming pass without a model: replay on the 2026-12-14 cohort

Counts only (no names). Code: `projects/gap-map/core/src/confirm-precheck.ts`; ops query
`ops/queries/60-confirm-precheck.sql`; script `scripts/confirm-precheck.mjs`.

## The cohort

On 2026-12-14 a stronger model confirmed 429 governments (`website_absences` rows, publisher
`research`, note "confirming pass, stronger model"), about $127, so about $0.30 each. Every one
already had a standard-search `not_found` (v2, four queries) and at least one directory or probe
voice saying "no website"; 410 became `confirmed_none`, 19 stayed `none_found`.

## Stage 1 replay (stored checks, from D1, 2026-12-15)

The cohort re-run through the stored checks as if the research absence were not there. The SQL
emulates the note word rules with `LIKE` (the code's rules are word-bounded and exact); the
independent review (before this replay was rerun) found the first version of the rules too loose
and added the withdrawn/reopened check and the walls/robots/blocked/parked words.

| Check                                                               | Governments |
| ------------------------------------------------------------------- | ----------: |
| In the cohort                                                       |         429 |
| No independent directory/probe voice                                |           1 |
| A pending/inconclusive/accepted or unreachable candidate            |          26 |
| An earlier none or not_found withdrawn or reopened                  |          64 |
| `not_found` note mentions a wall, block, robots or challenge        |          71 |
| ...a lapsed, parked or expired address                              |           8 |
| ...a hack, a dissolved or merged government, a near miss, and so on |           4 |
| Fewer than four queries                                             |           0 |
| **Clearly none by the stored checks**                               |     **266** |
| Needs a model                                                       |   163 (38%) |

(Checks overlap, so the rows do not sum to 163.)

## Expected cost

A seeded 10% (at least 10) of the clearly-none go to a blind stronger-model check, and those
confirmations are recorded the ordinary way. For this cohort: 163 + 27 = 190 governments to a model
instead of 429. At the same average cost per government (about $0.30): $56 instead of $127,
**a 56% reduction (about $71)**, before the fresh stage.

## What this does not show

- Stage 2 (a fresh scripted re-check, `directory-dossier.mjs --standard`) needs live fetching and
  was not replayed. It can only move governments from clearly-none to needs-model, so the saving
  above is an upper bound; each 33 governments it rejects costs about $10.
- The replay cannot measure precision: the 429 model confirmations were not recorded as agreeing or
  disagreeing with the stored search, so how often a model would have found a site that the stored
  evidence missed is unknown. The audit sample measures it from the first real run: two or more
  sites found in a sample fails the batch (rulings/directory-not-found, section 3) and no scripted
  none from it is recorded.
- A scripted none rests on the stored search (a model's four searches) plus the directory voices
  and a fresh scripted check. It adds no new web search. That is weaker than an independent
  re-search, which is why it is limited to the cases above and audited.

# Guessed hosting-platform addresses: replay on the 94 not founds of 2026-12-21

2026-12-22, precheck v2. Counts only. The 2026-12-21 dossiers were not kept, and the stored results
file (snapshot 346900) holds no final addresses, so the 94 were fetched again with
`directory-dossier.mjs --standard` (1,591 polite fetches, no web search, no model) and the same
fetches were classified by the old and the new rules.

## What the platforms answer for a name that does not exist

Two random names per platform, our User-Agent, robots.txt first:

| Platform      | A made-up name                                                               | Can it be told from a private or blocked site?                                                                                                        |
| ------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| WordPress.com | redirect to `wordpress.com/typo/?subdomain=<name>` (robots.txt disallows it) | **Yes.** Three existing sites closed to crawlers were disallowed on their own host, with no redirect; a deleted one answered 410                      |
| Google Sites  | redirect to Google's sign-in page, read before as a page that answered       | **No.** The sign-in page says nothing about what is behind it. We knew no private site's address to compare, so this rests on the made-up names alone |
| GovOffice     | its own `/404.htm`, served with status 200                                   | Yes, when that 404 page is served; a wall or server error there is not read as absent. No private GovOffice site was compared                         |
| Weebly        | 404                                                                          | Yes (unchanged)                                                                                                                                       |

So WordPress's typo redirect and GovOffice's 404 page are `absent`; a Google sign-in is a gap and
keeps needs-model. A platform page that answered but was not read (only `--v3` reads them) is now a
gap too, as is a platform guess whose host failed or did not answer: the false WordPress wall had
been hiding that these raised no reason at all.

## Replay

| Guessed address, over the 94          | Addresses |
| ------------------------------------- | --------: |
| WordPress: typo redirect, now absent  |       170 |
| WordPress: disallowed on its own host |         2 |
| WordPress: a page answered, or 410    |        16 |
| Google Sites: sign-in, cannot tell    |       186 |
| Google Sites: a page answered         |         2 |

| Of the 94                                 | Old rules | New rules |
| ----------------------------------------- | --------: | --------: |
| Fresh stage: a wall on a hosting platform |        94 |         2 |
| Fresh stage: a gap on a hosting platform  |         0 |        94 |
| Fresh stage: a gap in the parent pages    |        94 |        94 |
| **Clearly none**                          |     **0** |     **0** |

**No government newly becomes clearly none**, so there was no sample to hand-check and nothing to
record. The WordPress wall was the first reason listed, not the only one. Of the 59 that pass the
stored checks, even with every gap ignored only 4 would pass the fresh stage: 46 have a guessed
address whose page names the government (mostly a same-named place), and 33 meet a wall.

## Why the fresh stage passed no one

For a township or town, the parent-pages step can hardly come out clean: a county page naming it
counts as "a page names the government", and finding no such page is recorded as a gap ("no county
page names it"). Both send it to a model. With two Google Sites guesses per government the
hosting-platform step now does the same. Loosening either is a decision, not a fix, and is not made
here.

One of the two Google Sites that answered looks like the real site of a government recorded as not
found; the other says it is for a game. Pages that answer do need reading.
