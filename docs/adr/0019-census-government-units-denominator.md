# ADR 0019: Census Government Units as the denominator (CISA demoted to an attribute)

**Status:** Accepted — implemented as the `census-gov-units` DSS source
(`src_gov_unit`, migration `0004_census_gov_units.sql`). See the "2026-07-14
implementation update" note at the end of this ADR for what changed from the
plan below during a live build against the real file.
**Date:** 2026-06-22
**Framework:** ADR 0014 (Data Source Sync — a `registry` source) · **Revisits:** ADR 0013 (the "CISA + FIPS = universe" decision)
**Live validation:** Census file directory + Wikidata SPARQL pulled this session via the deployed worker's `gapmap_fetch_url`.

---

## Summary

gap-map currently treats the **CISA `.gov` registry** as its universe (ADR 0013; the `domains`
table seed). That is the wrong denominator. CISA only lists governments that **registered a
`.gov` domain** — a small, self-selected slice of the ~90,900 US governments. Measuring
"open-data gaps" against it flatters the result and structurally cannot see the small towns and
villages that are the most interesting gaps (many have no `.gov`, some no website at all).

The authoritative enumeration of **every** US government is the U.S. Census Bureau's **Census of
Governments / Government Units Survey**. This ADR adopts the **Government Units Listing** as
gap-map's denominator (a `registry`/`federation` source), and **demotes CISA from "the universe"
to an attribute** (`has_dotgov`) layered on top. The open-data directory sources (Socrata,
ArcGIS, data.gov, CKAN; ADR 0015–0018) remain the **numerator** (who publishes data).

Both ends validated live: the Census file is `govt_units_2022.ZIP` (11 MB, public); Wikidata —
the candidate **website-resolution** layer for the scraping goals — covers US places broadly but
carries an official website for only ~24% of them, so it is a partial bridge, not a complete one.

Nothing here is implemented; it records the denominator-strategy decision.

---

## Context

- **CISA is web-presence-gated.** A government appears only if it registered `.gov`. Most of the
  ~38,700 general-purpose local governments (the ones that hold town meetings / county
  decisions) never did. As a denominator, CISA undercounts the universe by design.
- **The directory sources are the numerator, not a universe.** Socrata/ArcGIS/data.gov/CKAN
  enumerate governments that _already publish open data_ — exactly what we measure, biased toward
  large, tech-forward governments. They can never list a websiteless village.
- **Only an administrative registry lists the invisible governments.** Finding "towns or
  villages that may not even have a website" is impossible from any web-derived source. It
  requires a registry built on **legal existence**, which is the Census of Governments.
- **We already use Census FIPS** (`packages/fips`). This elevates Census from a FIPS lookup to
  the unit enumeration — same provider, same geography keys.

---

## Decision

### 1. The denominator is the Census Government Units Listing

Validated artifact (autoindex at `www2.census.gov/programs-surveys/gus/datasets/2022/`):

| File                             | Size   | Purpose                            |
| -------------------------------- | ------ | ---------------------------------- |
| `govt_units_2022.ZIP`            | 11 MB  | the unit listing (the denominator) |
| `2022_gov_org_meth_tech_doc.pdf` | 233 KB | codebook / field definitions       |

The 2022 Census of Governments counts **90,887** governments: 50 states, **3,031 counties**,
**19,491 municipalities**, **16,214 towns/townships** (→ **~38,736 general-purpose local
governments**), plus 38,542 special districts and 12,546 school districts. Maintained as the
quinquennial CoG (2022; next 2027) **plus annual Government Units Listing files** (a 2025 file
exists), backed by the continuously-updated Governments Master Address File.

Source classification (ADR 0014 §9): archetype **registry**, kind **federation**, density
**full** (the authoritative list — keep every unit).

### 2. CISA becomes an attribute, not the universe

