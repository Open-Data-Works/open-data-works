# The .gov next to an older address (2026-12-24)

When is an accepted `.gov` the same government's current site, so that it should be the website we
show? Rule: `core/src/gov-switch.ts`. Nothing was switched.

**Result.** Of 417 pairs (an accepted `.gov` beside a website that is none), the rule would switch 76.
They are in `switches.md`. Of the 89 it chose when the blind check was drawn, two readers on different
models said "same site, at least as current" for all 89 (Wilson 95% interval from 95.9%), and
"no" for all 20 pairs the rule keeps, which were mixed in unmarked. There were fewer than 100 to
check, so all were. `blind-check.json` has ids and verdicts.

**What happened to the 89.** An independent review then asked for a fresh page of the old address too,
not only of the `.gov`. After that: 76 still pass; 2 are different sites today (the October copy hid
it); 4 could not be read again and stay; 7 old addresses now forward to their `.gov`, so the ordinary
check moved those websites by itself.

| The 401 pairs left                                         | Pairs |
| ---------------------------------------------------------- | ----- |
| Same site: would switch                                    | 76    |
| Different content: kept (bakerfl.gov among them)           | 181   |
| A page is missing or a wall: kept                          | 73    |
| The .gov page itself calls the old address its own: kept   | 49    |
| Not read since October: kept                               | 19    |
| The old address carries the government's name better: kept | 3     |

**Requests.** 232 single re-checks of addresses last read in October, through the normal route, of 400
allowed. 18 of those were not asked: the site had refused us before.

**Not covered.** Among the 181 are old sites a government has left for a redesigned `.gov`. The
readers named some of these in the 20 kept pairs. This rule cannot tell them from a second site, so
they stay. An old page that announces its successor would be the next thing to look at.
