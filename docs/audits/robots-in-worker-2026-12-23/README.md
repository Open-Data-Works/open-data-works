# robots.txt in the scheduled website check (2026-12-23)

The Worker's website check fetched a government's homepage without reading robots.txt first; only
pages it followed from there were checked. The standing ruling (2026-12-05) is that robots.txt is
always honoured. The check now reads it before every page and every redirect hop
(`projects/gap-map/core/src/polite-get.ts`).

## How many websites it closes to us

300 current websites, drawn from all governments with `status = 'found'` by
`(candidate_id * 1103515245 + 20261223) % 2147483648`, read on 2026-12-23 from the build
container with the final code. Nothing was written to the database.

| Answer                                                 | Websites |
| ------------------------------------------------------ | -------- |
| robots.txt lets us read the page (a file, or none)     | 253      |
| robots.txt closes the page to us                       | 5        |
| robots.txt answered by a bot wall, taken as the site's | 22       |
| robots.txt answered with a server error                | 5        |
| robots.txt request got no answer                       | 15       |

Closed: 1.7% (95% interval 0.7% to 3.8%), candidates 1154, 15002, 19330, 60226, 90267. All five
files were read by hand. Four close the whole site to every reader they do not name. In the fifth
(15002) a mistyped `User-agent` line puts another bot's `Disallow: /` under `*`; we follow the
file as written.

Of the 58 websites asking for a 10 second Crawl-delay, all fit the job: the median check took 2.1
seconds and the longest 34.

An earlier run of the same 300 half an hour before found the same five closed; 24 others answered
differently, mostly walls and failures that come and go.

Limits: the container is not the Worker's network. Of seven websites whose robots.txt failed here
and was asked for again from Cloudflare, two answered, three timed out there too, one had a broken
certificate and one a server error. A website that does not answer for robots.txt counts as not
answering: it is withdrawn only after a second failure at least six hours later. So a site whose
robots.txt never answers while its pages do would be lost; none was confirmed in this sample.

## What happens to a closed website

It stays on the site with the date of the last check that read it. The attempt is logged in
`flow_runs` as `blocked_by_robots`, and it is asked again after 30 days. A candidate never checked
before becomes undecided; no source's word stands in for the page.

- An address that sends visitors to another site, whose robots.txt is closed, is judged by where it
  points: a lapsed domain is still withdrawn, a social media page still refused. The site this
  address was accepted at before (a town's new domain) is kept.
- A robots.txt that answers with a server error closes the site to us too, and its website is kept
  for as long as that lasts. So a site broken for good this way stays listed; the log shows it
  (`failure_reason = 'robots_unreachable'`).
- A bot wall on robots.txt counts as a wall on the site, as before.
- A run stops starting requests after 8 minutes; rows it did not reach go back as they were.
