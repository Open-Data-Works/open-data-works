# Who owns a water system: a better rule (paused, not built)

Paused on 2026-12-25 on the chief's word. It goes live in the same reload as the count for EPA rule 351,
if the principal approves that column. Nothing here has changed the published file.

## Why

The matcher in `core/src/epa-water.ts` reads the system's name only. In the blind check of 2026-12-25 the
right government, blanks included, was shown for 182 of 200 systems (91.0%), under the 95% bar: 17 blanks
belonged to a government, and one link was wrong (`docs/benchmarks/published-files-2026-12-25.md`).

## What EPA's file adds

EPA publishes a mailing address and an email for the contact. Two signals, each used only when it points
at exactly one government:

- **Email domain** equal to the host of that government's accepted website (the chief's rule). A shared
  domain proves nothing: a mail provider's, a management firm's, or a county's for a town's system.
- **Mailing address** (street or PO box, with ZIP) equal to the government's address in the Census list.

`owner_signals.py` measures them on 25,257 systems with a local or public-private owner. "Judged" are the
519 in `owner-labels.json`, where two blind readers agreed or a third settled it.

| Signal  | Same as our link | Another than our link | No link today | Judged, linked: right | Judged, unlinked: right |
| ------- | ---------------: | --------------------: | ------------: | --------------------: | ----------------------: |
| Address |            7,639 |                    54 |         1,492 |            205 of 206 |                22 of 27 |
| Email   |            4,094 |                    58 |         1,099 |            108 of 109 |                16 of 17 |

About 2,100 systems without a link have at least one signal, before the guards below.

## The rule to build

Owner type L or M only, as today. In this order:

1. **Separate body: no link**, whatever the signals say. The name matches an active special district of
   the state in the Census list, or carries a company or association word (INC, CORP, ASSN, WSC, COOP) or
   a word for a body of its own (RWD, MUD, SUD, PUD, PSD, JOINT). AUTHORITY, TRUST and PWA only when Census
   lists the body: Oklahoma's public works authorities are not listed, and Census counts such bodies as
   part of their city. `PA3480066` (Bath) loses its link here.
2. **The name names another government: the signals prove nothing.** Contacts often work for a
   neighbour, a county or a contractor. Of the 80 or so links where a signal points elsewhere, nearly all
   are right by name (Friendsville, Maryland, has its county's address). `X CO` and `X COUNTY` name a county.
3. **A twin of the same name:** the link moves when the name gives no type word and the signal points at the
   other government of that name. `MI0001795` moves from the township of Detour to De Tour Village. Not
   when the name says VILLAGE or TOWN, and look at each one: Ossining's town and village share an address.
4. **Otherwise the signal gives the link**, in the same state and in a county the system serves.

Each way of matching gets its own `match_method`, so it can be counted, audited or taken out.

## Known traps

- **Counties:** 146 systems with a signal fail the county test, among them Virginia's independent cities,
  Connecticut's towns (EPA uses the old counties, Census the planning regions) and towns in two counties.
  Most looked right in the lists read. The test needs an exception where the name and the signal agree.
- Website hosts under one `.gov` name (`main.x.gov`, mail at `y.x.gov`) are one government's. The same is
  not true of any other ending: a town with its pages at an internet provider would claim its customers.
- An older domain than the accepted website gives no signal. That is a blank, not an error.
- The Census special district list is a sheet of the stored workbook (snapshot 1), not a table in D1. The
  loader would read it, and the addresses, from the workbook.
- The rule was drawn up on the judged systems, so they cannot test it.

## Privacy

Only the domain and the address are compared, in memory. No contact's name, email or address is stored,
logged, printed or put into git, a test or the published file.

## Gate before the live change

A fresh seeded 200 from all systems, judged by the first and harder question (is the right government
shown, or rightly none), two blind readers without web access, 95%, leaving out every system judged before.
Then the live change, with the counts before and after.
