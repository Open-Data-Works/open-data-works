// The public findings (/findings): answered questions, each with its numbers, coverage, caveats,
// hand check and the exact SQL. One registry renders the page; a later round adds entries here,
// never HTML (.claude/rules/golden-path.md). Source of the first round: Desk drafts/odw-findings-1.
//
// Wording rules (Desk, 2026-12-18): never overclaim; say "in the governments we index" wherever
// the coverage says so; "had an item on" a moratorium, never "adopted"; counts only, no private
// individuals or officials named (Desk ruling odw-no-private-names). Naming governments is fine.

import { wilson } from "./trust.js";

/** The floor a finding must clear to be published (the same 90% the draft used as "ready"). */
export const FINDING_MIN_SAMPLE = 30;
export const FINDING_MIN_AGREEMENT = 0.9;

export interface FindingSample {
  /** The seed of the seeded order (ORDER BY ((<id>*1103515245 + <seed>) % 2147483647)). */
  seed: number;
  /** Rows judged against the source. */
  n: number;
  /** Rows where the source agreed. */
  agree: number;
  /** Wilson 95% interval of agree/n, as percentages with one decimal (trust.ts `wilson`). */
  wilson95: [number, number];
  /** How the sample was drawn and judged, and what was not counted. */
  method: string;
}

export interface FindingTable {
  caption: string;
  columns: string[];
  rows: string[][];
}

export interface Finding {
  id: string;
  question: string;
  /** One sentence. */
  answer: string;
  /** The day the data was read (YYYY-MM-DD). */
  readAt: string;
  /** The span the numbers cover, when it is not "as of readAt". */
  period?: string;
  /** Who is in the number and who is not, said plainly. */
  coverage: string;
  caveats: string[];
  keyNumbers: { label: string; value: string }[];
  tables?: FindingTable[];
  sample: FindingSample;
  /** A second, narrower hand check, when the finding makes a second claim. */
  secondSample?: FindingSample & { what: string };
  /** The exact SQL, run read-only on our database (table names are internal). */
  sql: string;
  /** How to check it from the public files. */
  reproduce: { summary: string; steps: string[] };
}

