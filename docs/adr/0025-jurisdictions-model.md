# ADR 0025: A generic jurisdiction model — namespaced ids, an OCD-ID crosswalk, licences on sources

**Status:** Proposed · **Date:** 2026-11-25
**Builds on:** ADR 0019 (Census Government Units are the denominator), ADR 0024 (Goal 1 reset),
`.claude/rules/sources.md`, `docs/lanes.md` (layers own their tables)
**Changes nothing yet.** Every schema change below is a proposal. D1 migrations are ask-first
(`CLAUDE.md`); each phase needs the user's approval before its migration is written.

---

## Context

The directory is keyed to one country's registry. `governments.id` is the Census PID6, the
columns are US-shaped (`state` is a USPS code, `fips_*`, `gov_type` is
`county | municipal | township`), and every layer-1 and layer-2 table points at
`governments(id)`.

The rest of the pipeline is not US-specific: raw files in R2 registered in `source_snapshots`,
shaped `src_*` tables, candidate → verify → accept, absences as evidence, layers that own their
tables. That pipeline can serve other datasets (meeting indexes, budgets) and other countries
(Canada, UK, Vietnam) if three things are added:

1. **A jurisdiction id that is not a Census id.** A Canadian census subdivision or a Vietnamese
   commune has no PID6, and two countries' codes can collide (`3520005` could be a Canadian
   CSDUID or something else entirely).
2. **A crosswalk to shared id schemes**, above all Open Civic Data division ids (OCD-IDs), so our
   records join to other civic-tech data without fuzzy name matching.
3. **The licence of every source.** We plan a public release (`notes/odw-engine-outline` on the
   Desk; principal to choose CC BY 4.0 or CC0). A release can only state its own terms if each
   input's licence and attribution are recorded where the facts come from. Today
   `source_snapshots` has neither, and the repo has no LICENSE file.

And one constraint: **current tables keep working.** Layer 0, 1 and 2 code, the ops queries and
38,736 governments' worth of candidates, absences and essentials must not be rewritten to get
there.

---

## Decision

### 1. Jurisdiction ids are namespaced: `<country>:<registry>:<code>`

```
us:census:<PID6>        a US general-purpose government (today's governments.id)
ca:sgc:<CSDUID>         a Canadian census subdivision (Standard Geographical Classification)
gb:gss:<GSS code>       a UK local authority (ONS GSS code, e.g. E06000001)
vn:dvhc:<code>          a Vietnamese commune-level unit (national admin-unit code list, Decision 19/2025)
```

- `country` is the ISO 3166-1 alpha-2 code in lower case. The UK is `gb`, not `uk`.
- `registry` names the official list the code comes from. One country may have several (a
  county registry and a parish registry); the registry, not the country, defines what a code
  means.
- `code` is the registry's own code, copied exactly as published (leading zeros kept).
- **Ids are permanent.** A code that is reused or reassigned upstream gets a new jurisdiction,
  linked by a succession (section 4); an id is never pointed at a different place.