`has_dotgov` (+ the `.gov` domain string) is a **column on a government unit**, populated by
matching the CISA registry to Census units — not the row source. The gap-map `domains` table is
reframed: a domain is an _attribute of a government_, and a government may have zero, one, or many
domains (none of them necessarily `.gov`). This is the explicit revisit of ADR 0013's "CISA +
FIPS is the universe" — CISA stays a valued source, just one layer up the stack, not the base.

### 3. The denominator is a stack, and a "gap" is a missing layer

```
Universe (legal existence, incl. no website)   ← Census Government Units      (this ADR)
  ├─ has a website                             ← website-resolution source    (§4, follow-up)
  ├─ has a .gov                                 ← CISA registry  → has_dotgov  (demoted here)
  └─ publishes open data                        ← Socrata/ArcGIS/data.gov/CKAN (0015–0018)
```

A gap is any unit present at one layer and absent at the next: governments with no website, with
a website but no open data, etc. That layered measure — against the _true_ 90.9k (or the ~38.7k
general-purpose) denominator — is the product.

### 4. Website resolution is a separate, follow-up source (not this ADR)

The Census file has **no website URLs** (it's administrative). The scraping goals (town meetings,
county decisions) and the "has a website?" layer need a government→URL bridge. Validated this
session: **Wikidata** has **52,537** US census places (`P774`) but an official website (`P856`)
for only **12,661 (~24%)**. So Wikidata is a useful but **partial** bridge, and a poor
"no-website" oracle (absence = "no site" _or_ "unknown"). Recommended follow-up: an ADR 0020 for
a website-resolution source combining **Wikidata → OSM admin boundaries → USA.gov directory**,
with explicit unknown-vs-absent handling. Out of scope here.

---

## Storage model (ADR 0014 §4)

`density: full`. Federation → `instance_id = "_"`.

```sql
src_gov_unit(
  gov_id PK,              -- Census unit id (codebook key)
  name, gov_type,         -- state | county | municipal | township | special_district | school
  state_fips, county_fips, place_fips,   -- ties to packages/fips
  legal_status, snapshot_id)
-- attributes layered on by OTHER sources (joins, not columns of this source):
--   has_dotgov / dotgov_domain  ← CISA match
--   website_url                 ← website-resolution source (§4)
--   open_data_portal            ← Socrata/ArcGIS/data.gov/CKAN match
```

**Exact field names and `gov_type` codes come from the codebook** (`2022_gov_org_meth_tech_doc.pdf`)
— the 11 MB ZIP could not be opened from this container (fetch tool caps at 512 KB), so the
columns above are the intended shape, to be confirmed against the codebook at build (do not
hardcode the Census type codes — read them from the codebook, per the golden-path rule).

---

## Why this matters to gap-map

- **Honest gaps.** Coverage is measured against all ~90.9k governments (or ~38.7k general-purpose),
  not the `.gov`-registered minority — the difference is most of the small-government long tail.
- **Reaches the invisible.** It is the only way to enumerate (and then go looking for) towns and
  villages with no website — your stated long-term goal.
- **Scoped to meeting-holders.** The general-purpose vs special-purpose split lets the scraping
  effort target the ~38.7k counties/municipalities/townships that actually hold public meetings.
- **Composes cleanly.** CISA, the website source, and the open-data sources all become
  _attributes joined onto a unit_, each answering one layer — no source pretends to be the universe.

---

## Validation owed at implementation

This session validated the **file (URL, size, public access), the codebook's existence, the
counts, and Wikidata coverage**. Before building:

- **Open `govt_units_2022.ZIP`** and map the codebook fields → `src_gov_unit` (names, `gov_type`
  codes, FIPS columns, the unit id key). Confirm the annual Government Units Listing has the same
  shape as the quinquennial CoG file.
- **CISA→unit match rate.** How cleanly does the `.gov` registry join to Census units (by
  name+FIPS)? Unmatched `.gov` entries and unmatched units are both findings.
- **Wikidata/website bridge** precision and the unknown-vs-absent handling (defer to ADR 0020).
- Decide the **migration**: gap-map's `domains`-as-universe → units-as-universe with domains as
  attributes (schema + coverage-SQL change; significant, touches `migrations/`).

