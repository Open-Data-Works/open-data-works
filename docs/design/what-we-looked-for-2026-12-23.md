# What we looked for: design (2026-12-23)

Status: **design only**. No public page before the principal's OK. Measurements:
[`../research/gaps-in-the-record/README.md`](../research/gaps-in-the-record/README.md).
Mockup: [`what-we-looked-for-2026-12-23.html`](what-we-looked-for-2026-12-23.html) (one file, real data,
reports are not sent).

## The problem

A town page says what we read, and from where. It does not help a resident who wonders why the
minutes of one meeting are nowhere to be found, or a reporter who wants to know what to ask. The
risk is that a page about missing things reads as an accusation, when often **we** looked in the
wrong place.

## Rules for the words

- Say what we found and where we looked: "We found no minutes on the portal for 2 of 21 regular
  meetings." Never "failed", "missing", "hidden", "late" or "refused".
- Every "not found" carries the date we last looked, a link to where we looked, ordinary reasons it
  happens, and a way to correct us.
- Things we did not find and facts we did find are never in the same card.
- No red or amber: tags use the neutral grey style. No totals per place, no score, no place list.
- Titles from the record are shown only as the site already screens them for private names.

## Titles (pick one)

| Title                           | For                                      | Against                                 |
| ------------------------------- | ---------------------------------------- | --------------------------------------- |
| **What we looked for** (chosen) | The subject is us and our search         | Less catchy                             |
| Gaps in the record              | Short, says what it is                   | Reads as the government's gap, not ours |
| Worth asking                    | Points at the use: a question to a clerk | Hints that something is wrong           |

## Two directions

**A. One section on the place page**, after the record sections and before Reports. Each finding is a
card: what we found, dates, where and when we looked, reasons, a question to copy, how common it is,
and "Point us to the right page".

**B. Notes inside the sections they concern.** Meetings gets "No minutes found for 2 of 21 regular
meetings"; nothing new on the page.

| Reader                   | A                                                  | B                                               |
| ------------------------ | -------------------------------------------------- | ----------------------------------------------- |
| Resident on a phone      | Has to find the section                            | Sees it next to the meetings                    |
| Reporter on deadline     | Everything in one place, with links and a question | Has to read every section                       |
| Town clerk               | Room for the reasons and the correction path       | A bare count with no context reads as a verdict |
| Tired reader, skims tags | Sees grey tags and "Found for 19 of 21"            | May take a short note for an error in the site  |

**Chosen: A**, plus one line from B: the Meetings section links to the section ("See what we looked
for in these meetings") without a count.

## What the walk-through changed

- Clerk: the tag says "Found for 19 of 21", not "2 not found". A "Do you work for this government?"
  card was added. It opens the same report form; no account.
- Reporter: the question to ask can be copied, and every row links to the agenda or official record.
- Resident: "sole source" is explained in the card, with why the law allows it.
- Tired reader: a finding that failed our check is not hinted at with a number, only "Not shown yet".
- Everyone: how common a finding is sits in the same card as the finding.

## What the place page shows

Only one finding passed its check, so only one is shown for real places. It is a fact in the record,
not a gap.

| Card                        | State                                             | Mockup                   |
| --------------------------- | ------------------------------------------------- | ------------------------ |
| Agenda items, "sole source" | N items, three shown, the rest on a tap           | Lisbon, De Land, El Paso |
| Agenda items, "sole source" | None of the N titles we read use the words        | Rolling Hills            |
| Agenda items, "sole source" | Not checked here: we read no agenda items         | words only, below        |
| Meetings and their minutes  | Not shown yet, why, and "Point us to the minutes" | all four places          |
| Minutes, with dates (later) | "Found for 12 of 14", dates, reasons, question    | "Invented gap card" tab  |

"Not checked here" reads: "We have not read the individual agenda items for this government, so we
can't say."

The invented card shows how a real gap would read **after** the minutes check passes. Its rules:
dates are listed only where at least 80% of regular meetings have minutes and a later meeting does
too; below that the card says "Tell us where" and lists nothing.

## National page

How common each finding is, by size and portal, for groups of 20 or more governments; what we checked
and how it held up, including what we chose not to show; and the correction path. **It lists no
places.** The only way to a place is the usual search.

## Correcting us

The existing Report sheet, with two labels changed for this entry: the link field first ("A link to
the right page"), and "There's more data here we could read" already chosen. It posts to `/v1/reports`
with `section: "meetings"`, so no new section, kind or column is needed. A report is reviewed like any
other; an accepted page is read, and the card changes on the next build.

## Dropped

- A count of findings on the place page's summary box or in search results: it becomes a score.
- "Compared with your neighbours": naming nearby places is a ranking.
- A national list or map of places: same reason.
- Comparing within a state: almost no state has 20 governments of one size on one portal. It can be
  added where a group reaches 20.
