# Meetings credited to the right government

Follows `docs/audits/new-meetings-check-2026-12-22`. Counts and ids only (ruling
`odw-no-private-names`). Nothing was written to production.

## What was wrong

`refreshMeetingSources` recorded a portal as `shared` (hidden) only when a second government claimed it.
A wrong **sole** claimant was `active`, and one hidden by hand went back to `active` on the next full pass.

## The rule (`core/src/meeting-ownership.ts`)

A sole claimant is held as `shared` when:

- `subpage_of_other` (AgendaCenter): its website is a page on a host whose homepage is another active
  government's website. A path alone is not enough: `lampasas.org/1/Home` is a homepage.
- `tenant_other` (CivicClerk, Legistar, eScribe): the tenant, less state and government words, **is**
  another active government's name in the state (`leecofl` → Lee, county), and is not the claimant's name
  or a short form of it. A tenant that says county is never a short form of a city's name.

The evidence is judged again on every pass that reads the location, full or `since`. So a hold needs no
stored flag, and it ends when the evidence does. No migration.

## Dry run over all sources

The old and the new code each ran two full passes over a local copy of production, taken at about 03:37Z:
3,202 sources, their 3,342 confirmed platform locations, and 38,736 governments with their websites.

| Code | Sources changed by a full pass                  | Second pass |
| ---- | ----------------------------------------------- | ----------: |
| Old  | 2: 19564 and 35531 go from `shared` to `active` |           0 |
| New  | 0                                               |           0 |

**The rule newly holds no source.** It holds the two already hidden by hand:

| Source | Claimant | Portal's owner | Reason             | Meetings | Right?                                                                                    |
| -----: | -------: | -------------: | ------------------ | -------: | ----------------------------------------------------------------------------------------- |
|  19564 |   161548 |         193143 | `tenant_other`     |       72 | Yes. The claimant also has its own Legistar                                               |
|  35531 |   168136 |         167369 | `subpage_of_other` |      120 | Yes. 11 are the claimant's; the rest are the county's, a soil district's and other towns' |

That is 2 of 2, far too few rows to put a rate on. Three further tests, on the tenant rule:

- **Known non-owners.** 18 other vendor claims were already `shared` because several governments name the
  portal. The rule names the owner for 11 of the 12 that are not the owner. It misses one, an Arkansas city
  on a Texas city's tenant, because it looks only in the claimant's state. It holds none of the 6 owners.
  Judged by name.
- **Wrong pairs on purpose.** Each of the 815 live vendor tenants was given to a random other government of
  its state (seed 20261222): 766 (94%) were caught. The rest have coded or shortened tenants.
- **Towns on their county's portal,** the likeliest real error. Each of the 188 live county tenants was given
  to every town and city of that county: 1,983 of 2,249 (88%) were caught.

**One correction made during the dry run.** A first version of the tenant rule would have held source 1307
(55 meetings), a city whose tenant is the short form of its name and also a neighbouring city's full name.
The neighbour posts its agendas on its own site, so the portal is the claimant's. Short forms of the
claimant's own name are now never evidence. The rule was therefore tuned on this same list, and its zero
false holds is not an independent score.

**Limits.** A wrong sole claimant still loads when the tenant is coded or shortened, when it fits a same-named
city, town or township (`townofavon` for the City of Avon), when it has no type word and is also the
claimant's own name (`fresno` for the county), or when the portal is another state's government's. If the
rule wrongly holds a source there is no per-source override: the fix is the rule, or the website or location
it read. Both refresh scripts now print every hold, so a wrong one is seen.

## One source per AgendaCenter site

A location that spells the host the other way (`www.` or bare) now updates the government's oldest source
for that site. Stored tenants are not rewritten: doing so would have made a second source for every site
stored under `www.`. If the oldest spelling ever stops answering, the source reads `failing` and needs a hand.

**Proposed merge of the three duplicates.** Keep the older row, hide the newer, delete nothing:

|  Keep |  Hide |  Meetings | Same event in both |
| ----: | ----: | --------: | -----------------: |
|   737 | 22297 |   64 / 68 |                 64 |
| 22123 | 22511 | 101 / 101 |                101 |
| 22171 | 22597 |   48 / 48 |                 48 |

