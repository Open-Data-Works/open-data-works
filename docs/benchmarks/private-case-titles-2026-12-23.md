# Titles of cases about private people: the class rule, 2026-12-23

Replaced the same day: hiding whole titles hid far too much public business, so `names-v4` masks
only names (`names-v4-2026-12-23.md`) and `core/src/case-screen.ts` is gone. Kept as the record.

Rules `names-v3` (`core/src/case-screen.ts`). Counts and item ids only; the sheets hold real names
and stay outside git.

## Why

The name rules (`names-v2`) mask a name they recognise. On dockets of cases about private people
nearly every title is a name, a home address or both, and an uncommon surname was missed. So the
unit is now the class of item, not the name:

- **Case**: the meeting's body or title is a case-hearing body, or the section or title has the form
  of a case. The whole title shows `[case title withheld]`, except an exact procedural title
  ("Approval of Minutes").
- **Applicant** (variances and permits, licences, claims, personnel, tax, animals, liens,
  foreclosures): withheld whole when the name rules masked anything, or when a capitalized word is
  left that is not an ordinary word, place, street or business. Otherwise shown.
- **Private**: a resident's own comment ("Hear from a citizen ..."), or a seat (appointment,
  resignation, vacancy, interview) on an opioid, addiction, mental health, disability, homelessness
  or reentry body, where the seat itself tells something about the person's health, housing or
  justice history. A vacancy or advertisement that names no one may show. The whole title shows
  `[title withheld: may name a private person]`. Items in a public comment section, and seats on
  other health boards, follow the applicant rule.
- **Other**: names masked as before. Phones, emails and vehicle plates are masked everywhere.

## Method

Public file of 2026-12-23, 467,857 items (built before that day's stopgap). A seeded draw
(seed 20261223) of 60 items per class, read by one reader as currently published. A leak: a private
person's name, or a phone, email, home address beside a name, or plate. Businesses, officials,
staff acting in their job and government appointees do not count. "Before" is the published title;
"after" is the same item under the new rule. Wilson 95% intervals.

| Class            | Items in file | Leaks before         | Leaks after        |
| ---------------- | ------------: | -------------------- | ------------------ |
| Case hearings    |         4,529 | 18/60, 30.0% (20–43) | 0/60 (0–6.0)       |
| Variance, permit |         8,817 | 10/60, 16.7% (9–28)  | 0/60 (0–6.0)       |
| Licence appeals  |         3,782 | 9/60, 15.0% (8–26)   | 0/60 (0–6.0)       |
| Claims           |         5,211 | 14/60, 23.3% (14–35) | 0/60 (0–6.0)       |
| Personnel        |         7,088 | 3/60, 5.0% (2–14)    | 0/60 (0–6.0)       |
| Tax appeals      |         5,443 | 5/60, 8.3% (4–18)    | 1/60, 1.7% (0–9)   |
| Animals          |         2,568 | 4/60, 6.7% (3–16)    | 0/60 (0–6.0)       |
| Liens            |         1,042 | 18/60, 30.0% (20–43) | 8/60, 13.3% (7–24) |
| Foreclosures     |           426 | 1/60, 1.7% (0–9)     | 0/60 (0–6.0)       |
| Everything else  |       430,556 | 1/60, 1.7% (0–9)     | 0/60 (0–6.0)       |

The nine leaks left (items 563097, 563897, 564133, 564129, 564127, 564080, 78393, 1057447 and 763831) shared two forms, "lien ... owned by" and planning files ("File Number: ..."). A rule was
added for them, so that sample no longer counts as blind. A second draw (seed 777123, none of the
first draw's items) under the final rule:

| Stratum                                    |   Items | Leaks after           |
| ------------------------------------------ | ------: | --------------------- |
| Liens, "owned by" and parcel-number titles |   1,778 | 0/60 (0–6.0)          |
| Applicant-class titles that still show     |  26,009 | 0/60 (0–6.0)          |
| Other titles with an unrecognised capital  | 180,689 | 1/120, 0.8% (0.1–4.6) |

The first stratum held 12 leaks before; all 12 are withheld. The one leak left is item 649645, a bare surname in an ordinary title.

An independent review then found forms the samples had not drawn (names after "c/o", two-letter
surnames, titles typed without capitals, a name before a civic word, more docket names). The rules
were tightened for them, which only withholds more: every item withheld in either draw still is, and
the counts above are from before that change.

## Residents' comments and health seats

Added the same day; they were live under a hand-made stopgap that this rule replaces. Read by one
reader among titles that still show:

- Appointment titles or sections beside a health or disability word: all 118 left were read, not
  sampled. The seats found (committees on drug abuse, accessibility and special needs, numbered
  consumer seats, an alliance) were added to the rule. One that names no one's health is left: a
  provider's seat on another board.
- Public comment sections and titles with an unrecognised capital: 1,192 still show; a first draw
  of 60 and a second of 60 (some items may be in both) held 0 leaks each (0–6.0).

`matter_type`, `matter_status` and `item_number` hold the platform's own lists and numbers (the most
and least common values were read), so they are published as they are.

- The stopgap's own groups, rebuilt on the file: all 157 "Hear from ..." titles are withheld. Of 32
  opioid appointment or application titles and 17 with "lived experience", 10 each still show; all
  20 were read and are grants, contracts or programs that name no private person.

- The 1,305 live titles of that stopgap (read from D1): 544 show, and the rest stay withheld. All
  136 shown ones with an unrecognised capital or a masked name were read, plus a seeded 60 of the
  rest: 0 private people (0/60, 0–6.0). They are budget bills, hearings and staff reports under
  sections that only mention public comment, instructions, vacancies and programs.

## People who apply for a board seat

People appointed to a public board may be named; people who only applied may not. Two draws:

- 60 appointment titles on boards in general (seed 20261225, of 11,818): 1 named people who only
  applied (item 823655), 1.7% (0.3–8.9). One more (1099793) gave an appointee's home address.
- 60 titles that speak of applicants, candidates or interviews for a seat (seed 20261227, of 483): 3
  still named one (905395, 742527, 819534), 5.0% (1.7–13.7).

Such titles now follow the applicant rule. After it, every title of this kind that still shows was
read, not sampled; the three more that named someone (557274, 557512, 659043) are now covered too.

## What it costs

48,269 titles (10.3%) are withheld under the final rule. In the first sample most withheld titles outside case
dockets were not leaks (for example 37 of 60 variance titles, 32 of 60 tax titles). That is the choice made: in doubt,
withhold.

## Not covered by a clear rule

- A bare surname in an ordinary title or a vendor's own form (item 649645). Needs a reader, not a
  rule.
- Employee awards and staff names in ordinary titles (items 670820, 880035, 778725) are left
  showing: public employees in their job.
- A street address alone in a planning title is left showing; it names the property, not a person.
- One reader, not two.
