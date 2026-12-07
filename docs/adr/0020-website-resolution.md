# ADR 0020: Website resolution — government unit → official website (Wikidata + OSM + USA.gov)

**Status:** Proposed
**Date:** 2026-06-22
**Framework:** ADR 0014 (Data Source Sync) · **Depends on:** ADR 0019 (Census Government Units = the denominator)
**Live validation:** Wikidata SPARQL + OSM Overpass pulled this session via the deployed worker's `gapmap_fetch_url`.

---

## Summary

ADR 0019 makes the **Census Government Units** list the denominator — but it has **no website
URLs**. To (a) measure the "has a website?" layer of the gap stack, (b) feed the scraping goals
(town meetings, county decisions), and (c) eventually find governments with **no** website, we
need a bridge from a government unit to its **official website URL**.

No single source has it for everyone. This ADR adds a **website-resolution layer** that merges
two structured, machine-readable sources — **Wikidata** (`P856` official website, `CC0`) and
**OpenStreetMap** admin boundaries (`website` tag, via Overpass, `ODbL`) — with **USA.gov** as a
tertiary fallback, and attaches `website_url` + `has_website` to each unit. Each upstream is a
`DataSource`; the merge/attach is a derivation (like the CISA match in 0019).

Validated live: both carry small municipalities and clean join keys (FIPS, GNIS, Wikidata QID),
but each covers only a **partial, complementary** slice (~24% of places have `P856`; OSM fills
different ones). So a unit with no website in _any_ source is **"unknown," not "confirmed none"** —
a distinction this ADR is careful to keep.

Nothing here is implemented.

---

## Context

- **The denominator can't be scraped as-is.** Census units are administrative records with no
  URL. Every downstream use — gap measurement, meeting/decision scraping, "is there even a site?"
  — needs a unit→URL resolution first.
- **Web-derived sources can't prove a negative.** "This village has no website" cannot come from
  a directory; it can only come from _not finding one_ across good sources (then confirming).
  So resolution must distinguish **found / not-found-but-unknown / confirmed-absent**.
- **Two structured sources exist and were validated live** (below). USA.gov publishes an HTML
  state/local directory — less structured, a fallback.

---

## Live validation

### Wikidata (`CC0`) — `P856` official website, keyed by `P774` (FIPS) / QID

Sample rows (US places with FIPS + site):

| Item               | `P774` (raw) | `P856`                                                 |
| ------------------ | ------------ | ------------------------------------------------------ |
| Chugwater, WY      | `56-14165`   | `http://wwww.chugwater.com` (malformed!)               |
| Point Pleasant, WV | `5464708`    | `https://visitpointpleasantwv.com/` (tourism, not gov) |
| Langley, WA        | `5338355`    | `http://www.langleywa.org/`                            |
| Gig Harbor, WA     | `5326735`    | `http://www.cityofgigharbor.net/`                      |
| Kirby, TX          | `4839448`    | `http://www.kirbytx.org/`                              |

Earlier count (ADR 0019): **52,537** US places via `P774`, **12,661 (~24%)** with `P856`. Small
towns are present (Chugwater pop ~200). **Gotchas:** `P774` format varies (`56-14165` vs
`5464708`) — normalize by stripping the hyphen → 7-digit state+place GEOID to join Census
`place_fips`; `P856` is sometimes a tourism/community site, not the government; URLs can be
malformed.

### OpenStreetMap (`ODbL`) — admin-boundary `website` tag, via Overpass

Sample (Vermont, `admin_level=8`):

```jsonc
{ "name": "Barre", "admin_level": "8", "website": "https://www.barrecity.org/",
  "wikidata": "Q26071", "gnis:feature_id": "1462035", "official_name": "City of Barre", "population": "8491" }
{ "name": "South Burlington", "website": "https://www.southburlingtonvt.gov/", "wikidata": "Q26065", "gnis:feature_id": "1462212" }
{ "name": "Winooski", "wikidata": "Q993232", "gnis:feature_id": "1462268" }   // no website tag
```

Admin boundaries carry `website`, **`wikidata`** (direct cross-link), **`gnis:feature_id`** (GNIS
join key), `official_name`, `population`. Coverage is partial (2 of 4 here) but **complementary**
to Wikidata. The `wikidata` and `gnis` tags make OSM↔Wikidata↔Census joins clean.

---

## Decision

### 1. Two upstream sources + a derivation

| Source            | Kind                | License       | Extract                                                      | Normalized table                      |
| ----------------- | ------------------- | ------------- | ------------------------------------------------------------ | ------------------------------------- |
| `wikidata-place`  | registry/federation | `CC0`         | SPARQL: places with `P774`, optional `P856`/`P590`(GNIS)/QID | `src_wikidata_place`                  |
| `osm-admin`       | registry/federation | `ODbL`        | Overpass: US `boundary=administrative` admin_level 6–8, tags | `src_osm_admin`                       |
| USA.gov directory | (fallback)          | public domain | HTML directory                                               | deferred — only if §2 leaves big gaps |

