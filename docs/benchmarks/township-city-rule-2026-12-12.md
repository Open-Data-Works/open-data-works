# Township vs same-named city rule: what it would reject today (2026-12-12)

Read-only. Nothing in D1 was changed.

## The rule

Run 4a settled Hendricks Township MN (`hendricksmn.net`) and Red Lake Falls Township MN
(`redlakefalls.com`) on the cities' sites, and the verifier accepted both (rejected afterwards by
audit). The titles carry no type word ("Red Lake Falls, MN") or only "The Little Town by the
Lake", so the sibling guard (`siblingMismatch`) let them through.

For governments with `gov_type = township` (Census TOWNSHIP OF, CHARTER TOWNSHIP OF, and TOWN OF
in NY, WI and New England), a page must name the township itself (`namesOwnTownship` in
`core/src/website-assess.ts`), in one of these ways:

- its typed name in the title: "Hendricks Township", "Township of Hendricks", "Hendricks Twp",
  "Caledonia Charter Township", "Hinckley MN Township", "Town of Hendricks" (Minnesota townships
  are legally towns), "Town of Avon", "Town & Village of Avon";
- a host label that starts with its typed name, or a path segment that is it: `martintownship.org`,
  `townofdrydenny.gov`, `nilestwpmi.gov`, `andovervillage.com/andover-township`, or Wisconsin's
  `tn.` host (query strings are not read);
- its own word just before a word for its board, meetings or officials: "Township Board", "Town
  Clerk", "Township Hall", "Town Office", "Selectboard"; a township's "town" only before board,
  supervisors, clerk or treasurer ("Town Board of Supervisors", never "Town Hall");
- its typed name just before such a word ("Hendricks Twp clerk"), or after one and "of" ("Minutes
  of the Township of Hendricks"). A passing mention ("Hendricks Township residents may drop off
  brush at City Hall") is not enough.

Known limit: "Township Board" is not tied to the name, so a city page announcing another
township's board meeting counts as naming the township.

- **Verifier** (`applyCountyGuard`): when the county has a same-named CITY, VILLAGE or BOROUGH OF
  and the page does not name the township, the acceptance becomes inconclusive with
  `sibling_mismatch:<that government>` (the existing reason, so a listing or research cannot
  rescue it).
- **Settle** (`standard-search.ts`): `readPage` records `placeSite`, the city's or village's mark
  ("city of hendricks", "city hall", "mayor", "village board") on a township page that does not
  name the township; the script does not settle it and sends it to step 4. The dossier version is
  now `dossier-v2`.
- A block page (403, challenge) accepted on its source's word (CISA `registry_owner`, research)
  is not held to the rule: it says nothing of whose site it is.

## Existing accepted websites it would now reject

Population: every active township with an accepted website and a same-named city, village or
borough in its county: **1,052**. Each stored website was fetched once from the agent container
(the verifier's User-Agent) on 2026-12-12.

- Read: **949**. Not read: **103** (52 no answer from the container, 30 HTTP 403, 8 HTTP 202,
  7 HTTP 429, 6 HTTP 5xx); the verifier will judge those on its own next check.
- **The rule would reject 23** (government ids):

  107003, 107022, 125100, 125129, 125196, 127009, 134658, 136741, 136771, 162865, 162956, 163011,
  167323, 168069, 168164, 169777, 175639, 175643, 175648, 185935, 187510, 205692, 207884

By hand: 20 are plainly the city's or village's site ("City of Paris", "City Of Alcester",
`cityofprincetonwi.com`, `ci.oakland.ne.us`, "Village of Decatur", a village of Prairie du Sac
notice). 125129 Township of Clay City IL is on Clay City, **Indiana's** site. Uncertain: 185935
Quincy Township MI (`quincy-mi.org` is the Village of Quincy's site that lists the township's
address and phone) and 136741 Town of Fredonia WI (`fredoniawi.gov/1372/Portal-Page`, a 360-character
portal page that names neither).

The first draft of the rule flagged 71; the 48 it dropped were the townships' own sites (see
"a host label" and "its own word" above), all now covered by tests. After the independent
review tightened the rule (no passing mentions, address from the start of a label, "town" for
Minnesota townships), the pass gives the same 23.

## Settle check on the same pages

On the 1,000 pages with a body, `placeSiteMark` fires on none of the sites the verifier keeps, and
on 21 of the 23 it flags (Clay City and Fredonia have no city mark, so the script could still
settle those; the verifier then catches them).
