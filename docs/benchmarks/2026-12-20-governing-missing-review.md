# Governments with no recognized governing body — review (2026-12-20)

Source: `GET /admin/meetings/stale` (PR #41), reason `governing_missing`: 83 governments whose
loadable source lists no body the registry reads as the governing body while another body met in
the last 90 days. Body names read from `meetings` (last 365 days) with the D1 tool. Counts and ids
only; no item text.

| Class                                             | Count | What was done                                         |
| ------------------------------------------------- | ----: | ----------------------------------------------------- |
| (a) name variant the registry missed              |    39 | shapes added to `governing-body-names.ts`, with tests |
| (b)/(c) still unrecognized after the registry fix |    44 | sampled 12 (every 4th by id), see below               |

Measured with the first version of the shapes (before the independent review narrowed several),
the same ops query (70) on production data returned `governing_missing` 44
(was 83), `others_fresh` 47 (was 49), `source_answers` 75 (was 74); total 166 (was 206). The narrowing drops Town of Marineland FL from the fixed set (about 45 left);
re-run query 70 after deploy for the exact figure.

(a) variants: a council/trustees joint with an authority, agency or planning body ("City
Council/Public Financing Authority", "Board of Trustees and Fraser Housing Authority"); Assembly
Regular/Special Meeting; Burgess & Commissioners; Board of Warden and Burgesses; Legislative
Council; Commissioner Court; County Commissioner (singular); BCC/BOCC; a bare Board / Full Board /
Regular Board / Board Meeting; Board of Directors (Arkansas cities); Governing Board; Board of
Managers; Commission Meetings/Agendas; "Town of X Commission"; County Court; Voting Session and
Business Meetings (PA boroughs); a leading underscore ("\_Board of Commissioners").

Also fixed: D1 refuses an expression tree deeper than 100. The predicate was one flat OR chain, so
adding shapes past ~95 made the query fail ("Expression tree is too large"). `orAll` now builds a
balanced tree, with a depth test.

Sample of 12 of the 44 (`scripts/meetings-rediscover.mjs` dry run, robots honored, nothing posted):
11 `known_platforms_only` (their homepage and AgendaCenter link only to the AgendaCenter we already
read), 1 `other_platform` (Montgomery Township NJ: Swagit, a platform we do not read). 0 proposals,
so no sources were added and no meetings loaded. These list only planning, zoning and advisory
bodies on the AgendaCenter; the council's meetings are not on a platform we read, or are on the
site as documents (class c). Not individually verified by hand; the other 32 were not read.

Left unrecognized on purpose (a broader shape matched real non-governing bodies): "Town of
Marineland Commission" (FL), "Commissioners of Oxford" (MD), "Board of Commissioners & Bldg.
Authority" (Morgan County GA), category-named sources ("Ordinances, Resolutions", "Legal Notices",
"Agenda Center", "City Government") and sources with no body name.