export const FINDINGS: readonly Finding[] = [
  {
    id: "f1-unanimous",
    question: "How often are local roll-call votes unanimous?",
    answer:
      "In 2026, 92.7% of the recorded roll calls in the 373 local governments we index had no member voting no; about 1 in 14 drew any dissent.",
    readAt: "2026-12-18",
    period: "Meetings 2026-01-01 to 2026-12-15.",
    coverage:
      "373 of 38,603 active general-purpose governments (1%): those on Legistar or CivicClerk with 2026 votes loaded. Their summed population is 51.0M, but counties and cities inside them overlap, so do not read it as residents covered. This is not a random sample of U.S. governments: large places and Legistar users are over-represented.",
    caveats: [
      "A roll call is one motion with at least one yes or no vote. Consent votes inherited by many items are counted once (Legistar by source item; CivicClerk by meeting, motion and tally). Per item instead of per roll call the rate is 95.2% (144,387 items).",
      "The check confirms our copy matches the platform's record, not that the clerk recorded every vote (some clerks enter voice votes as all-yes).",
      "Only Legistar and CivicClerk publish the per-member votes we load; governments on eScribe and AgendaCenter are not in this number.",
      "The SQL below has no date bound; on the read date no votes dated after 2026-12-15 were loaded, so it gives the 2026 figure, but a later re-run will include later meetings.",
      "Absent, abstain and recused votes are ignored: a 4-0 vote with 1 absent counts as unanimous.",
      "Legistar is 73% of roll calls, and governments of 250k+ are 42% of them (36,508), mostly Legistar counties and big cities.",
    ],
    keyNumbers: [
      { label: "Roll calls", value: "87,576" },
      { label: "With no member voting no", value: "81,216 (92.7%)" },
      { label: "Governments", value: "373" },
      { label: "Legistar", value: "139 governments, 64,300 roll calls, 93.5% unanimous" },
      { label: "CivicClerk", value: "234 governments, 23,276 roll calls, 90.5% unanimous" },
    ],
    tables: [
      {
        caption: "Share of roll calls with no member voting no, by government type",
        columns: ["Type", "Unanimous"],
        rows: [
          ["County", "93.7%"],
          ["Municipality", "91.8%"],
          ["Township", "96.6%"],
        ],
      },
      {
        caption: "By population",
        columns: ["Population", "Unanimous"],
        rows: [
          ["Under 10k", "93.1%"],
          ["10k to 50k", "91.6%"],
          ["50k to 250k", "90.8%"],
          ["250k and over", "94.8%"],
        ],
      },
    ],
    sample: {
      seed: 20261218,
      n: 38,
      agree: 38,
      wilson95: [90.8, 100],
      method:
        "40 distinct roll calls; for each, the official platform record (Legistar /eventitems/{id}/votes, CivicClerk /v1/Meetings/{id}) was fetched again live on 2026-12-18 and the yes and no counts compared. 2 Legistar records (City of Columbia, MO) answered 403, a wall, and were not retried or counted, so 38 were judged. Seeded order: ORDER BY ((<id>*1103515245 + <seed>) % 2147483647), first n rows; fetched with projects/gap-map/scripts/check-fetch.mjs (robots.txt read first, honest User-Agent).",
    },
    sql: `WITH m AS (SELECT ai.platform, ai.government_id, ai.meeting_id, v.agenda_item_id, v.motion_seq, COALESCE(MAX(v.source_vendor_item_id), ai.vendor_item_id) src, MAX(v.motion) motion, SUM(v.vote='yes') y, SUM(v.vote='no') n, SUM(v.vote NOT IN ('yes','no')) o FROM agenda_item_votes v JOIN agenda_items ai ON ai.id=v.agenda_item_id WHERE ai.superseded_at IS NULL AND (v.attribution IS NULL OR v.attribution!='misattributed') GROUP BY v.agenda_item_id, v.motion_seq HAVING y+n>0),
d AS (SELECT platform, government_id, MAX(n) n FROM m GROUP BY platform, meeting_id, CASE WHEN platform='legistar' THEN src||'#'||motion_seq ELSE COALESCE(motion,'')||'#'||y||'/'||n||'/'||o END)
SELECT d.platform, CASE WHEN g.population>=250000 THEN '1: 250k+' WHEN g.population>=50000 THEN '2: 50k-250k' WHEN g.population>=10000 THEN '3: 10k-50k' ELSE '4: <10k' END band, g.gov_type, COUNT(DISTINCT d.government_id) govs, COUNT(*) rollcalls, SUM(n=0) unanimous FROM d JOIN governments g ON g.id=d.government_id GROUP BY 1,2,3 ORDER BY 1,2,3`,
    reproduce: {
      summary:
        "The votes are in the public Meetings files. The public files hold only rows that pass their publication gates, and the main one is a check of each CivicClerk meeting's items against its agenda PDF: a meeting whose check is not a match is withheld, which is a sizeable share of CivicClerk votes. A count from the public files will therefore be smaller and can differ from this one. They also leave out the platform's internal item ids that this count uses to count a consent vote shared by many items once.",
      steps: [
        "Download odw-meetings-csv.zip (or the Parquet twin) from /data/latest/ and open odw-votes.csv, odw-agenda-items.csv and odw-meetings.csv.",
        "Keep votes with vote = yes or no, on meetings dated in 2026.",
        "Group by meeting_id, item_id and motion_seq and count those with no vote = no. This gives a per-item figure (the 95.2% variant in the caveats), not the per-roll-call 92.7%, because the public file cannot tell which items share one consent vote.",
      ],
    },
  },
  {
    id: "f2-datacenters",
    question:
      "How many local governments had data-center items on their agendas in 2026, and how many had an item on a moratorium?",
    answer:
      "217 of the 566 governments whose 2026 agendas we index (38%) had at least one data-center item; 88 of them had an item on a data-center moratorium.",
    readAt: "2026-12-18",
    period: "Meetings 2026-01-05 to 2026-12-16. No 2025 agendas are loaded.",
    coverage:
      "566 governments with 2026 agendas loaded from Legistar, CivicClerk and eScribe (1.5% of 38,603), summed population 67.0M with county and city overlap. Skewed to larger places and to these three platforms. It says nothing about the other 98.5%.",
    caveats: [
      "Title keyword match only ('data center', 'data centre', 'datacenter'). About 5% of matches are IT server rooms or vendors with Data Center in their name. Items that never say 'data center' (code names, 'hyperscale', 'AI computing facility') are missed.",
      "The SQL below counts items on meetings dated 2025-01-01 or later with no upper bound; none of the matching items were dated after 2026 on the read date. The 566 indexed governments are those with any agenda item loaded, not only 2026 agendas.",
      "Counts items, not decisions: the same ordinance appears at committee, first reading and second reading.",
      "An item on a moratorium is not a moratorium in force: an item can be a first reading, an extension, a related resolution or a proposal that failed. Of the 88, 40 had a moratorium item recorded as passed. Outcomes also lag: 5 of 15 Legistar items in the moratorium sample show 'Pass' on the platform but no outcome in our copy yet.",
      "For governments that adopted or extended a moratorium, use the research pilot instead: 48 governments, read item by item (docs/research/datacenter-pilot). This finding is a keyword count over the live index, so it is broader (more items) and less exact than the pilot.",
    ],
    keyNumbers: [
      { label: "Governments indexed (2026)", value: "566" },
      { label: "With at least one data-center item", value: "217 (38%)" },
      { label: "Data-center items", value: "1,129" },
      { label: "Governments with an item on a moratorium", value: "88" },
      { label: "Moratorium items", value: "304" },
      { label: "Of those 88, with a moratorium item recorded as passed", value: "40" },
    ],
    sample: {
      seed: 20261218,
      n: 40,
      agree: 38,
      wilson95: [83.5, 98.6],
      method:
        "40 items. Each was found in the live platform record with the same title (Legistar events/{id}/eventitems, CivicClerk Meetings/{id}, eScribe meeting page): 40 of 40. Agree means the item is also about data-center development or policy. The 2 misses: a courthouse and 911 server-room UPS replacement, and a contract with a firm named 'The Data Center, LLC'. Seeded order: ORDER BY ((<id>*1103515245 + <seed>) % 2147483647), first n rows; fetched with projects/gap-map/scripts/check-fetch.mjs (robots.txt read first, honest User-Agent).",
    },
    secondSample: {
      what: "Moratorium items only",
      seed: 20261219,
      n: 34,
      agree: 34,
      wilson95: [89.8, 100],
      method:
        "34 moratorium items, found in the platform record with the same title and about a data-center moratorium.",
    },
    sql: `WITH dc AS (SELECT ai.id, ai.government_id, ai.title, ai.outcome FROM agenda_items ai JOIN meetings mt ON mt.id=ai.meeting_id WHERE ai.superseded_at IS NULL AND (lower(ai.title) LIKE '%data center%' OR lower(ai.title) LIKE '%data centre%' OR lower(ai.title) LIKE '%datacenter%') AND mt.meeting_date >= '2025-01-01')
SELECT COUNT(*) items, COUNT(DISTINCT government_id) govs, SUM(lower(title) LIKE '%moratori%') mor_items, COUNT(DISTINCT CASE WHEN lower(title) LIKE '%moratori%' THEN government_id END) mor_govs, COUNT(DISTINCT CASE WHEN lower(title) LIKE '%moratori%' AND outcome='passed' THEN government_id END) mor_passed_govs, (SELECT COUNT(DISTINCT government_id) FROM agenda_items WHERE superseded_at IS NULL) indexed_govs FROM dc`,
    reproduce: {
      summary:
        "Agenda item titles are in the public Meetings files. The public file holds only rows that pass its publication gates: CivicClerk items in meetings whose agenda-PDF check is not a match are withheld, so a count from it will be smaller (up to about 15% of these data-center items are in such meetings) and can differ from this one.",
      steps: [
        "Download odw-meetings-csv.zip from /data/latest/ and open odw-agenda-items.csv and odw-meetings.csv.",
        "Join items to meetings on meeting_id and keep meetings dated in 2026.",
        "Keep items whose lower-cased title contains 'data center', 'data centre' or 'datacenter'. Count distinct government_id, and those whose title also contains 'moratori'.",
      ],
    },
  },
  {
    id: "f3-no-website",
    question: "How many people live where the local government has no official website?",
    answer:
      "1,151 cities, towns and villages with 624,608 residents have no official website of their own that we could find or confirm, checked against state directories and research; so do 4,377 townships.",
    readAt: "2026-12-18",
    coverage:
      "All 38,603 active counties, municipalities and townships in the Census of Governments were considered. This counts only those confirmed to have no site. Population is from the Census record.",
    caveats: [
      "Township populations as the Census publishes them include residents of cities inside the township in some states (for example Jeffersonville Township, Indiana, 61,924, contains the city). So the township figure (7.2M) is not additive with the municipal figure; quote the municipal 624,608 as the clean number.",
      "'No official website' means none found by our sources and checks; a Facebook page does not count. Sites appear and lapse.",
      "Another 3,119 municipalities (987,957 residents) have no site found but are not confirmed, so the true number is likely higher than 1,151.",
    ],
    keyNumbers: [
      {
        label: "Municipalities confirmed without a website",
        value: "1,151 of 19,445 (5.9%), 624,608 residents",
      },
      {
        label: "Townships confirmed without a website",
        value:
          "4,377 of 16,127 (27%); 7,209,404 residents as the Census publishes them (see caveat)",
      },
      {
        label: "Counties confirmed without a website",
        value: "12 (613,519 residents; counties and towns overlap, so not used)",
      },
      {
        label: "Municipalities with no site found, not confirmed",
        value: "3,119, 987,957 residents",
      },
    ],
    sample: {
      seed: 20261218,
      n: 34,
      agree: 34,
      wilson95: [89.8, 100],
      method:
        "34 municipalities and townships with status confirmed_none, drawn from all such; each searched on the web for a site run by or for that government (2026-12-18). 31 were clear; 3 unsure ones were resolved by fetching the candidate address: one belongs to Carrollton Township, MI (the wrong place), two do not answer. A stricter reading counts 2 more as misses (32 of 34, 94.1%, interval 80.9 to 98.4): Mead Township, OH and the Village of Niantic, IL had a site in the past that no longer answers, so no working site today. Seeded order: ORDER BY ((<id>*1103515245 + <seed>) % 2147483647), first n rows; fetched with projects/gap-map/scripts/check-fetch.mjs (robots.txt read first, honest User-Agent).",
    },
    sql: `SELECT g.gov_type, w.status, COUNT(*) govs, SUM(g.population) pop FROM governments g JOIN government_websites w ON w.government_id=g.id WHERE g.is_active=1 GROUP BY 1,2 ORDER BY 1,2`,
    reproduce: {
      summary:
        "This one reproduces exactly from the public directory file, which has every government as a row.",
      steps: [
        "Download odw-directory-csv.zip from /data/latest/ and open odw-governments.csv.",
        "Keep rows with is_active = 1 and website_status = confirmed_none.",
        "Group by gov_type; count rows and sum population. For the not-yet-confirmed municipalities, add website_status = none_found and unresolved (together 3,119 municipalities).",
      ],
    },
  },
  {
    id: "f4-essentials",
    question:
      "Of the governments with a website, where can a resident find each civic essential, by size?",
    answer:
      "Of the governments with a found website that we crawled, meetings are the easiest civic essential to locate (78%), against 44% for the budget and 39% for public records, and small places trail on every one.",
    readAt: "2026-12-18",
    coverage:
      "25,497 governments with a found official website (66% of 38,603); 22,853 crawled successfully. Governments without a website are outside this finding. Percentages are of the sites crawled successfully (ok or partial).",
    caveats: [
      "'Not located' is not 'not published': the crawler may miss a link, a PDF, a vendor portal or a county page that serves the town.",
      "2,644 found sites (10%) are not crawled or are blocked, more among the largest (55 of 343), so the largest places are under-counted here.",
      "Elections are often a county job; a town linking to the county counts as located.",
    ],
    keyNumbers: [
      { label: "Governments with a found website", value: "25,497" },
      { label: "Crawled successfully", value: "22,853" },
      { label: "Meetings located", value: "78%" },
      { label: "Budget located", value: "44%" },
      { label: "Public records located", value: "39%" },
    ],
    tables: [
      {
        caption: "Share of crawled sites where each essential was located, by population",
        columns: [
          "Population (sites)",
          "Meetings",
          "Notices",
          "Ordinances",
          "Elections",
          "Permits",
          "Budget",
          "Records",
        ],
        rows: [
          ["All crawled", "78%", "63%", "67%", "60%", "60%", "44%", "39%"],
          ["250k and over (288)", "89%", "67%", "73%", "74%", "80%", "75%", "85%"],
          ["50k to 250k (1,373)", "90%", "71%", "73%", "76%", "74%", "69%", "76%"],
          ["10k to 50k (4,265)", "86%", "76%", "76%", "73%", "75%", "67%", "64%"],
          ["2.5k to 10k (5,615)", "83%", "69%", "73%", "63%", "70%", "51%", "44%"],
          ["Under 2.5k (11,312)", "70%", "53%", "59%", "52%", "48%", "29%", "21%"],
        ],
      },
    ],
    sample: {
      seed: 20261218,
      n: 31,
      agree: 30,
      wilson95: [83.8, 99.4],
      method:
        "36 confirmed locations drawn by location id; each page fetched again on 2026-12-18 and read (title, heading, text). Agree means the page serves that category. 31 were judged: 4 code-library pages (amlegal, municode, ecode360) answered 403, a wall, and 1 site did not answer, so those 5 were not counted. The one miss: a budget 'location' that is a single hearing notice. Seeded order: ORDER BY ((<id>*1103515245 + <seed>) % 2147483647), first n rows; fetched with projects/gap-map/scripts/check-fetch.mjs (robots.txt read first, honest User-Agent).",
    },
    sql: `WITH sites AS (SELECT g.id, COALESCE(g.population,0) pop, w.candidate_id, CASE WHEN g.population>=250000 THEN '1: 250k+' WHEN g.population>=50000 THEN '2: 50k-250k' WHEN g.population>=10000 THEN '3: 10k-50k' WHEN g.population>=2500 THEN '4: 2.5k-10k' ELSE '5: <2.5k' END band FROM governments g JOIN government_websites w ON w.government_id=g.id WHERE g.is_active=1 AND w.status='found'),
cr AS (SELECT DISTINCT s.id FROM sites s JOIN essential_crawls c ON c.government_id=s.id AND c.website_candidate_id=s.candidate_id WHERE c.site_access IN ('ok','partial')),
e AS (SELECT s.id, s.band, SUM(e.category='meetings' AND e.status='found') m, SUM(e.category='budget_finance' AND e.status='found') b, SUM(e.category='ordinances_code' AND e.status='found') o, SUM(e.category='elections' AND e.status='found') el, SUM(e.category='permits_licensing' AND e.status='found') p, SUM(e.category='public_records' AND e.status='found') r, SUM(e.category='notices_news' AND e.status='found') nn FROM sites s JOIN cr ON cr.id=s.id LEFT JOIN government_essentials e ON e.government_id=s.id AND e.website_candidate_id=s.candidate_id GROUP BY s.id)
SELECT band, (SELECT COUNT(*) FROM sites x WHERE x.band=e.band) sites, COUNT(*) crawled, SUM(m>0) meetings, SUM(b>0) budget, SUM(o>0) ordinances, SUM(el>0) elections, SUM(p>0) permits, SUM(r>0) records, SUM(nn>0) notices FROM e GROUP BY band ORDER BY band`,
    reproduce: {
      summary:
        "The public directory file has each government's website status and the status of every essential. It does not say which sites were crawled successfully, so its denominator (all governments with a found website, 25,497) is larger than this finding's (22,853) and its percentages come out lower.",
      steps: [
        "Download odw-directory-csv.zip from /data/latest/ and open odw-governments.csv.",
        "Keep rows with is_active = 1 and website_status = found; band them by population (250k, 50k, 10k, 2.5k).",
        "For each essential, count rows where its status column (meetings_status, budget_finance_status, and so on) is found, and divide by the rows in the band.",
      ],
    },
  },
];