---

## Observability & data browsing

- **Default view:** `src_gov_unit` (all ~91k) loads as the **unfiltered, paginated** full set
  (cursor + stable sort by name) — the user sees governments immediately; they never type to begin.
  91k means _paginated-all_, not 91k rows rendered at once.
- **Optional refinements:** `gov_type` and `state` as one-click facet chips (the two natural
  cuts); `q` over `name`. The attribute columns joined on by other sources (`has_dotgov`,
  `website_status`, `open_data_portal`) become filters too — e.g. "general-purpose units in TX
  with no portal" is chips, not a typed query.
- **Troubleshoot:** `GET /sources/census-gov-units/runs` + Workers Logs
  `source_id="census-gov-units"`; ZIP fetch/parse failures surface as `upstream_*`/`validation_failed`
  with the file URL in context.

---

## Consequences

**Positive** — a true, authoritative, FIPS-keyed denominator that includes websiteless
governments; honest coverage math; a clean attribute-stack model; reuses our existing Census/FIPS
dependency; unlocks the meeting/decision scraping by scoping to general-purpose units.

**Negative / costs** — a significant denominator migration (the `domains`-as-seed model and the
coverage SQL change; touches `migrations/` — ask-first territory per CLAUDE.md); the file is a
quinquennial+annual ZIP to fetch/parse (11 MB); Census units don't carry domains/URLs, so the
map only becomes useful once the CISA-match and website-resolution layers land; place↔unit
identity (Wikidata `P774` places vs Census units vs CDPs-that-aren't-governments) needs careful
reconciliation.

---

## Open questions

1. **Denominator scope** — all 90.9k governments, or the ~38.7k general-purpose (drop special
   districts / school districts for the open-data gap map)?
2. **Migration path** — reframe `domains` in place, or model `gov_unit` as a new primary table
   with `domains` joined to it? (D1 migration — ask first.)
3. **Cadence** — annual Government Units Listing refresh vs quinquennial CoG.
4. **Website source** — proceed to ADR 0020 (Wikidata + OSM + USA.gov)? Confirm priority.

---

## Implementation status

Built (2026-07-14) — `census-gov-units` DataSource, `src_gov_unit` table
(migration `0004_census_gov_units.sql`), registered in `registry.ts`, surfaced via
`sync-api`. Verified locally against the real, live file (not a fixture) with
zero field mismatches across all rows. Production deploy (R2 bucket + seed
upload + remote migration) is a separate, tracked follow-up — see
`projects/data-source-sync/docs/DEPLOY_CENSUS_SEED.md`.

### 2026-07-14 implementation update — corrections to this ADR's assumptions

Building against the _live_ file (not the codebook, which this ADR could not
open) surfaced three things this ADR got wrong or missed:

1. **The file is an XLSX with 4 sheets, not a flat/fixed-width file** — General
   Purpose, Special District, School District, and a 4th category this ADR
   never mentioned: **"DEP School Dist"** (1,313 dependent school systems
   administered _by_ another government, e.g. Alaska's state-run REAAs).
2. **§4's claim "the Census file has no website URLs" is wrong.** There is a
   real `WEB_ADDRESS` column, filled for 93.5% of school districts, 41.8% of
   general-purpose governments, 28.5% of special districts. This meaningfully
   changes ADR 0020's urgency/priority — a large fraction of the "does it have
   a website" question is already answered by this source alone.
3. **Real total is 92,150, not 90,887** — the live "final" annual file differs
   from the quinquennial figure this ADR cited; treat 90,887 as historical, not
   current.

Modeled as `kind: instance` (one instance per category, not per host) —
deliberately reusing the run-ledger/failure-isolation machinery for coarse,
category-level retry, built assuming the Workers **paid** plan. See
`core/src/sources/census-gov-units.ts`'s header comment for the full rationale,
and `.claude/rules/source-scale.md`.
