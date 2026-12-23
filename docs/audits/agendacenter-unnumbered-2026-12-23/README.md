# AgendaCenter agendas: reading the unnumbered entries

> **Outcome: not merged.** The final rules (`2026-12-24.3`) accept 210 agendas against 197 on the five
> sets used to write them, and 110 against 110 on 565 links never used before (7 gained, 7 lost).
> See "The final version" at the end.

Counts and ids only (ruling `odw-no-private-names`); agendas, pages and reader sheets stayed outside git.
Follows `docs/audits/agendacenter-rules-2026-12-23/`. No AI reader, no spend, nothing loaded.

## What changed

The reader used to refuse a whole agenda when it saw an entry printed without a number. It now reads
three kinds, and still refuses the agenda unless every line around them is accounted for:

- known slots with no number ("Roll Call", "Public Comment", "Adjournment"), in printed order;
- bullets under a numbered group name with no numbered items ("5. Old Business"), with that section;
- a numbered group name with nothing under it, kept as an entry.

Unnumbered entries carry no item number and the ids `u1`, `u2`, ...

## Result

| Links                           | Before (`2026-12-23.2`) | Now      |
| ------------------------------- | ----------------------- | -------- |
| The four tuning sets, 889 links | 148 accepted            | 171      |
| New held-out set, 296 links     | 49 accepted (17%)       | 56 (19%) |

On the held-out set 9 agendas are new and 2 are now refused. So about one seventh more agendas, not a
large step.

The held-out set is 296 meeting sources no earlier set used, one agenda each, 2026 meetings, read from
the governments' sites politely. The rules were frozen (`2026-12-24.1`) before it was parsed.

| Check of `2026-12-24.1`                        | Result    | Wilson 95% |
| ---------------------------------------------- | --------- | ---------- |
| Items right (number, whole title, section)     | 99 of 100 | 94.6-99.8% |
| Every unnumbered entry in the 56 agendas       | 18 of 20  | 69.9-97.2% |
| Accepted agendas with no business entry missed | 55 of 56  | 90.6-99.7% |

- Two readers, blind to each other, on different models, one of them not the author's. They agreed on
  every item.
- Both readers found no agenda with a missed business entry. The author, reading the 9 newly accepted
  agendas, counts one (meeting 222195): the approval of minutes is a bullet under "Call to Order". The
  readers noted it as a bullet under a listed entry, which the rubric does not count.
- Bullets or lines under a listed entry are left out in 6 agendas (33 of them); a next meeting date in 6.
- The unnumbered group is small: 20 entries in all, and its interval is wide.

## Changed after the check: `2026-12-24.2`, the version after the check

The check's three wrong rows had simple causes in the section; two
more faults came from unit tests:

1. The agenda's own name over the list ("... COMMISSION MEETING AGENDA") was taken as a section.
2. An unnumbered entry indented under a numbered one did not get it as its section.
3. "CALL TO ORDER" printed right above the list became the section of every item (meeting 786612, 10
   items; not in the draw, so not in the rates above). `2026-12-23.2` has faults 1 and 3 too.
4. The title of a report bound behind the agenda could be read as an entry (seen in a test only).
5. Of two timed entries before the list, one could be read and the other dropped (a test only): now
   refused.

`.2` was not checked on new agendas. Its accepted agendas are the same as `.1`'s in all five sets (227),
and its readings differ in 6 of them, in sections only; the author read all 6 and each is now right. The
rates above are `.1`'s; they are not raised for the fixes.

All five sets are now used. Any later rule change needs a new version and a new set.

`verdicts.json` has every verdict by id.

## The final version, `2026-12-24.3`

Two independent review rounds of `.2` and its successor found layouts where an entry was dropped, cut or
put under the wrong section with no doubt raised, and one pattern that could hang on a long line. None was
in the 56 agendas of the blind check. The rules were narrowed until every one of those layouts is refused
or read right (each is a test), then frozen and run on a new draw: 565 links, one agenda per meeting
source, no source in any earlier set.

| Set                     | Accepted by `2026-12-23.2` | Accepted by `.3` |
| ----------------------- | -------------------------- | ---------------- |
| Five sets the rules saw | 197                        | 210              |
| 565 new links           | 110                        | 110              |

With no gain, the blind reading was not done, so `.3` has no measured accuracy and must not be published.
The section fault it shares with `2026-12-23.2` was fixed on its own in `2026-12-24.1`.