/** Missing or weak parts of a finding that would stop it being published; empty when it passes. */
export function findingProblems(f: Finding): string[] {
  const problems: string[] = [];
  const text = (name: string, v: string) => {
    if (!v || !v.trim()) problems.push(`${name} is empty`);
  };
  text("id", f.id);
  text("question", f.question);
  text("answer", f.answer);
  text("coverage", f.coverage);
  text("sql", f.sql);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.readAt)) problems.push("readAt is not YYYY-MM-DD");
  if (f.caveats.length === 0 || f.caveats.some((c) => !c.trim())) problems.push("no caveats");
  if (f.keyNumbers.length === 0) problems.push("no key numbers");
  if (f.reproduce.steps.length === 0 || !f.reproduce.summary.trim())
    problems.push("no way to reproduce");
  for (const [name, s] of [
    ["sample", f.sample],
    ...(f.secondSample ? ([["secondSample", f.secondSample]] as const) : []),
  ] as const) {
    if (!Number.isInteger(s.seed)) problems.push(`${name}.seed is not an integer`);
    if (s.n < FINDING_MIN_SAMPLE) problems.push(`${name}.n is below ${FINDING_MIN_SAMPLE}`);
    if (s.agree > s.n || s.agree < 0) problems.push(`${name}.agree is outside 0..n`);
    if (s.agree / s.n < FINDING_MIN_AGREEMENT)
      problems.push(`${name} agreement is below ${FINDING_MIN_AGREEMENT * 100}%`);
    const w = wilson(s.agree, s.n);
    if (!w || w.low !== s.wilson95[0] || w.high !== s.wilson95[1])
      problems.push(`${name}.wilson95 is not the Wilson interval of agree/n`);
    text(`${name}.method`, s.method);
  }
  return problems;
}
