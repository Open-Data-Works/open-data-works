# Links the 2026-12-24 re-crawl added: the check, and four new rules

Counts and location ids only. Page text stays outside git.

## The check: 48 of 59 right

539 websites on template sites were crawled again; 314 new links passed the automatic check. A seeded
draw of 60 (seed 20261224) was read blind by two readers on different models, with a third reading for
3 rows. **48 of the 59 readable links serve their category: 81.4%, 95% interval about 70 to 89%, below
the 95% bar.** Rows: `directory-essentials-recrawl-2026-12-24.json`.

| What was wrong with the 11       | Location ids                                |
| -------------------------------- | ------------------------------------------- |
| One kind of permit only          | 131276, 130556, 129949, 131175 (borderline) |
| One topic's ordinance only       | 131313, 131249                              |
| One part of the category only    | 129472, 129264                              |
| Empty page                       | 129542                                      |
| Committee page without documents | 130554                                      |
| One meeting of another body      | 131572                                      |

Ten were rejected the same day (`handcheck-recrawl-2026-12-24`); 131175 stands.

## Four rules for the kinds a rule can catch

A burning or stormwater permit counts as one kind of permit (`single_permit`); one topic's ordinance is
`ordinances_one_topic`; a Revize page whose main block is empty is `placeholder_page`; a budget
committee's page is not counted as linking the budget because its own folder says "budget". They catch 5
of the 11 (131276, 130556, 131249, 129542, 130554). The others need a reader: their title and heading
name the category itself.

## What the rules would change among links already confirmed

Replayed on stored pages, read-only, no site asked. Nothing already confirmed changes until it is
sent back for a new check.

| Pages replayed                                                | Confirmed by the rules before | Newly rejected                    |
| ------------------------------------------------------------- | ----------------------------- | --------------------------------- |
| Candidates by the words in address or label: permits          | 104                           | 84                                |
| Candidates: ordinances                                        | 342                           | 146                               |
| Candidates: budget committees                                 | 153                           | 1                                 |
| One in ten pages of the sites that use Revize-style addresses | 571                           | 1 (an empty page)                 |
| Random sample of confirmed links, all categories              | 3,775                         | 9, all among the candidates above |

So about 231 of roughly 92,000 confirmed links, and perhaps 10 empty pages more (1 in the one-in-ten draw). The random sample found none outside the candidates; it
is about 4% of the links, so up to roughly 75 more could have been missed. The replay did not have
each link's label or host, and opened no page in a browser as the live check does for some budget pages.

**A blind look at 40** of the 241 the first version of the rules rejected (seed 2026122402: 25
ordinances, 14 permits, 1 budget), mixed with 20 pages it kept: neither reader called any of the 40
right. One reader judged 38 wrong and 2 borderline, the other 39 wrong and 1 unreadable. Of the 20 kept
pages both called the same 6 right, so the readers did not simply refuse everything; most of the other
kept pages are narrow too and still pass. A code review then found lists and place names the first
version would have refused ("Dog, Noise and Blight Ordinances", "Lone Tree Ordinances", "Building and
Burning Permits"; none on a stored page). The final rules keep those, and still reject 39 of the 40.

Tried and dropped: ignoring sign-in links on every budget page (it lost a right page, Stannard Township
MI's annual budgets), and steering the crawl away from burning permits (it broke the hand-checked
pilot's floor).
