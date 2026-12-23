# Crawl policy

How Open Data Works fetches public web pages and files. It applies to every fetcher in this
repository: website verification, the civic-essentials crawler, meeting and agenda loaders,
source loaders and research pilots.

1. **Honest User-Agent.** Every request names the project and says it is an automated client
   (`OpenDataWorks/1.0`, with a link to a page about our reader). We never present ourselves as
   a person's browser.
2. **robots.txt is honored.** We read a host's robots.txt before fetching from it and skip every
   path it disallows for us. A rule under any name we used before (CivicLedger, CivicLedgerBot,
   CivicDirectory) counts as a rule for us. Where it sets a crawl delay, we wait at least that long between
   requests; otherwise we space requests to one host (2 seconds or more in checks and pilots).
3. **No work-arounds.** We do not work around bot challenges, CAPTCHAs, logins, paywalls, rate
   limits or other walls: no rotating addresses, no headless-browser tricks, no borrowed
   credentials.
4. **Stop on any block.** A challenge, a 403 or 429, or a robots.txt change that disallows us
   ends that run's fetching from that host. The page is recorded as unreadable and is not retried
   another way.
5. **Terms of use.** Where a host's terms limit reuse, we do not collect or store its content
   until the host gives permission in writing.
6. **Links, not copies.** We publish the address of a document, never its text. Pages kept as
   evidence of a check are stored privately and not redistributed (`DATA-LICENSE.md`).

## Sources closed to us

Their robots.txt disallows the addresses we used, so we no longer load them (checked 2026-12-23).
Files stored before then, and the websites found through them, stay.

| Source                                              | robots.txt rule     |
| --------------------------------------------------- | ------------------- |
| Wikidata query service, `query.wikidata.org/sparql` | `Disallow: /sparql` |
| Wikipedia's API, `en.wikipedia.org/w/api.php`       | `Disallow: /w/`     |

If we need Wikidata again, its published bulk files come first, after a check of the robots.txt
where they are served.

To ask us to stop fetching from your site, open an issue in this repository.
