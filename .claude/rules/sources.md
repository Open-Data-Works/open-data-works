# Sources — store raw, shape what you query, aggregate don't enumerate

Every fact in the directory traces back to a downloaded source file. Applies to every upstream
we pull from (Census Government Units, CISA .gov registry, Wikidata, ...).

## The rule

```
1. Download the source file as-is and store it byte-for-byte in R2 bucket `civic-sources` at
   sources/<source>/<YYYY-MM-DD>/<original-filename>. Never modify a stored file.
2. Register it: one `source_snapshots` row (source, source_url, r2_key, sha256, bytes,
   fetched_at). Skip the load if the sha256 matches the latest snapshot of that source.
3. Shape only what we query: parse into a `src_<source>` table whose rows carry snapshot_id.
   Large material we only need as proof (crawled HTML) stays in R2, never in D1.
4. Derived facts (government_websites.website_url) point at the candidate + snapshot they came from.
```

Why: provenance (any value can be traced to the file it came from), re-parsing with better
logic later without re-downloading, and sources that change or disappear upstream.

## Built files with names: R2, never git

The repository is public. We show public records as published, holders' names included, but a file that
names private people does not go into it, and the PR gate stops the push. So when a card reads a built
file, ask first: **does any row name a person?** If not, ship it with the api like the bridges. If so:

1. `build` writes the file outside the repository, and a pin into
   `workers/api/src/data/<name>-file.json`: R2 key, sha256, size, build version, raw sha256 and counts.
   Git gets the code, the pin and invented test names only. Ignore the file's name in `.gitignore`.
2. Give the file its own source in `DATASET_ARCHIVE_SOURCES`, and in `BUILT_FROM` with its raw source
   (`core/src/research-archive.ts`). The admin upload then demands the raw snapshot's id and the build
   version, and keeps both in the row's `note`.
3. The api reads it with `storedFileReader` (`core/src/stored-files.ts`, wired in
   `workers/api/src/bundled-files.ts`) and `storedFile` on the card's dataset entry. A missing or
   different file shows nothing at all, and logs `error_kind: stored_file`.
4. Names must be removable on request without a rebuild. Add the record's kind and id pattern to
   `TAKEDOWN_RECORD_KINDS` (`core/src/takedowns.ts`) and mask the listed records where the api reads the
   file (`publicPlants` in `bundled-files.ts`). If the list cannot be read, show nothing.
5. Order: review the pin's PR, run `store` from its branch, check the sha256 in R2 against the new pin,
   then merge. The new file lands beside the old one, which stays, so the card never disappears. The
   other way round it is hidden from the deploy until `store` finishes. Only a card's first file has to
   wait: the api must already be deployed with its source. Afterwards `/health` says `ok` for the file.

Never add the names to the gate's exceptions or move the file to a folder the gate does not read. If a
file with names was committed on a branch, start a fresh branch: history is public too. First use:
sewage plants (`scripts/load-wastewater.mjs`).

## Scale

Prefer a source's bulk file or count/facet endpoint over paging an API record by record. A
Worker invocation has finite CPU, wall time and subrequests; loads that cannot finish in one
invocation must be resumable (cursor or offset passed back by the caller), never one giant
loop. Bulk files larger than a Worker comfortably parses are parsed by a script run from CI or
an agent session, then loaded in batches of ≤ 100 bound parameters per statement.

## Reading sources back

Query the `src_*` tables first. Open a raw R2 file only to debug a parse; the Cloudflare MCP
cannot read multi-megabyte objects in one call, so read a byte range or the shaped table.

## Asking another server from a script

`fetch` follows redirects on its own, so the next site is asked before its robots.txt was read. Use
`politeFetch` (`scripts/lib/polite-request.mjs`): it reads robots.txt first, on every redirect too,
and waits 2 seconds or the site's Crawl-delay. `core/src/__tests__/scripts-robots.test.ts` fails on an
`.mjs` script that asks another way (`load_census_gus.py` has its own check). A page robots.txt closes is reported with its rule, never worked
around, and never counts as proof that something does not exist.

Wikidata's query service and Wikipedia's API are closed to us by their robots.txt (rules in
`docs/CRAWL-POLICY.md`, chief's ruling 2026-12-23): a load of either stops with the rule. The Worker's own
downloads (`core/src/sources.ts`) read robots.txt first too. Do not look for another way in.

## Crawl etiquette exception: Municode via worker egress

Walls are never worked around. One narrow exception (principal, 2026-12-06): Municode code pages may
be fetched through the mcp worker's `gapmap_fetch_url` (robots.txt allows, same honest User-Agent).
Stop on any explicit block, challenge or robots change. On 2026-12-06 the first fetch met a Cloudflare challenge, so it is paused. Details: `.claude/skills/civic-essentials/verification.md`.