- The valid registries are a code-owned registry, `JURISDICTION_REGISTRIES` in `@gap-map/core`
  (country, registry key, publisher, the source id that loads it, code format regex), with a
  completeness test, as the golden path requires. No CHECK constraint, same as every other
  vocabulary here (migration 0001's design rules).

**Why our own id and not the OCD-ID as the primary key:** OCD-IDs do not exist for every unit we
track (coverage of US townships is partial; there are none for Vietnam), they are maintained
by volunteers on a different cadence, and many are built from names (`…/place:austin`), so a
rename changes them. A registry code from the government's own statistics office is the most
stable key available. The OCD-ID is a crosswalk value (section 3).

### 2. A `jurisdictions` table wraps `governments`; it does not replace it

Owned by layer 0 (lane A), the only writer, like `governments`.

```sql
-- PROPOSAL, not a migration.
CREATE TABLE jurisdictions (
  id            TEXT PRIMARY KEY,   -- us:census:123456, ca:sgc:3520005, …
  country       TEXT NOT NULL,      -- ISO 3166-1 alpha-2, lower case
  registry      TEXT NOT NULL,      -- JURISDICTION_REGISTRIES key: census | sgc | gss | dvhc
  code          TEXT NOT NULL,      -- the registry's code, as published
  name          TEXT NOT NULL,      -- as published
  name_local    TEXT,               -- the name in the local language, when it differs
  level         TEXT NOT NULL,      -- generic: region | county | municipality | sub_municipal
  level_local   TEXT NOT NULL,      -- the registry's own type (county, township, CY, xã, …)
  parent_id     TEXT REFERENCES jurisdictions(id),  -- when the parent is itself tracked
  subdivision   TEXT,               -- ISO 3166-2 code of the state/province (US-TX, CA-ON)
  population    INTEGER,
  is_active     INTEGER NOT NULL DEFAULT 1,
  valid_from    TEXT,
  valid_to      TEXT,
  government_id TEXT UNIQUE REFERENCES governments(id), -- set for US rows only
  snapshot_id   INTEGER NOT NULL REFERENCES source_snapshots(id),
  updated_at    TEXT NOT NULL,
  UNIQUE (registry, country, code)
);
```

- **US rows mirror `governments`.** `id = 'us:census:' || governments.id`,
  `government_id = governments.id`, the same snapshot, `level_local = gov_type`. The Census load
  (`core/src/governments.ts`) writes both tables in one batch, and so does every other writer of
  a mirrored column: recording a dissolution (`core/src/dissolutions.ts`, which sets
  `governments.is_active = 0`) also sets `jurisdictions.is_active = 0` and `valid_to`. A test
  asserts that every `governments` row has exactly one `jurisdictions` row and vice versa, with
  equal `is_active`, `name` and `population`.
- **Generic levels** let coverage be compared across countries without forcing local types into
  US words. The mapping is code-owned (`JURISDICTION_LEVELS`, with a completeness test). US:
  county → `county`; municipal and township → `municipality`. `level_local` keeps the precise
  local type; nothing reads a generic level as if it were the local one.
- `subdivision` replaces the role of the USPS `state` column for non-US rows (ISO 3166-2 is
  defined for every country).
- Country-specific fields (FIPS, Census GID, `census_website`) stay on `governments`. The generic
  table holds only what every country has.

### 3. Identifiers crosswalk, OCD-ID first

```sql
-- PROPOSAL, not a migration.
CREATE TABLE jurisdiction_identifiers (
  jurisdiction_id TEXT NOT NULL REFERENCES jurisdictions(id),
  scheme          TEXT NOT NULL,   -- ocd_division | wikidata_qid | census_gid | fips_place | fips_county | gnis | gss | …
  value           TEXT NOT NULL,
  source          TEXT NOT NULL,   -- the snapshot source the match came from (census_gus for the registry row)
  snapshot_id     INTEGER REFERENCES source_snapshots(id),
  method          TEXT NOT NULL,   -- registry | code_match | name_match | manual
  recorded_at     TEXT NOT NULL,
  PRIMARY KEY (jurisdiction_id, scheme, value, source)
);
CREATE INDEX idx_jurisdiction_identifiers_lookup ON jurisdiction_identifiers(scheme, value);
```

- One row per (jurisdiction, scheme, value, source): when two sources assert the same value,
  both rows exist, so a wrong match is traceable to every source that made it and can be withdrawn like any other fact. Schemes are code-owned
  (`IDENTIFIER_SCHEMES`, completeness test).
- **OCD-IDs come in as a source.** The `opencivicdata/ocd-division-ids` repository publishes CSV
  lists per country; the US lists carry Census codes for many divisions. Loading follows
  `.claude/rules/sources.md`: store the CSV raw in R2, register it in `source_snapshots`, shape it
  into `src_ocd_divisions`, then match on Census codes (`method = code_match`). Only code
  matches are written automatically; a name-only match is a candidate for review, never an
  identifier. Exact file names, which columns carry Census codes, and the repository's licence are
  to be confirmed when the source is built.
- Existing per-source keys become identifiers too: Census GID and FIPS from the registry row,
  Wikidata QID from `src_wikidata` matches. They stay in their current columns as well; the
  crosswalk is additive.
- One-to-many is allowed (one jurisdiction may have two OCD-IDs, e.g. a consolidated city-county);
  readers that need one value pick by a documented rule, not by row order.

### 4. Successions generalize `government_dissolutions`

```sql
-- PROPOSAL, not a migration.
CREATE TABLE jurisdiction_successions (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  predecessor_id TEXT NOT NULL REFERENCES jurisdictions(id),
  successor_id   TEXT REFERENCES jurisdictions(id),  -- NULL when the successor is not tracked
  successor_name TEXT,
  kind           TEXT NOT NULL,   -- dissolved | merged | split | annexed | renamed | recoded
  effective_date TEXT NOT NULL,   -- YYYY-MM-DD, or YYYY-MM / YYYY when only that is known
  source_url     TEXT NOT NULL,
  source_ref     TEXT NOT NULL,   -- snapshot:<id>
  recorded_at    TEXT NOT NULL
);
-- SQLite treats NULLs as distinct in UNIQUE, so an untracked successor is keyed by ''.
CREATE UNIQUE INDEX idx_jurisdiction_successions_key
  ON jurisdiction_successions(predecessor_id, COALESCE(successor_id, ''), kind, effective_date);
```

A split or merge is one row per (predecessor, successor) pair. `government_dissolutions` keeps
its role for US rows; recording one writes the matching
succession row in the same batch (`INSERT … ON CONFLICT DO NOTHING` on the index above, so
re-recording is idempotent), and a backfill copies the existing rows. Vietnam's 2025 reform
(provinces 63 → 34, communes merged) is the case this table is sized for: a mass load of
successions from one official decision, not one hand-entered row at a time.

### 5. Every source carries its licence, and facts inherit it

**In code (source of truth).** Licences are keyed by the value written to
`source_snapshots.source`, not only by the `SOURCES` map: snapshots today also come from
`directory` (`core/src/directory.ts`, one entry per published directory such as a state
township association's list), `address_probe`, `ai_research` and `dissolutions`. A
`SNAPSHOT_SOURCES` registry covers every one of these; `directory` entries carry their licence
per directory, because each is a different publisher. Each entry gains:

```ts
license: "US-PD" | "CC0-1.0" | "CC-BY-4.0" | "OGL-UK-3.0" | "StatCan-Open-Licence" | "ODbL-1.0" | "own-work" | "unknown",
attribution: string,   // the exact credit line the licence asks for ("" when none is required)
publisher: string,     // "U.S. Census Bureau", "CISA", "Wikidata contributors", …
country: string | null // ISO code, null for global sources
```

The licence values are a code-owned registry, `SOURCE_LICENSES`, that also records what each
licence requires: `attribution_required`, `share_alike`, `redistribution_ok`. `own-work` covers
snapshots of our own observations (`address_probe`, `ai_research`: requests and answers we
made). The registry is declared with `satisfies Record<string, SourceDef>` (and `SOURCES` the
same way), so an entry without a licence fails `tsc`; a completeness test fails if any
`source` value the code writes to `source_snapshots` has no entry, or a licence has none. `unknown` is allowed (the
Vietnamese registry may start there) but a release excludes facts that depend only on an
`unknown` source.

Current sources: `census_gus` → US-PD (a federal work), `cisa_dotgov` → US-PD, `wikidata` →
CC0-1.0. All three allow redistribution with no conditions.

**In the database (what applied at download time).** `source_snapshots` gains nullable
`license`, `attribution` and `publisher` columns, copied from the code registry when the
snapshot is stored. Licences change upstream; the snapshot records the terms the file was
obtained under. Existing rows are backfilled from the registry once, with a `note` saying so.

**Facts inherit, at release time.** A release walks from each published value to the snapshots
it rests on (`government_websites.candidate_id` → `website_candidates.source_ref` →
`source_snapshots`, and `jurisdictions.snapshot_id` for the registry) and generates an
`ATTRIBUTION` file from the set of licences found. Two gaps in today's data must be closed first:

- `source_ref` is free text in several shapes (`snapshot:<id>:<qid>`, `snapshot:<id>:<row>`,
  a research suffix, session links). A single `parseSourceRef` helper, tested against every
  shape the loaders write, turns it into a snapshot id or "none" (our own work).
- `website_candidates` keeps one row per (government, url), and every loader inserts with
  `ON CONFLICT DO NOTHING`, so only the **first** source to propose a URL is recorded. "Which
  sources support this value" is therefore unknowable today. Phase 1 adds an append-only
  linking table, `website_candidate_sources (candidate_id, source, source_ref, recorded_at)`,
  owned by layer 1, that every loader writes on each proposal, conflicts included. Until it has
  been filled by a full re-run of the loaders, the release treats the first source as the only
  one.

Values whose only support is a share-alike source (OSM under ODbL, should it ever be added, see
ADR 0020) are held back or released separately. Candidates from our own work (`ai`, `guess`, `manual`, verification of a
fetched page) carry the release's own licence; their evidence pages are proof kept in R2, not
redistributed content.

This ADR does not choose the release licence. That is the principal's decision (open question 1).

---

## Migration path — keep every current table

Each phase is one PR, each migration is additive (new tables, new nullable columns), and each is
approved by the user before it is written.

| Phase | What                                                                                                                                                                                                                   | Touches existing tables                     | Readers change? |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | --------------- |
| 0     | This ADR. Code-owned registries (`JURISDICTION_REGISTRIES`, `JURISDICTION_LEVELS`, `IDENTIFIER_SCHEMES`, `SOURCE_LICENSES`) and licence fields on `SOURCES`, with completeness tests. No SQL.                          | none                                        | no              |
| 1     | Migration: `jurisdictions`, `jurisdiction_identifiers`, `jurisdiction_successions`, `website_candidate_sources`; nullable licence columns on `source_snapshots`. Backfill US rows from `governments` and dissolutions. | `source_snapshots` gains 3 nullable columns | no              |
| 2     | OCD-ID source (`src_ocd_divisions`) and the code-match crosswalk. Report: share of US jurisdictions, by count and by population, with an OCD-ID.                                                                       | none                                        | no              |
| 3     | A second country loads into `jurisdictions` only (no `governments` rows). Layers 1 and 2 run for it.                                                                                                                   | see below — needs its own ADR               | yes             |

**Phase 3 is the real fork, and it is deferred.** Layer-1 and layer-2 tables
(`website_candidates`, `government_websites`, `website_absences`, the four essentials tables)
key on `government_id … REFERENCES governments(id)` (`NOT NULL` everywhere except
`government_websites`, where it is the primary key). A non-US jurisdiction has no
`governments` row. Two ways forward, to be chosen with the second country:

- **A. Layer tables key on jurisdiction ids.** Add `jurisdiction_id` to each layer table,
  backfill US rows, and make it the key for new work. SQLite cannot relax `NOT NULL` or move a
  foreign key in place, so this is a table rebuild per table — the one costly migration in this
  plan, done once, when it is needed. `website_candidates` is itself referenced by
  `government_websites.candidate_id` and all four essentials tables, so the rebuild keeps its
  `id` values and runs in dependency order with foreign keys checked afterwards
  (`PRAGMA foreign_key_check`).
- **B. A per-country registry table.** Each country gets its own layer-0 table like
  `governments`, and the layer tables gain a nullable `jurisdiction_id` used only for non-US rows.
  Cheaper at first, but every query then handles two keys.

Recommendation: **A**, done once at the start of phase 3, because the second key in B never goes
away. Phases 1 and 2 work under either choice, so nothing here needs that decision now.

Coverage stays per country. The US milestones in `CLAUDE.md` (by count and by population of the
38,736) are unchanged; a second country gets its own denominator from its registry.

---

## Golden path

- **Wrong thing:** a loader invents an id (`ca:3520005`, `canada:sgc:…`) or writes a code with
  its leading zeros stripped. **Prevented by:** a single `jurisdictionId(registry, code)` helper
  that validates against `JURISDICTION_REGISTRIES` (format regex included) and is the only way
  ids are built; a test that every id in a fixture load round-trips.
- **Wrong thing:** a new source lands without a licence, and a release republishes it.
  **Prevented by:** licence fields required by `SourceDef`, enforced with `satisfies`
  (`tsc` fails), plus the completeness test over every snapshot `source` value.
- **Wrong thing:** an OCD-ID attached by name similarity. **Prevented by:** only `code_match` and
  `registry` methods write identifiers automatically; anything else goes through review.
- **Right thing:** the `ops-admin` / loader skills gain a "load a jurisdiction registry" recipe
  (snapshot → `src_*` → `jurisdictions` → identifiers) when phase 1 is built.

---

## Consequences

**Positive**

- A second country or a second registry needs a registry entry and a loader, not a schema
  redesign.
- Records join to OCD-based civic data (and Wikidata) by code, with provenance per match.
- A public release can state, per value, which licences it rests on, and generate its
  attribution file instead of writing it by hand.
- Nothing that runs today changes in phases 0–2.

**Negative / costs**

- During phases 1–2 the US registry lives in two tables (`governments` and `jurisdictions`). One
  writer and an integrity test keep them in step, but it is duplication until phase 3.
- Phase 3 rebuilds the layer tables if option A is chosen.
- The generic `level` is a simplification; comparisons across countries at that level are
  approximate and reports must say so.

---

## Open questions (for the principal, not blocking phase 0)

1. **Release licence.** Data under CC BY 4.0, or the bare website directory under CC0 (and pushed
   back to Wikidata)? Code under Apache-2.0 or MIT? (Desk `notes/odw-engine-outline` §6.)
2. **Second country.** Canada (clean registry, open licence, fundable), the UK (smallest pilot),
   or Vietnam (personal interest; licence of the 2025 registry unclear, mass successions)?
3. **Phase 3 option.** A (rebuild the layer tables on jurisdiction ids) is recommended; confirm
   when the second country is chosen.
4. **Approval of phase 1's migration** when it is ready (ask-first under `CLAUDE.md`).
