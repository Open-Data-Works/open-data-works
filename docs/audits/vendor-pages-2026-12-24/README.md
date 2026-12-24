# Vendor pages and refusals: what the stored pages show (2026-12-24)

Read from our own stored pages and logs. No government's site was asked for this count.

## Confirmed permits and records links on a vendor's site

| Links                                              |     n |
| -------------------------------------------------- | ----: |
| Confirmed                                          | 1,354 |
| With a stored page, all read                       |   879 |
| Of these, almost no text without a browser (about) |    90 |
| **Gap: no stored page, not judged here**           |   475 |

The regular re-checks store a page from now on, so the gap of 475 shrinks by itself. The 90 stay
unjudged until a browser reads them.

Found and fixed by rule: nine links to Cloudpermit's pages for everyone (sign-up, dashboard, help
centre), two Citizenserve portals that say they are not enabled (#257), and one firewall's error page
(Charleston County SC) that had been read as the page itself.

## Refusals on record that may be our own misreading

A small page that only loads Google's reCAPTCHA script was read as a bot wall. Counted: each host and
reader (our Worker, or a script outside it) whose last answer on record is a refusal, 5,731 in all.
The 376 hosts closed by the meeting link check of 2026-12-24 are not in this table: our database has no status for them. The run's own record says 308 sites answered with status 200 (#263); their pages were not kept, so which of them were misread cannot be told.

| What the refusal rests on                              |     n |
| ------------------------------------------------------ | ----: |
| The site's own no (HTTP 401, 403, 429, 451)            | 2,551 |
| Status 200, website check (most have a stored page)    |   565 |
| Status 200, page check, no page stored                 |    43 |
| Another status (202, 404, 405, 406, 409, 5xx)          |    39 |
| Status not kept, no page stored: a crawl               | 1,475 |
| Status not kept, no page stored: a page check          |   635 |
| No page status: mostly robots.txt answered with a wall |   334 |
| Nothing found in the logs to tell                      |    89 |

The stored pages of current websites whose last check says "challenge page", judged again with today's
rule: 591 came with status 200. **546 are walls** (539 of them one hosting company's "Robot Challenge Screen")
and **45 are the town's real page**, read as a wall in October and November. Twelve more, with status
409, are Cloudflare's "DNS resolution error" page: no refusal either.

The 635 page checks are from before 2026-11-28, almost all of 2026-11-26, when the word "captcha" on a page of any size still
counted as a wall (changed 2026-11-28), so they are the likeliest misreadings; nothing stored can show
it. A refusal closes a site for 30 days, so those hosts open again by 2026-12-27 at the latest, and the crawls of
2026-11-28 a day later. From now on a refusal keeps its status, and its page when the status alone is
no refusal.