None of the six has agenda items. After this change is deployed:

1. Reload 737 (last read 2026-12-09): 22297 has 4 meetings it lacks.
2. `UPDATE meeting_sources SET status = 'shared' WHERE id IN (22297, 22511, 22597);`

The refresh never writes to the newer rows, so they stay hidden (tested). Until step 2 is done they also
miss any hold: if the older row became `shared`, the newer would stay public.

## Design: portals that hold several governments' meetings (not built)

**Assign by body, not by source.** `meetings.government_id` already exists per meeting, but the public
gates read the source's status, so the owner has to be decided before a source can be shown.

1. A code-owned map per shared portal: `(source, body) → government id | none`. Filled by a rule and
   confirmed by a person. The rule: a body that spells out one government of the county by type and name
   ("Village of Quincy Council", "Dassel Township Board") is that government's. A generic body ("Plan
   Commission") goes to the site's homepage government only if no other government on the host has a body
   of that kind; otherwise `none`. Joint bodies are `none`.
2. A meeting mapped to `none` is stored and not shown. Unmapped bodies count as `none`.
3. The loader writes `government_id` from the map. Each government's page shows its own meetings, with the
   portal as the source.

| Source | Meetings | What the bodies say                                                               |
| -----: | -------: | --------------------------------------------------------------------------------- |
|  35531 |      120 | Claimant 11; two other townships 16; a city 7; soil district 12; county boards 74 |
|  22289 |       69 | Village by name 35; town by name 3; joint 3; generic 28, which need a person      |
|   2119 |       38 | Village 21; township 12; joint planning 3; other 2                                |

This needs a migration for the map if people are to edit it (**ask first**); a file in code would do for a
few portals.

**School bodies.** The sources added since 2026-12-21T08:00Z hold 2,027 meetings, in 65 sources, whose body name mentions a
school, education or one regional district's initials. Most are the town's own committees, which should stay.
At the 10 sources the last audit listed, about 200 meetings belong to a separate or regional district or
school, judged by name (74 of them one district's, at 22160). At least 100 more sit at 8 other sources
(22530, 25854, 22658, 22589, 19579, 22609, 22229, 32286). School districts are not general-purpose
governments, so they have no page here: map these bodies to `none`. Match on "regional", "district", "union",
"vocational" and known initials, then have a person confirm each body, not each meeting.

**Giving three governments their portals.** All through a confirmed location, never by editing a source:

- **Lee County FL (193143).** Reject location 128729, the wrong claim (`essentials-requeue.mjs --reject`).
  Record `https://leecofl.portal.civicclerk.com/` for the county with `essentials-research.mjs record`,
  verify, then refresh with `since`. With the wrong claim gone the county is the only claimant and loads.
  Order matters: with both claims confirmed, the portal is `shared` for both. The county's website now
  redirects to a new host that answers 403 to us, so the evidence must come from elsewhere, not from
  working around the wall. Layer 1 should also look at the new host.
- **Meeker County MN (167369).** Its confirmed location is on its old host (`offSite`). Record the
  AgendaCenter on its current host, which answers. The township's claim is a real page for the township, so
  it should not be rejected, and the portal would stay `shared`. It needs the change below, then the body map.
- **Village of Fredonia WI (136568).** It has no meetings location. Record the site's AgendaCenter **only once
  the body map exists**: a second claim hides all 69 meetings, the town's too.

**The change that unlocks most of this:** stop counting a held claim as a claim, so the owner alone is
`active`. It would also bring back owners hidden today only because their towns' pages sit on their site. It is
left out because it publishes new meetings, and those portals can hold the towns' own boards (as 35531 does).
Do it with the body map, after a hand check.

## Run card and what to mechanize next

2 holds and 1 false hold judged by hand; 0 reader agents for the data, 1 review agent for the code. Production reads were indexed queries
of at most about 95,000 rows.

- Turn the replay (old and new code over a copy of the sources) into a script, so any change to the refresh
  shows which sources it flips before it is deployed.
- Add a `dry_run` to `POST /admin/meetings/sources/refresh` that returns `holds` and writes nothing.
- Report body names that spell another government of the state after each source's first load.
