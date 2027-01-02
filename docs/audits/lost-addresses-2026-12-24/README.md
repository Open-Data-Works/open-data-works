# Lost addresses: websites someone else took over (2026-12-24)

Some governments moved to a `.gov` and let their old address go. Someone else now runs it, often
with the town's name still on it, and our website rules accept it: they look for the name, the
state and a civic word. The Desk ruling `lapsed-domains` says such a page is not the government's
site. `core/src/lost-address.ts` recognises it, and the verifier turns it down **only when a `.gov`
takes over in the same write**.

## The rule

Both must hold on the page:

1. no way to reach a government: no phone, e-mail, postal or street address, and no link to an
   official site or a municipal service;
2. a clear trace of the new owner: two drug names, the betting trade's own wording, a link to such
   a shop, or at least 30 category, tag or author pages (a content blog).

A page we could not read (a wall, robots.txt, an error) never counts. An empty front page counts
only when the last page we stored before it was already a lost one. Addresses nobody can buy
(`.gov`, `oakmere.in.us`) are exempt. No website goes unless a `.gov` stands in at once.

## Count, on stored pages

| Pages read                                         |  Pages | Hits |
| -------------------------------------------------- | -----: | ---: |
| Websites shown with an accepted `.gov` beside it   |    356 |    4 |
| Websites shown without one (the rule does nothing) | 14,669 |    2 |

Pages were stored between October and December, so today's page can differ. 2 of the 358 websites
with a `.gov` beside them have no stored page to read.

## Blind reading

All 6 hits, the 11 pages with suspicious words that the rule leaves alone and 23 random pages
without a phone number or e-mail, shuffled. Two readers on different models, blind to the rule, to
each other and to which was which (`readings.json`).

- Hits where the rule acts (a `.gov` beside it): **4 of 4** lost, both readers.
- The other 2 hits: 1 lost by both; 1 split (lost, or the town's own site with injected spam).
- Of the 34 the rule leaves alone, both readers called 2 lost (it **misses** them) and 3 somebody
  else's site (a tribe, a lake district, a person's briefings); the other 29 are the town's own.

Four is every case there is today, not a sample, but it is few: 4 of 4 alone does not prove 95% for
future hits (Wilson 95%: 51% to 100%). The rule leans on its second condition, the `.gov` at hand.

## The list

Acts after a new check (first of the `.gov`, then of the old address):

| Candidate | Website shown                    | Trace                           |
| --------: | -------------------------------- | ------------------------------- |
|     37496 | https://www.cityofarcadiawi.org/ | drug adverts, now empty         |
|      1402 | https://www.sharonct.org/        | "gambling market", filler       |
|     15508 | https://www.westonwisconsin.org/ | content blog, 63 category pages |
|     36018 | https://www.cityofwaelder.org/   | link to a betting app           |

Looks taken over, list only, nothing changes:

| Candidate | Website shown                   | Why                                                                                                                               |
| --------: | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
|     37596 | https://freemantownship.com/    | drug adverts only; no `.gov` known                                                                                                |
|     35407 | https://springfieldsc.com/      | says it is independent, not official, and names the town's sc.gov site                                                            |
|     87165 | https://carbonhill.org/         | casino and travel posts on old town pages; may be hacked instead                                                                  |
|     95960 | https://roland-ok.com/          | a person's own briefings about the town                                                                                           |
|     10901 | https://cityofcampbellohio.org/ | casino and travel posts in old city text; has a `.gov` beside it, but the page still shows contact details, so the rule leaves it |

The list is a floor. springfieldsc.com came up in the random pages, not by the marks: a site that
only writes about the town, without drugs or betting, carries no trace this rule knows.
