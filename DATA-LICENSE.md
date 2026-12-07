# Licenses

Open Data Works uses three licenses. Which one applies depends on what the file or column is.

| What                                                                                              | License                                                                                            |
| ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Source code in this repository                                                                    | [Apache-2.0](LICENSE)                                                                              |
| **The website list** (below)                                                                      | [CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/) (public domain dedication) |
| **All other data** we compile (civic essentials, verification metadata, documentation in `docs/`) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)                                          |

## CC0 1.0: the website list

The website list is, for each government in the 2022 Census of Governments, these columns of
the directory export:

- `government_websites.government_id` (the Census id)
- `government_websites.website_url`
- `government_websites.status` (`found`, `none_found`, `confirmed_none`, `unresolved`)
- `government_websites.candidate_id`, `checked_at`, `updated_at`
- the provenance of the accepted candidate in `website_candidates`: `url`, `source`,
  `source_ref`, `found_at`, `verdict`, `verified_at`

No credit is required. Use it for anything.

## CC BY 4.0: all other data

Everything else we compile, including:

- `essential_*` and `government_essentials` rows (where meetings, budget, ordinances,
  elections, permits, records and notices live)
- verification evidence and detail in `website_candidates`: `http_status`, `final_url`,
  `page_title`, `score`, `reasons`, `evidence_r2_key`
- `flow_runs` and other run metadata, and the documentation in `docs/`

You may share and adapt it for any purpose, including commercially, if you give credit, link to
the license and say whether you made changes. Full text: <https://creativecommons.org/licenses/by/4.0/legalcode>.

**Suggested attribution:** "Open Data Works directory of U.S. local government websites,
https://github.com/Open-Data-Works/open-data-works, CC BY 4.0."

### Source attributions travel with the CC BY data

Each record keeps the `source` and `source_ref` (or snapshot id) it came from. When you
redistribute CC BY data, keep those fields, or otherwise keep the attribution to the upstream
sources named below. (The same fields in the CC0 website list are not required to be kept, but
we ask that you do.)

## Not covered: upstream sources keep their own terms

- Census of Governments, CISA .gov registry: U.S. public domain.
- Wikidata: CC0.
- State and association lists (for example township associations): used as lookup evidence
  under each publisher's terms. See `source_snapshots` for what was used.
- Crawled web pages stored as evidence in R2 belong to their publishers and are **not**
  redistributed. We publish URLs and metadata, not page text.

## No warranty

The data is provided "as is". Some records are wrong or stale; see `docs/data-card.md` for known
errors.