```sql
src_wikidata_place(qid PK, label, fips_geoid, gnis_id, official_site, state, snapshot_id)
src_osm_admin(osm_id PK, name, admin_level, gnis_id, wikidata_qid, website, official_name,
              population, snapshot_id)
```

### 2. Resolution merges them onto the unit (the derivation, not a source)

Join graph to the Census `src_gov_unit` (0019): **FIPS place GEOID** (Wikidata `P774` normalized;
OSM via TIGER/GNIS) · **GNIS id** (OSM `gnis:feature_id`, Wikidata `P590`) · **Wikidata QID**
(OSM `wikidata` tag) · **name+state** (last resort). OSM↔Wikidata is direct via the `wikidata`
tag, so the two pre-merge before joining Census.

Output: an attribute on the unit —

```
gov_unit.website_url      -- best resolved URL
gov_unit.website_source   -- wikidata | osm | usagov | manual
gov_unit.website_status   -- found | unknown | confirmed_absent
```

Precedence when sources disagree: prefer a `.gov`/`.us` host over a tourism/community domain;
prefer the source whose host matches `official_name`; drop malformed URLs.

### 3. Three-state website status (never claim a false negative)

- **found** — a plausible official URL resolved.
- **unknown** — no source has one. The default for the long tail; **not** a claim of absence.
- **confirmed_absent** — only after an active check or curated assertion (out of scope here;
  a future probe/confirmation step). A "village with no website" is a `unknown` unit promoted to
  `confirmed_absent` by confirmation, never assumed.

---

## Why this matters to gap-map

- **Turns the denominator into something crawlable.** `website_url` per general-purpose unit is
  the input the meeting/decision scrapers need; without it the 0019 universe is just a list.
- **Makes "has a website?" a real layer** of the 0019 stack, with honest unknown-vs-absent
  semantics — and the `unknown` long tail is exactly the candidate pool for "towns/villages that
  may not even have a website."
- **CC0-first keeps it clean.** Wikidata is public-domain; lean on it as primary and only
  gap-fill with OSM, which carries `ODbL` obligations (below).

---

## Validation owed at implementation

- **`P774` normalization** across all its format variants → Census `place_fips`; measure the
  join hit-rate against `src_gov_unit`.
- **OSM admin_level → unit-type mapping** (6=county, 7/8=municipal/town — varies by state,
  esp. New England towns) and an Overpass strategy that pulls the whole US without timing out
  (per-state areas, like the validated VT query, across invocations).
- **Merge precedence + URL sanity** (malformed like `wwww.`, tourism-vs-gov host heuristics).
- **Coverage after merge** — what % of the ~38.7k general-purpose units resolve to a URL, and how
  large the `unknown` tail is.
- Capture the validated Wikidata rows + OSM VT relations as fixtures.

---

## Observability & data browsing

- **Default view:** units with their resolved `website_url` + `website_status` load in full,
  paginated — nothing to type. The **`unknown` filter is itself the product feature**: one click
  lists the websiteless candidates (the "towns/villages that may not even have a website").
- **Optional refinements:** filter by `website_status` (found/unknown/confirmed_absent) and
  `website_source` (wikidata/osm/usagov) as chips; `q` over `name`/`website_url`.
- **Troubleshoot:** `GET /sources/{wikidata-place,osm-admin}/runs` + Workers Logs by those
  `source_id`s; SPARQL/Overpass timeouts and per-unit merge-precedence decisions are logged so a
  wrong/missing match (e.g. a tourism URL chosen over a `.gov`) can be traced.

---

## Consequences

**Positive** — bridges the 0019 universe to actual URLs; two complementary structured sources
with clean join keys; honest three-state status that can surface websiteless candidates; unlocks
the scraping roadmap.

**Negative / costs** — coverage is partial (lots of `unknown`); fuzzy multi-key matching with
real dirty data (format variance, malformed URLs, tourism sites); the full-US OSM pull is heavy
(per-state, across invocations); **`ODbL` on OSM** is share-alike — redistributing OSM-derived
website data carries attribution + share-alike obligations, so prefer CC0 Wikidata as primary and
track provenance per `website_source` so OSM-sourced rows can be attributed/segregated.

---

## Open questions

1. **USA.gov fallback** — worth wiring, or do Wikidata+OSM cover enough? Decide after measuring
   the merged `unknown` tail.
2. **`ODbL` posture** — how is the merged data exposed (public UI/API)? If publicly redistributed,
   confirm attribution/share-alike handling; possibly keep OSM-sourced URLs internal-only.
3. **confirmed_absent** — when/how to run the active confirmation that promotes `unknown` →
   `confirmed_absent` (a probe step; its own future ADR).
4. **Scope** — resolve all units or only general-purpose (the meeting-holders)?

---

## Implementation status

Not started. When built: two `DataSource`s (`wikidata-place` via SPARQL, `osm-admin` via
Overpass), each → its normalized table; a resolution derivation that pre-merges OSM↔Wikidata and
joins to `src_gov_unit` producing `website_url`/`website_source`/`website_status`; register in
`registry.ts`; ship the captured Wikidata/OSM responses as fixtures; surface via `sync-api`.
Follows the `add-data-source` skill (0014 §8). Sequence **after** 0019 (needs the unit table to
attach to).
