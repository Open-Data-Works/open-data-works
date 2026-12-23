// Fact finder for the daily "fact from the data" short video (Desk task odw-daily-fact-video).
// Read-only: fixed queries over the shaped src_* tables and agenda_items propose candidate
// facts; guards drop anything that looks like a unit error, a stale or imputed figure, a small
// denominator or a private person's name; every fact carries its SQL and the source snapshots
// (source_snapshots rows: upstream URL + raw file in R2) it came from. A fact with no registered
// source is rejected. Nothing here writes, posts or publishes; scripts/fact-video.mjs renders the
// facts into review videos and a human hand-checks each one against its source.
import { isD1Overloaded } from "./d1-overload.js";
import { outcomeReading } from "./agenda-outcome.js";
import type { OutcomeReading } from "./agenda-outcome.js";
import { DIRECTORY_POPULATION_YEAR, directoryPopulationYear } from "./directory-population.js";
import { LEAD_ACTION_LEVEL_MG_L } from "./epa-water.js";
import { isPartyMeeting, partyMeetingName } from "./case-screen.js";
import { publicTitleSql } from "./public-title.js";

export const FACT_KINDS = [
  "finance_debt_per_resident",
  "employment_per_resident",
  "permits_most_homes",
  "water_health_violation_share",
  "water_lead_above_action_level",
  "opioid_paid_national",
  "opioid_paid_state",
  "agenda_keyword",
  // Place-specific kinds (task odw-fact-video-variety): a surprise about one real place.
  "agenda_odd_item",
  "agenda_recurring_item",
  "agenda_only_one",
  "agenda_close_vote",
  "agenda_unanimous_vote",
  "small_town_debt_per_resident",
  "small_town_employees_per_resident",
  "town_vs_town_debt",
  "town_vs_town_employees",
  "water_small_town_violations",
] as const;
export type FactKind = (typeof FACT_KINDS)[number];

export function isFactKind(value: string): value is FactKind {
  return (FACT_KINDS as readonly string[]).includes(value);
}

/** Why a candidate row did not become a fact. */
export const FACT_REJECT_REASONS = [
  "small_denominator", // too few residents, systems or places for a rate to mean anything
  "imputed", // Census filled the figure in; not the government's own report
  "unit_error", // a value no real measurement produces (EPA lead in the wrong unit)
  "stale", // a measurement too old (or dated after the snapshot) to describe today
  "personal_info", // an agenda title naming or locating a private individual
  "no_source", // the snapshot behind the row is not registered in source_snapshots
  "too_few_places", // a cross-place total seen in fewer places than the minimum
  "named_thing", // the odd term is only part of a name: a street, a team, a business
] as const;
export type FactRejectReason = (typeof FACT_REJECT_REASONS)[number];

export interface FactRejection {
  kind: FactKind;
  key: string;
  reason: FactRejectReason;
  detail: string;
}

/** Thresholds the guards apply; findFacts takes overrides for tests and dry runs. */
export interface FactThresholds {
  financePopulation: number;
  employmentPopulation: number;
  leadSystemPopulation: number;
  waterStateSystems: number;
  agendaGovernments: number;
  /** Small-town outliers: places with at least this many residents (no tiny denominators)... */
  smallTownMinPopulation: number;
  /** ...and fewer than this many. */
  smallTownMaxPopulation: number;
  /** Town-vs-town contrasts: both places in this population range... */
  contrastMinPopulation: number;
  contrastMaxPopulation: number;
  /** ...and the larger at most this many times the smaller (the same size, in words). */
  contrastPopulationRatio: number;
  /** An agenda term counts as odd when at most this many governments have it. */
  oddItemMaxGovernments: number;
  /** A term comes back when one government has it on at least this many meetings. */
  recurringMinMeetings: number;
  /** A roll call is reported only with at least this many yes and no votes in all. */
  closeVoteMinVoters: number;
  unanimousMinVoters: number;
  /** "Only one in Florida" needs at least this many of the state's governments read. */
  onlyOneMinStateGovernments: number;
  /** Small water systems: serving at least this many people. */
  waterSmallSystemMinServed: number;
  /** A finance figure more than this many times (or under 1/this of) the last survey's is held. */
  maxSurveyJump: number;
}
export const DEFAULT_FACT_THRESHOLDS: FactThresholds = {
  financePopulation: 25_000,
  employmentPopulation: 50_000,
  leadSystemPopulation: 10_000,
  waterStateSystems: 200,
  agendaGovernments: 3,
  smallTownMinPopulation: 2_500,
  smallTownMaxPopulation: 25_000,
  contrastMinPopulation: 5_000,
  contrastMaxPopulation: 250_000,
  contrastPopulationRatio: 1.15,
  oddItemMaxGovernments: 12,
  recurringMinMeetings: 3,
  closeVoteMinVoters: 3,
  unanimousMinVoters: 5,
  waterSmallSystemMinServed: 1_000,
  maxSurveyJump: 2,
  onlyOneMinStateGovernments: 10,
};

/** A place this big is a "big city" for the novelty rule (at most 1 video in 5). */
export const BIG_CITY_POPULATION = 250_000;

/**
 * What a fact looks like, for the novelty rule: never the same shape twice in a row. "ranking" is
 * the leader of a big table (the v1 videos); the rest are about one place or one item.
 */
export const FACT_SHAPES = [
  "ranking", // the top places of a table
  "total", // a national total
  "outlier", // one small place far from the rest, per resident
  "single_item", // one specific agenda item
  "recurring", // one item that keeps coming back at one place
  "only_one", // the only government that...
  "vote", // a roll call: split or unanimous
  "contrast", // this town vs that town
] as const;
export type FactShape = (typeof FACT_SHAPES)[number];

/** How many ranked places a superlative query proposes (each its own fact) and charts. */
export const FACT_RANKS = 3;
export const FACT_CHART_BARS = 5;

/**
 * A 90th-percentile lead result above 0.1 mg/L (100 ppb, nearly 7x the action level) in a
 * system serving thousands is almost always a value entered in the wrong unit (ug/L as mg/L):
 * EPA's file has 0.47 and 1.2 for systems with no such crisis on record. Dropped, never shown.
 */
export const LEAD_90TH_MAX_PLAUSIBLE_MG_L = 0.1;
export const LEAD_SAMPLE_MAX_AGE_YEARS = 5;

/** Shown on the last frame until the dataset has a public home. */
export const DATASET_LINK_PLACEHOLDER = "[dataset link]";

// ---------------------------------------------------------------- guards

/** Census finance amounts are published in thousands of dollars. */
export function censusThousandsToDollars(thousands: number): number {
  return thousands * 1000;
}

export function isLeadUnitError(mgL: number): boolean {
  return mgL > LEAD_90TH_MAX_PLAUSIBLE_MG_L;
}

/**
 * True when a lead sample period ended within LEAD_SAMPLE_MAX_AGE_YEARS of `asOf` and no later
 * than the end of asOf's year (EPA dates a running monitoring period by its Dec 31 end).
 */
export function isRecentLeadSample(date: string | null, asOf: string): boolean {
  if (date === null || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const [floor, ceiling] = leadSampleWindow(asOf);
  return date >= floor && date <= ceiling;
}

/** [earliest, latest] sample-period end dates (YYYY-MM-DD) counted as recent on `asOf`. */
export function leadSampleWindow(asOf: string): [string, string] {
  const day = asOf.slice(0, 10);
  const year = Number(day.slice(0, 4));
  return [`${year - LEAD_SAMPLE_MAX_AGE_YEARS}${day.slice(4)}`, `${year}-12-31`];
}

const EMAIL = /[\w.+-]+@[\w-]+\.[\w.]+/g;
const PHONE = /\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]\d{4}\b/g;
const SURNAME_FIRST = /\b[A-Z][A-Z'-]{2,}, [A-Z][A-Z]+(?: [A-Z][A-Z]+)*(?: & [A-Z][A-Z]+)?\s*[:,]/;
const STREET_SUFFIX =
  "St|Street|Ave|Avenue|Rd|Road|Dr|Drive|Ct|Court|Ln|Lane|Blvd|Boulevard|Way|Hwy|Highway|Pl|Place|Cir|Circle|Ter|Terrace|Pkwy|Parkway";
const PERSONAL_INFO_PATTERNS: [string, RegExp][] = [
  // The name screen masked or withheld something (public-title.ts).
  ["name_screen", /\[(?:[a-z ]+ withheld(?:: [a-z ]+)?|title under review)\]/],
  ["email", /[\w.+-]+@[\w-]+\.[\w.]+/],
  ["phone", /\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]\d{4}\b/],
  [
    "applicant_label",
    /\b(?:applicants?|owners?|petitioners?|appellants?|consultant|project manager|case manager|requested by|submitted by|presented by|hosted by|agent|presenters?|representatives?|speakers?)\s*:/i,
  ],
  ["honorific", /\b(?:Mr|Mrs|Ms|Dr|Miss)\.?\s+[A-Z]/],
  ["name_pair", /\b[A-Z][a-z]+ (?:&|and) [A-Z][a-z]+ [A-Z][a-z]+/],
  ["surname_first", SURNAME_FIRST],
  ["trailing_name", /[–—-]\s*[A-Z][a-z]+ [A-Z][a-z'-]+\s*\.?\s*$/],
  ["representing", /\b[A-Z][a-z]+ [A-Z][a-z]+, (?:representing|on behalf of|agent for)\b/],
  [
    "presented_by",
    /\b(?:presented|hosted|requested|submitted|sponsored) by [A-Z][a-z]+ [A-Z][a-z]+/,
  ],
  ["trust_or_estate", /\b(?:living trust|family trust|revocable trust|estate of|trust dated)\b/i],
  ["claim_or_case", /\b(?:claims? (?:of|by)|vs?\.|versus)\s/i],
  [
    "street_address",
    new RegExp(
      `\\b\\d{1,6}\\s+(?:[NSEW]\\.?\\s+)?(?:[A-Za-z]+\\s+){1,3}(?:${STREET_SUFFIX})\\b`,
      "i",
    ),
  ],
  ["zoning_case_name", /\b[A-Z]{2,}-\d{2}-\d+\b.*?[–—-]\s*[A-Z][a-z]+\s*:/],
  ["in_memory", /\b(?:in memory of|memorial for|condolences|passed away|obituary)\b/i],
];
export const PERSONAL_INFO_KINDS = [
  ...PERSONAL_INFO_PATTERNS.map(([k]) => k),
  "possible_name",
  "from_person",
];

/**
 * Words common in agenda titles. Two capitalized words in a row (Title Case or ALL CAPS) where
 * neither is one of these, nor a state or month name, read as a possible person's name ("John
 * Smith", "JOHN SMITH", "Charles P."). This fails closed: an unknown place or company name also
 * hides the example, which costs only the example, never the count.
 */
const CIVIC_WORDS = new Set(
  `a an the of and or for to in on at by with from as into per via its it is be not no new old
  city county town township village borough parish state federal national regional municipal
  board council commission committee department office authority district agency bureau
  public works water sewer stormwater utility utilities park parks recreation trail trails
  pickleball tennis basketball court courts field fields pool center centre community library
  pilot program programs memorial informational information update updates report reports
  opioid opioids settlement settlements spending spend funds fund funding grant grants abatement
  plan plans budget fiscal year years annual quarterly monthly resolution resolutions ordinance
  ordinances approval approve approving approved request requests discussion discuss
  consideration consider action possible hearing hearings notice contract contracts agreement
  agreements amendment amendments bid bids award purchase project projects phase street streets
  road roads avenue drive lane boulevard highway bridge police fire emergency services service
  management development planning zoning variance variances permit permits use conditional
  special site review appeal appeals minutes regular meeting meetings session executive closed
  consent calendar item items business unfinished presentation presentations proclamation
  recognition chicken chickens coop coops goat goats grazing initiative backyard livestock animal
  animals data drone drones fireworks lighting lights led renovation resurfacing improvements
  improvement facility facilities construction design engineering professional authorization
  authorize authorizing school schools association health human safety transportation
  infrastructure capital general membership tax taxes sales property assessment housing
  affordable economic downtown main north south east west upper lower lake river creek hill
  valley spring springs memorandum understanding interlocal participation release form
  litigation advisory mayor manager administrator clerk attorney treasurer chair chairperson
  sheriff youth wellness feasibility study tournament championship championships world pro
  llc inc company companies corporation subject proposed final first second third reading
  public-private partnership agenda staff accept acceptance receive expenditure expenditures
  allocation allocations account accounts transfer transfers revenue revenues certification
  noise lighting equipment vehicle vehicles fleet software technology system systems code codes
  chapter section title article policy policies procedure procedures rules rule fee fees rates
  rate utility ordinance's town's city's county's program's
  gas powered electric leaf blower blowers submarine zipline zip line playground amenity
  reinstallation installation repealing repeal permitting prohibiting prohibit ban regulating
  regulation regulations keeping rooster roosters bee bees beekeeping honeybee honeybees peacock
  peacocks peafowl alpaca alpacas llama llamas feral cat cats coyote coyotes alligator alligators
  zombie zombies dinosaur dinosaurs haunted house disc golf poet laureate ice cream golf cart carts
  squirrel squirrels pigeon pigeons duck ducks bison mermaid mermaids pirate pirates eclipse escape
  room rooms hot dog dogs cornhole time capsule tournament festival race run event events`
    .split(/\s+/)
    .filter(Boolean),
);

export function isKnownWord(word: string): boolean {
  const w = word
    .toLowerCase()
    .replace(/[.,;:()"']+$/g, "")
    .replace(/^[("']+/g, "");
  if (CIVIC_WORDS.has(w) || MONTHS.some((m) => m.toLowerCase() === w)) return true;
  return Object.values(US_STATE_TILES).some((t) => t.name.toLowerCase().split(" ").includes(w));
}

/**
 * "Communication from Maddie regarding Ice Cream" (2026-12 live run): one capitalized word that is
 * not a civic word right after "from" is a sender's first name. Fails closed, as hasPossibleName.
 */
function hasSenderName(title: string): boolean {
  const re = /\b(?:from|by)\s+([A-Z][a-z'-]+)\b/g;
  for (const m of title.matchAll(re)) {
    if (!isKnownWord(m[1] ?? "")) return true;
  }
  return false;
}

/** Two capitalized words in a row, neither a known word: a possible person's name. */
function hasPossibleName(title: string): boolean {
  const words = title.split(/[\s/–—-]+/).filter(Boolean);
  const capital = (w: string) => /^[("']?[A-Z][A-Za-z'.]*[,.;:)]?$/.test(w);
  for (let i = 0; i + 1 < words.length; i++) {
    const a = words[i] ?? "";
    const b = words[i + 1] ?? "";
    if (capital(a) && capital(b) && !isKnownWord(a) && !isKnownWord(b)) return true;
  }
  return false;
}

/**
 * What in an agenda title looks like it names, reaches or locates a private individual. Errs on
 * the side of flagging: a flagged title is simply not shown (the count it belongs to still is).
 */
export function personalInfoReasons(title: string): string[] {
  const reasons = PERSONAL_INFO_PATTERNS.filter(([, re]) => re.test(title)).map(([k]) => k);
  if (hasPossibleName(title)) reasons.push("possible_name");
  if (hasSenderName(title)) reasons.push("from_person");
  return reasons;
}

/**
 * Strips applicant, owner and staff-contact labels with their values, e-mail addresses, phone
 * numbers and a leading "SURNAME, FIRST & FIRST:" respondent. Callers still check the result
 * with personalInfoReasons before showing it: scrubbing alone is not proof of no names.
 */
export function scrubAgendaTitle(title: string): string {
  return title
    .replace(
      /\b(?:Applicants?|Owners?|Petitioners?|Appellants?|Consultant|Project Manager|Case Manager|Agent|Contact|Presenters?|Representatives?|Speakers?)\s*:\s*.*?(?=\s+[A-Z][A-Za-z]+(?: [A-Z][A-Za-z]+)?\s*:|$)/g,
      "",
    )
    .replace(EMAIL, "")
    .replace(PHONE, "")
    .replace(new RegExp(`^\\s*${SURNAME_FIRST.source.slice(2)}\\s*`), "")
    .replace(/\(\s*\)/g, "")
    .replace(/\s{2,}/g, " ")
    .replace(/^[\s,;:–—-]+|[\s,;:–—-]+$/g, "")
    .trim();
}

// ---------------------------------------------------------------- words and numbers

const SMALL_WORDS = new Set(["of", "and", "the", "at", "in", "for", "on", "de", "la", "del"]);
/** Kept in capitals in a title-cased name ("CITY OF WASHINGTON DC" -> "City of Washington DC"). */
const KEEP_UPPER = new Set(["dc", "pws", "usa"]);

/** "CITY AND COUNTY OF SAN FRANCISCO" -> "City and County of San Francisco"; mixed case kept. */
export function displayGovName(name: string): string {
  if (/[a-z]/.test(name)) return name;
  return name
    .toLowerCase()
    .split(" ")
    .map((word, i) =>
      i > 0 && SMALL_WORDS.has(word)
        ? word
        : KEEP_UPPER.has(word)
          ? word.toUpperCase()
          : word.replace(/(^|[-'(])([a-z])/g, (_m, p: string, c: string) => p + c.toUpperCase()),
    )
    .join(" ");
}

const oneDecimal = (n: number) => n.toFixed(1).replace(/\.0$/, "");

/** Money for the voice track: "25.8 billion dollars", "380 thousand dollars". */
export function spokenMoney(dollars: number): string {
  const d = Math.abs(dollars);
  if (d >= 1e9) return `${oneDecimal(dollars / 1e9)} billion dollars`;
  if (d >= 1e6) return `${oneDecimal(dollars / 1e6)} million dollars`;
  if (d >= 1e5) return `${Math.round(dollars / 1e3)} thousand dollars`;
  return `${count(Math.round(dollars))} dollars`;
}

/** Money for the screen: "$25.8 billion", "$31,668". */
export function displayMoney(dollars: number): string {
  const d = Math.abs(dollars);
  if (d >= 1e9) return `$${(dollars / 1e9).toFixed(1)} billion`;
  if (d >= 1e6) return `$${(dollars / 1e6).toFixed(1)} million`;
  return `$${count(Math.round(dollars))}`;
}

export function count(n: number): string {
  return n.toLocaleString("en-US");
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
/** "2026-09-01" -> "September 1, 2026". */
export function dateWords(date: string): string {
  const [y, m, d] = date.slice(0, 10).split("-").map(Number);
  return `${MONTHS[(m ?? 1) - 1]} ${d}, ${y}`;
}

const RANK_WORDS = ["the highest", "the second highest", "the third highest"];

export function narrationWordCount(fact: Pick<Fact, "narration">): number {
  return fact.narration.join(" ").split(/\s+/).filter(Boolean).length;
}

// ---------------------------------------------------------------- states

/**
 * USPS code -> name and position on a 12 x 8 tile-grid map of the U.S. (one square per state),
 * the "simple map" the video draws. Territories have no tile.
 */
export const US_STATE_TILES: Record<string, { name: string; col: number; row: number }> = {
  AK: { name: "Alaska", col: 0, row: 0 },
  ME: { name: "Maine", col: 11, row: 0 },
  WI: { name: "Wisconsin", col: 6, row: 1 },
  VT: { name: "Vermont", col: 10, row: 1 },
  NH: { name: "New Hampshire", col: 11, row: 1 },
  WA: { name: "Washington", col: 1, row: 2 },
  ID: { name: "Idaho", col: 2, row: 2 },
  MT: { name: "Montana", col: 3, row: 2 },
  ND: { name: "North Dakota", col: 4, row: 2 },
  MN: { name: "Minnesota", col: 5, row: 2 },
  IL: { name: "Illinois", col: 6, row: 2 },
  MI: { name: "Michigan", col: 7, row: 2 },
  NY: { name: "New York", col: 9, row: 2 },
  MA: { name: "Massachusetts", col: 10, row: 2 },
  OR: { name: "Oregon", col: 1, row: 3 },
  NV: { name: "Nevada", col: 2, row: 3 },
  WY: { name: "Wyoming", col: 3, row: 3 },
  SD: { name: "South Dakota", col: 4, row: 3 },
  IA: { name: "Iowa", col: 5, row: 3 },
  IN: { name: "Indiana", col: 6, row: 3 },
  OH: { name: "Ohio", col: 7, row: 3 },
  PA: { name: "Pennsylvania", col: 8, row: 3 },
  NJ: { name: "New Jersey", col: 9, row: 3 },
  CT: { name: "Connecticut", col: 10, row: 3 },
  RI: { name: "Rhode Island", col: 11, row: 3 },
  CA: { name: "California", col: 1, row: 4 },
  UT: { name: "Utah", col: 2, row: 4 },
  CO: { name: "Colorado", col: 3, row: 4 },
  NE: { name: "Nebraska", col: 4, row: 4 },
  MO: { name: "Missouri", col: 5, row: 4 },
  KY: { name: "Kentucky", col: 6, row: 4 },
  WV: { name: "West Virginia", col: 7, row: 4 },
  VA: { name: "Virginia", col: 8, row: 4 },
  MD: { name: "Maryland", col: 9, row: 4 },
  DE: { name: "Delaware", col: 10, row: 4 },
  AZ: { name: "Arizona", col: 2, row: 5 },
  NM: { name: "New Mexico", col: 3, row: 5 },
  KS: { name: "Kansas", col: 4, row: 5 },
  AR: { name: "Arkansas", col: 5, row: 5 },
  TN: { name: "Tennessee", col: 6, row: 5 },
  NC: { name: "North Carolina", col: 7, row: 5 },
  SC: { name: "South Carolina", col: 8, row: 5 },
  DC: { name: "the District of Columbia", col: 9, row: 5 },
  OK: { name: "Oklahoma", col: 4, row: 6 },
  LA: { name: "Louisiana", col: 5, row: 6 },
  MS: { name: "Mississippi", col: 6, row: 6 },
  AL: { name: "Alabama", col: 7, row: 6 },
  GA: { name: "Georgia", col: 8, row: 6 },
  HI: { name: "Hawaii", col: 0, row: 7 },
  TX: { name: "Texas", col: 4, row: 7 },
  FL: { name: "Florida", col: 9, row: 7 },
};

/** The 50 states and DC as a SQL list (territories and EPA regions excluded). */
const STATE_CODES_SQL = Object.keys(US_STATE_TILES)
  .map((c) => `'${c}'`)
  .join(", ");

export function stateName(code: string): string {
  return US_STATE_TILES[code]?.name ?? code;
}

const STATE_BY_NAME = new Map(
  Object.entries(US_STATE_TILES).map(([code, t]) => [
    t.name.replace(/^the /, "").toLowerCase(),
    code,
  ]),
);
export function stateCodeFromName(name: string): string | null {
  return STATE_BY_NAME.get(name.trim().toLowerCase()) ?? null;
}

// ---------------------------------------------------------------- facts

export interface FactSource {
  snapshot_id: number;
  source: string;
  source_url: string;
  r2_key: string;
  fetched_at: string;
}

export interface FactBar {
  label: string;
  value: number;
  display: string;
  highlight: boolean;
}

export interface Fact {
  id: string; // `${kind}:${key}`
  kind: FactKind;
  key: string;
  subject: string;
  state: string | null; // USPS code when the fact is about one state's place
  value: number;
  unit: string;
  headline: string; // the big line on screen
  narration: string[]; // sentences: the voice track and the captions
  bars: FactBar[];
  bars_title: string;
  map_states: string[]; // USPS codes lit on the tile map
  caveat: string;
  source_label: string; // publisher and dataset, in words
  source_line: string; // "Source: ..." as shown on screen
  dataset_link: string;
  sql: string;
  params: (string | number)[];
  snapshot_ids: number[];
  sources: FactSource[];
  /** The novelty rule's inputs (fact-novelty.ts); see KIND_PROFILES. */
  shape: FactShape;
  table: string; // the main table the fact reads
  population: number | null; // the largest place the fact names; null for a state or the nation
  surprise: number; // 0-1: how unexpected
  specificity: number; // 0-1: one named place and item = 1, the nation = 0.2
  place_ids: string[]; // governments.id of every place the fact names (none for a state)
  /** What a person must explain before this fact is used: the daily pick skips a held fact. */
  hold?: string | undefined;
}

/** Per kind: its shape, table and base scores. A query may raise surprise per fact. */
export const KIND_PROFILES: Record<
  FactKind,
  { shape: FactShape; table: string; surprise: number; specificity: number }
> = {
  finance_debt_per_resident: {
    shape: "ranking",
    table: "src_census_finance",
    surprise: 0.3,
    specificity: 0.6,
  },
  employment_per_resident: {
    shape: "ranking",
    table: "src_census_employment",
    surprise: 0.3,
    specificity: 0.6,
  },
  permits_most_homes: {
    shape: "ranking",
    table: "src_census_bps",
    surprise: 0.2,
    specificity: 0.6,
  },
  water_health_violation_share: {
    shape: "ranking",
    table: "src_epa_water_systems",
    surprise: 0.3,
    specificity: 0.4,
  },
  water_lead_above_action_level: {
    shape: "ranking",
    table: "src_epa_water_systems",
    surprise: 0.4,
    specificity: 0.7,
  },
  opioid_paid_national: {
    shape: "total",
    table: "src_opioid_state_payments",
    surprise: 0.2,
    specificity: 0.2,
  },
  opioid_paid_state: {
    shape: "ranking",
    table: "src_opioid_state_payments",
    surprise: 0.2,
    specificity: 0.4,
  },
  agenda_keyword: { shape: "total", table: "agenda_items", surprise: 0.4, specificity: 0.3 },
  agenda_odd_item: { shape: "single_item", table: "agenda_items", surprise: 0.8, specificity: 1 },
  agenda_recurring_item: {
    shape: "recurring",
    table: "agenda_items",
    surprise: 0.7,
    specificity: 1,
  },
  agenda_only_one: { shape: "only_one", table: "agenda_items", surprise: 0.9, specificity: 1 },
  agenda_close_vote: { shape: "vote", table: "agenda_items", surprise: 0.8, specificity: 1 },
  agenda_unanimous_vote: { shape: "vote", table: "agenda_items", surprise: 0.6, specificity: 1 },
  small_town_debt_per_resident: {
    shape: "outlier",
    table: "src_census_finance",
    surprise: 0.8,
    specificity: 0.9,
  },
  small_town_employees_per_resident: {
    shape: "outlier",
    table: "src_census_employment",
    surprise: 0.8,
    specificity: 0.9,
  },
  town_vs_town_debt: {
    shape: "contrast",
    table: "src_census_finance",
    surprise: 0.7,
    specificity: 0.9,
  },
  town_vs_town_employees: {
    shape: "contrast",
    table: "src_census_employment",
    surprise: 0.6,
    specificity: 0.9,
  },
  water_small_town_violations: {
    shape: "outlier",
    table: "src_epa_water_systems",
    surprise: 0.7,
    specificity: 0.9,
  },
};

type Draft = Omit<
  Fact,
  | "id"
  | "sql"
  | "params"
  | "sources"
  | "source_line"
  | "dataset_link"
  | "shape"
  | "table"
  | "population"
  | "surprise"
  | "specificity"
  | "place_ids"
> & {
  /** The parameters this fact's query ran with, when they differ per fact (agenda keywords). */
  params?: (string | number)[];
  /** The largest place named; defaults to null (a state or the nation). */
  population?: number | null;
  /** Overrides the kind's base surprise (0-1), e.g. by how rare an agenda term is. */
  surprise?: number;
  /** governments.id of the places named; defaults to none. */
  place_ids?: string[];
};
type Row = Record<string, unknown>;

interface BuildContext {
  asOf: string;
  t: FactThresholds;
  /** Queries several kinds share (the odd-agenda pass) run once per findFacts call. */
  cache: Map<string, Promise<unknown>>;
}
interface QueryResult {
  drafts: Draft[];
  rejected: FactRejection[];
  params: (string | number)[];
}
export interface FactQuery {
  /** The SQL as run (parameters as ?n); cited on every fact it produces. */
  sql: string;
  run(db: FactDb, ctx: BuildContext): Promise<QueryResult>;
}

const num = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0));
const nullable = (v: unknown) => (v === null || v === undefined ? null : str(v));
const str = (v: unknown): string =>
  typeof v === "string" ? v : typeof v === "number" ? String(v) : "";

/** Each statement is followed by a rest this many times as long as it took: at most a quarter busy. */
export const FACT_REST_FACTOR = 3;

/** D1 is overloaded, or cut a statement short for its cost: more statements only hurt the site. */
const isStrained = (err: unknown, message: string): boolean =>
  isD1Overloaded(err) || /time limit|time-?out|timed out|was reset/i.test(message);

/**
 * The only way the fact queries reach D1, which the public site shares: one statement at a time,
 * each after a rest measured by the one before it, and none at all once D1 is strained.
 */
export interface FactDb {
  all(sql: string, params: (string | number)[]): Promise<Row[]>;
  /** Whether D1 said it is strained: nothing more is asked then. */
  stopped(): boolean;
}

function pacedDb(d1: D1Database, sleep: (ms: number) => Promise<void>): FactDb {
  let rest = 0;
  let stopped = false;
  return {
    stopped: () => stopped,
    async all(sql, params) {
      if (stopped) throw new Error(NOT_RUN);
      if (rest > 0) await sleep(rest);
      const started = Date.now();
      try {
        const res = await d1
          .prepare(sql)
          .bind(...params)
          .all<Row>();
        return res.results;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (isStrained(err, message)) stopped = true;
        throw err;
      } finally {
        rest = (Date.now() - started) * FACT_REST_FACTOR;
      }
    },
  };
}
/** The error of a kind left alone because D1 was strained before its turn. */
export const NOT_RUN = "not run: the database was overloaded or out of time";

/** Ids of agenda_items one statement reads: about 0.2 s of work for the longest term list. */
export const AGENDA_SCAN_IDS = 50_000;

/** The newest agenda item's id, read once per findFacts call: where every agenda scan ends. */
function lastAgendaItem(db: FactDb, ctx: BuildContext): Promise<number> {
  const cached = ctx.cache.get("last_agenda_item") as Promise<number> | undefined;
  if (cached) return cached;
  const p = db.all("SELECT MAX(id) AS id FROM agenda_items", []).then((r) => num(r[0]?.["id"]));
  ctx.cache.set("last_agenda_item", p);
  // One failed read is not every agenda kind's failure: the next kind asks again.
  p.catch(() => ctx.cache.delete("last_agenda_item"));
  return p;
}

/**
 * Runs a scan whose last two parameters bound the agenda item ids (`> ?` and `<= ?`), in steps of
 * AGENDA_SCAN_IDS. `params` are those of the same statement over all of it at once, as cited.
 */
async function scanAgenda(
  db: FactDb,
  ctx: BuildContext,
  sql: string,
  params: (string | number)[],
): Promise<{ rows: Row[]; params: (string | number)[] }> {
  const last = await lastAgendaItem(db, ctx);
  const rows: Row[] = [];
  for (let from = 0; from < last; from += AGENDA_SCAN_IDS)
    rows.push(...(await db.all(sql, [...params, from, Math.min(from + AGENDA_SCAN_IDS, last)])));
  return { rows, params: [...params, 0, last] };
}

/** Bars for the top rows of a ranked query, highlighting one. */
function rankBars(
  rows: Row[],
  label: (r: Row) => string,
  value: (r: Row) => number,
  display: (v: number) => string,
  highlight: number,
): FactBar[] {
  return rows.slice(0, FACT_CHART_BARS).map((r, i) => {
    const v = value(r);
    return { label: label(r), value: v, display: display(v), highlight: i === highlight };
  });
}

/** Turns the top FACT_RANKS rows of a ranked query into facts, rejecting rows a guard fails. */
function ranked(
  kind: FactKind,
  rows: Row[],
  guard: (r: Row) => [FactRejectReason, string] | null,
  make: (r: Row, rank: number, kept: Row[]) => Draft,
): { drafts: Draft[]; rejected: FactRejection[] } {
  const rejected: FactRejection[] = [];
  const kept: Row[] = [];
  for (const r of rows) {
    const bad = guard(r);
    if (bad) rejected.push({ kind, key: str(r["key"]), reason: bad[0], detail: bad[1] });
    else kept.push(r);
  }
  return {
    drafts: kept.slice(0, FACT_RANKS).map((r, i) => make(r, i, kept)),
    rejected,
  };
}

/**
 * The newest snapshot of a table whose load finished (loads are resumable and set row_count only
 * at the end): a load still running would rank a subset of the rows.
 * Exported for data-wonder.ts, which reads the same snapshots.
 */
export const latestSnapshotSql = (table: string) =>
  `(SELECT MAX(id) FROM source_snapshots WHERE row_count IS NOT NULL
     AND id IN (SELECT DISTINCT snapshot_id FROM ${table}))`;
const latest = latestSnapshotSql;

export const REPORTED_EMPLOYMENT_FLAGS = "'C', 'K', 'R', 'T', 'U', 'V', 'Z'";

/** The same government's debt in the survey before this one, and that survey's year. */
const priorDebt = (col: string) =>
  `(SELECT p.${col} FROM src_census_finance p WHERE p.government_id = f.government_id
     AND p.data_year < f.data_year ORDER BY p.data_year DESC, p.snapshot_id DESC LIMIT 1)`;
const PRIOR_DEBT_SQL = `${priorDebt("long_term_debt_outstanding")} AS prior_debt_thousands,
  ${priorDebt("data_year")} AS prior_year`;

/**
 * Why a debt figure needs a person first, or undefined: it moved more than `limit` times since the
 * last survey (bonds issued for a company, a changed report, an error), or there is no earlier
 * figure to compare. A stored 0 means "not listed" (census-finance.ts), so it is no figure.
 */
function debtHold(r: Row, limit: number): string | undefined {
  const [now, before] = [num(r["debt_thousands"]), num(r["prior_debt_thousands"])];
  const name = placeName(str(r["name"]), str(r["state"])).name;
  if (!(before > 0)) return `${name}: no debt figure in an earlier survey to compare with`;
  const times = now / before;
  if (times <= limit && times >= 1 / limit) return undefined;
  return `${name}: debt is ${times.toFixed(2)} times the ${str(r["prior_year"])} survey's figure; explain the change first`;
}

const FINANCE_SQL = `SELECT f.snapshot_id, g.id AS key, g.name, g.state, g.population,
  f.long_term_debt_outstanding AS debt_thousands, ${PRIOR_DEBT_SQL}, f.imputed, f.reported_item_count, f.data_year,
  COUNT(*) OVER () AS peer_count
FROM src_census_finance f JOIN governments g ON g.id = f.government_id
WHERE f.snapshot_id = ${latest("src_census_finance")}
  AND f.imputed = 0 AND f.reported_item_count > 0
  AND f.long_term_debt_outstanding IS NOT NULL AND g.population >= ?1
ORDER BY f.long_term_debt_outstanding * 1.0 / g.population DESC
LIMIT 10`;

const EMPLOYMENT_SQL = `SELECT e.snapshot_id, g.id AS key, g.name, g.state, g.population,
  e.ft_employees, e.ft_employees_flag, COUNT(*) OVER () AS peer_count
FROM src_census_employment e JOIN governments g ON g.id = e.government_id
WHERE e.snapshot_id = ${latest("src_census_employment")} AND e.function_code = '000'
  AND e.ft_employees_flag IN (${REPORTED_EMPLOYMENT_FLAGS}) AND g.population >= ?1
ORDER BY e.ft_employees * 1.0 / g.population DESC
LIMIT 10`;

/**
 * One copy of each file: the newest finished snapshot per source URL (a revised or re-run load
 * would otherwise count every permit twice). Summed per government (the survey lists New York City as its five boroughs). Most homes
 * permitted, not homes per resident: the survey's population column lags fast-growing
 * places by years (Celina, TX: 20,005 listed for 2025), so a per-resident rate overstates exactly
 * the places it ranks first.
 */
const PERMITS_SQL = `SELECT g.id AS key, g.name, g.state, g.population,
  SUM(b.units_1 + b.units_2 + b.units_3_4 + b.units_5p) AS units, SUM(b.units_5p) AS units_5p,
  MAX(b.period) AS period, GROUP_CONCAT(DISTINCT b.snapshot_id) AS snapshot_ids,
  COUNT(*) AS parts, COUNT(*) OVER () AS peer_count
FROM src_census_bps b JOIN governments g ON g.id = b.government_id
WHERE b.snapshot_id IN (SELECT MAX(id) FROM source_snapshots
                        WHERE source = 'census_bps' AND row_count IS NOT NULL
                        GROUP BY source_url)
  AND b.period = (SELECT MAX(period) FROM src_census_bps WHERE length(period) = 4)
  AND b.geo_level = 'place' AND b.join_on IN ('place', 'mcd')
GROUP BY g.id
HAVING MIN(b.months_reported) = 12
ORDER BY units DESC
LIMIT 10`;

const WATER_SHARE_SQL = `SELECT snapshot_id, state AS key, state, COUNT(*) AS systems,
  SUM(health_violations_5y > 0) AS with_health, COUNT(*) OVER () AS peer_count
FROM src_epa_water_systems
WHERE snapshot_id = ${latest("src_epa_water_systems")}
  AND state IN (${STATE_CODES_SQL})
GROUP BY snapshot_id, state HAVING COUNT(*) >= ?1
ORDER BY SUM(health_violations_5y > 0) * 1.0 / COUNT(*) DESC
LIMIT 10`;

const LEAD_SQL = `SELECT w.snapshot_id, w.pwsid AS key, w.name AS system_name, w.state,
  w.population_served, w.lead_90th_mg_l, w.lead_90th_date, g.name AS gov_name
FROM src_epa_water_systems w JOIN governments g ON g.id = w.government_id
WHERE w.snapshot_id = ${latest("src_epa_water_systems")}
  AND w.population_served >= ?1 AND w.lead_90th_mg_l > ?2
  AND w.lead_90th_mg_l <= ?3 AND w.lead_90th_date >= ?4 AND w.lead_90th_date <= ?5
ORDER BY w.lead_90th_mg_l DESC
LIMIT 15`;
/** The rows the plausibility window drops, listed so the rejections show what was left out. */
const LEAD_DROPPED_SQL = `SELECT w.snapshot_id, w.pwsid AS key, w.name AS system_name, w.state,
  w.population_served, w.lead_90th_mg_l, w.lead_90th_date, g.name AS gov_name
FROM src_epa_water_systems w JOIN governments g ON g.id = w.government_id
WHERE w.snapshot_id = ${latest("src_epa_water_systems")}
  AND w.population_served >= ?1 AND w.lead_90th_mg_l > ?2
  AND (w.lead_90th_mg_l > ?3 OR w.lead_90th_date IS NULL OR w.lead_90th_date < ?4
       OR w.lead_90th_date > ?5)
ORDER BY w.lead_90th_mg_l DESC
LIMIT 15`;

const OPIOID_SETTLEMENTS_SQL = `SELECT s.snapshot_id, s.settlement, s.as_of, COUNT(*) AS states,
  SUM(s.total_paid_cents) AS paid_cents
FROM src_opioid_state_payments s
WHERE s.snapshot_id = (SELECT MAX(x.snapshot_id) FROM src_opioid_state_payments x
                       JOIN source_snapshots ss ON ss.id = x.snapshot_id
                       WHERE x.settlement = s.settlement AND ss.row_count IS NOT NULL)
GROUP BY s.snapshot_id, s.settlement, s.as_of
ORDER BY paid_cents DESC`;

const OPIOID_STATE_SQL = `SELECT s.state_name AS key, s.state_name, SUM(s.total_paid_cents) AS paid_cents,
  COUNT(*) AS settlements, MAX(s.as_of) AS as_of, MIN(s.as_of) AS first_as_of,
  GROUP_CONCAT(DISTINCT s.snapshot_id) AS snapshot_ids, COUNT(*) OVER () AS peer_count
FROM src_opioid_state_payments s
WHERE s.snapshot_id = (SELECT MAX(x.snapshot_id) FROM src_opioid_state_payments x
                       JOIN source_snapshots ss ON ss.id = x.snapshot_id
                       WHERE x.settlement = s.settlement AND ss.row_count IS NOT NULL)
GROUP BY s.state_name
ORDER BY paid_cents DESC
LIMIT 10`;

/** Words searched for in agenda titles (lower case, up to three needles each). */
export const AGENDA_KEYWORDS = [
  { key: "pickleball", label: "pickleball", needles: ["pickleball"] },
  {
    key: "chickens",
    label: "backyard chickens",
    needles: ["backyard chicken", "chicken coop", "chickens"],
  },
  { key: "goats", label: "goats", needles: ["goats", "goat grazing"] },
  { key: "opioid", label: "opioids or opioid settlement money", needles: ["opioid"] },
  { key: "data_center", label: "data centers", needles: ["data center", "datacenter"] },
  { key: "drones", label: "drones", needles: ["drone"] },
  { key: "fireworks", label: "fireworks", needles: ["fireworks"] },
] as const;
export type AgendaKeyword = (typeof AGENDA_KEYWORDS)[number]["key"];

/** Every search term once, as a case-insensitive LIKE pattern (% and _ escaped). */
const AGENDA_NEEDLES = [...new Set(AGENDA_KEYWORDS.flatMap((kw) => [...kw.needles]))];
export const AGENDA_LIKE_PATTERNS = AGENDA_NEEDLES.map(
  (n) => `%${n.replace(/[\\%_]/g, (c) => `\\${c}`)}%`,
);
/** Titles longer than this cannot scrub down to AGENDA_EXAMPLE_MAX_CHARS; returned as NULL. */
const AGENDA_EXAMPLE_FETCH_MAX_CHARS = 400;
/** The newest example titles tried per keyword. */
export const AGENDA_EXAMPLES_PER_KEYWORD = 40;
/**
 * One pass over agenda_items for every keyword. The pass keeps only rows whose title matches
 * any search term (case-insensitive LIKE, so no lower() copy of 600k titles), materialized;
 * only those few thousand rows are matched to keywords and joined. Counts and examples are
 * worked out from the returned rows. Two scans per keyword (14 full scans) overloaded D1 in
 * production (500 after 3-5 s, 2026-12-05); this takes about 1 s in all, in steps (scanAgenda).
 * Only current items of meetings not cancelled count: superseded rows (migration 0025: every
 * reader skips them) and cancelled meetings never do. Parameters: four per keyword in
 * AGENDA_KEYWORDS order (key, three needles), then AGENDA_LIKE_PATTERNS, then the id bounds.
 */
interface AgendaSummary {
  items: number;
  governments: number;
  states: string[];
  first_date: string;
  last_date: string;
  /** Rows with a title short enough to try, newest meeting first. */
  examples: Row[];
}

/** Counts, states, dates and example rows for one keyword's matching agenda items. */
function agendaSummary(rows: Row[]): AgendaSummary {
  const dates = rows.map((r) => str(r["meeting_date"])).sort();
  const examples = rows
    .filter((r) => r["title"] !== null && r["title"] !== undefined)
    .sort(
      (a, b) =>
        str(b["meeting_date"]).localeCompare(str(a["meeting_date"])) || num(b["id"]) - num(a["id"]),
    )
    .slice(0, AGENDA_EXAMPLES_PER_KEYWORD);
  return {
    items: rows.length,
    governments: new Set(rows.map((r) => str(r["government_id"]))).size,
    states: [...new Set(rows.map((r) => str(r["state"])))],
    first_date: dates[0] ?? "",
    last_date: dates[dates.length - 1] ?? "",
    examples,
  };
}

const AGENDA_HITS_SQL = `WITH k(key, n1, n2, n3) AS (VALUES ${AGENDA_KEYWORDS.map(() => "(?, ?, ?, ?)").join(", ")}),
hits AS MATERIALIZED (
  SELECT a.id, a.government_id, a.meeting_id, a.snapshot_id, ${publicTitleSql("a")} AS title,
    lower(a.title) AS t
  FROM agenda_items a
  WHERE a.superseded_at IS NULL AND a.platform <> 'agendacenter'
    AND (${AGENDA_LIKE_PATTERNS.map(() => "a.title LIKE ? ESCAPE '\\'").join("\n      OR ")})
    AND a.id > ? AND a.id <= ?)
SELECT k.key, h.id, h.government_id, h.snapshot_id, m.meeting_date, g.name, g.state,
  CASE WHEN length(h.title) <= ${AGENDA_EXAMPLE_FETCH_MAX_CHARS} THEN h.title END AS title
FROM hits h CROSS JOIN k
  JOIN meetings m ON m.id = h.meeting_id
  JOIN governments g ON g.id = h.government_id
WHERE (instr(h.t, k.n1) > 0 OR instr(h.t, k.n2) > 0 OR instr(h.t, k.n3) > 0)
  AND m.cancelled = 0`;
/** An example agenda title is shown only when it is this short after scrubbing. */
export const AGENDA_EXAMPLE_MAX_CHARS = 120;

const CENSUS_FINANCE = "U.S. Census Bureau, State and Local Government Finances, unit file";
const CENSUS_EMPLOYMENT = "U.S. Census Bureau, 2022 Census of Governments: Employment";
const CENSUS_BPS = "U.S. Census Bureau, Building Permits Survey";
const EPA_SDWA = "U.S. EPA, Safe Drinking Water Information System (ECHO download)";
const OPIOID_DASHBOARDS = "National Opioid Settlement administrator, payment dashboards";
const AGENDAS = "Meeting agendas published by local governments (Legistar, CivicClerk, eScribe)";

const FINANCE_LATEST = latest("src_census_finance");
const EMPLOYMENT_LATEST = latest("src_census_employment");

/** Small-town debt per resident: the same reported-only rows as FINANCE_SQL, a population band. */
const SMALL_DEBT_SQL = `SELECT f.snapshot_id, g.id AS key, g.name, g.state, g.population,
  f.long_term_debt_outstanding AS debt_thousands, ${PRIOR_DEBT_SQL}, f.data_year, COUNT(*) OVER () AS peer_count
FROM src_census_finance f JOIN governments g ON g.id = f.government_id
WHERE f.snapshot_id = ${FINANCE_LATEST}
  AND f.imputed = 0 AND f.reported_item_count > 0
  AND f.long_term_debt_outstanding IS NOT NULL AND g.population >= ?1 AND g.population < ?2
ORDER BY f.long_term_debt_outstanding * 1.0 / g.population DESC
LIMIT 10`;
/**
 * The big city (a municipal government, never a county) with the most debt per resident: the
 * yardstick a small town is held to. ?3 so the fact's cited parameters re-run both statements.
 */
const BIG_DEBT_SQL = `SELECT f.snapshot_id, g.id AS key, g.name, g.state, g.population,
  f.long_term_debt_outstanding AS debt_thousands
FROM src_census_finance f JOIN governments g ON g.id = f.government_id
WHERE f.snapshot_id = ${FINANCE_LATEST}
  AND f.imputed = 0 AND f.reported_item_count > 0 AND g.gov_type = 'municipal'
  AND f.long_term_debt_outstanding IS NOT NULL AND g.population >= ?3
ORDER BY f.long_term_debt_outstanding * 1.0 / g.population DESC
LIMIT 1`;
const SMALL_EMPLOYMENT_SQL = `SELECT e.snapshot_id, g.id AS key, g.name, g.state, g.population,
  e.ft_employees, COUNT(*) OVER () AS peer_count,
  AVG(e.ft_employees * 1000.0 / g.population) OVER () AS avg_per_k,
  (SELECT h.ft_employees FROM src_census_employment h WHERE h.snapshot_id = e.snapshot_id
     AND h.unit_id = e.unit_id AND h.function_code = '040') AS hospital_ft
FROM src_census_employment e JOIN governments g ON g.id = e.government_id
WHERE e.snapshot_id = ${EMPLOYMENT_LATEST} AND e.function_code = '000'
  AND e.ft_employees_flag IN (${REPORTED_EMPLOYMENT_FLAGS})
  AND g.population >= ?1 AND g.population < ?2
ORDER BY e.ft_employees * 1.0 / g.population DESC
LIMIT 10`;
/** Every reported place in the band: sameSizePairs finds the pairs in code. */
const CONTRAST_DEBT_SQL = `SELECT f.snapshot_id, g.id AS key, g.name, g.state, g.population,
  f.long_term_debt_outstanding AS debt_thousands, ${PRIOR_DEBT_SQL}, f.data_year
FROM src_census_finance f JOIN governments g ON g.id = f.government_id
WHERE f.snapshot_id = ${FINANCE_LATEST}
  AND f.imputed = 0 AND f.reported_item_count > 0
  AND f.long_term_debt_outstanding IS NOT NULL AND g.population >= ?1 AND g.population < ?2`;
const CONTRAST_EMPLOYMENT_SQL = `SELECT e.snapshot_id, g.id AS key, g.name, g.state, g.population,
  e.ft_employees,
  (SELECT h.ft_employees FROM src_census_employment h WHERE h.snapshot_id = e.snapshot_id
     AND h.unit_id = e.unit_id AND h.function_code = '040') AS hospital_ft
FROM src_census_employment e JOIN governments g ON g.id = e.government_id
WHERE e.snapshot_id = ${EMPLOYMENT_LATEST} AND e.function_code = '000'
  AND e.ft_employees_flag IN (${REPORTED_EMPLOYMENT_FLAGS})
  AND g.population >= ?1 AND g.population < ?2`;
/** Systems that serve at least ?1 people, owned by places of under ?2 residents. */
const SMALL_WATER_SQL = `SELECT w.snapshot_id, w.pwsid AS key, w.name AS system_name, w.state,
  w.population_served, w.health_violations_5y, w.open_health_violations, w.government_id,
  g.name AS gov_name,
  g.population, COUNT(*) OVER () AS peer_count
FROM src_epa_water_systems w JOIN governments g ON g.id = w.government_id
WHERE w.snapshot_id = ${latest("src_epa_water_systems")}
  AND w.population_served >= ?1 AND g.population < ?2
ORDER BY w.health_violations_5y DESC, w.pwsid
LIMIT 10`;

// ---------------------------------------------------------------- place-specific kinds
// Task odw-fact-video-variety (principal, 2026-12-05): rank leaders of a big-city table are not
// the product. Each kind below is about one real place: an odd agenda item, a roll call, a small
// town far from the rest, or two same-size towns far apart. The hook is the first sentence.

/**
 * "CITY OF HANFORD" -> { name: "Hanford", type: "city" }; "COUNTY OF MARION" -> "Marion County".
 * Alaska's boroughs are its counties and keep the word ("North Slope Borough"); a Pennsylvania or
 * New Jersey borough is a town and does not.
 */
export function placeName(govName: string, state?: string): { name: string; type: string } {
  const n = displayGovName(govName);
  const cc = /^City and County of (.+)$/i.exec(n);
  if (cc?.[1]) return { name: cc[1], type: "city" };
  const m = /^(City|Town|Village|Borough|Township|Plantation) of (.+)$/i.exec(n);
  if (m?.[1] && m[2]) {
    const type = m[1].toLowerCase();
    const suffix = type === "township" || (type === "borough" && state === "AK");
    return { name: suffix ? `${m[2]} ${m[1]}` : m[2], type };
  }
  const c = /^(County|Parish) of (.+)$/i.exec(n);
  if (c?.[1] && c[2]) return { name: `${c[2]} ${c[1]}`, type: c[1].toLowerCase() };
  return { name: n, type: "government" };
}

/** "Hanford, California" (the state's name, "the" dropped for DC). */
function placeAndState(govName: string, state: string): string {
  return `${placeName(govName, state).name}, ${stateName(state).replace(/^the /, "")}`;
}

const POPULATION_CAVEAT = `populations are the Census government directory's, for ${DIRECTORY_POPULATION_YEAR}.`;

/** "a city of 58,496 people" or "" when the population is unknown. */
function sizeWords(govName: string, population: number): string {
  const { type } = placeName(govName);
  if (!(population > 0)) return "";
  const noun = type === "government" ? "place" : type;
  return `a ${noun} of ${count(population)} people in the Census Bureau's directory`;
}

/** "October 2026". */
function monthYear(date: string): string {
  const [y, m] = date.slice(0, 10).split("-").map(Number);
  return `${MONTHS[(m ?? 1) - 1]} ${y}`;
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Agenda terms that are odd or specific enough to be a story when one place takes them up.
 * Lower case, up to three needles each. A business named after one ("Six Goats Tavern") can
 * match: the hand check is what catches that, and the skill says so.
 */
export const ODD_AGENDA_TERMS = [
  { key: "leaf_blowers", label: "leaf blowers", needles: ["leaf blower"] },
  { key: "goats", label: "goats", needles: ["goats", "goat grazing"] },
  { key: "chickens", label: "backyard chickens", needles: ["backyard chicken", "chicken coop"] },
  { key: "roosters", label: "roosters", needles: ["roosters"] },
  { key: "bees", label: "beekeeping", needles: ["beekeep", "honeybee"] },
  { key: "zipline", label: "a zipline", needles: ["zipline", "zip line"] },
  { key: "submarine", label: "a submarine", needles: ["submarine"] },
  { key: "hot_dogs", label: "hot dogs", needles: ["hot dog"] },
  { key: "cornhole", label: "cornhole", needles: ["cornhole"] },
  { key: "time_capsule", label: "a time capsule", needles: ["time capsule"] },
  { key: "peacocks", label: "peacocks", needles: ["peacocks", "peafowl"] },
  { key: "alpacas", label: "alpacas or llamas", needles: ["alpacas", "llamas"] },
  { key: "feral_cats", label: "feral cats", needles: ["feral cat", "community cat"] },
  { key: "coyotes", label: "coyotes", needles: ["coyotes"] },
  { key: "alligators", label: "alligators", needles: ["alligators"] },
  { key: "zombies", label: "zombies", needles: ["zombie"] },
  { key: "dinosaurs", label: "a dinosaur", needles: ["dinosaur"] },
  { key: "haunted", label: "something haunted", needles: ["haunted"] },
  { key: "disc_golf", label: "disc golf", needles: ["disc golf"] },
  { key: "poet_laureate", label: "a poet laureate", needles: ["poet laureate"] },
  { key: "ice_cream", label: "ice cream", needles: ["ice cream"] },
  { key: "golf_carts", label: "golf carts", needles: ["golf cart"] },
  { key: "squirrels", label: "squirrels", needles: ["squirrel"] },
  { key: "pigeons", label: "pigeons", needles: ["pigeons"] },
  { key: "ducks", label: "ducks", needles: ["ducks"] },
  { key: "bison", label: "bison", needles: ["bison"] },
  { key: "mermaids", label: "a mermaid", needles: ["mermaid"] },
  { key: "pirates", label: "pirates", needles: ["pirate"] },
  { key: "eclipse", label: "an eclipse", needles: ["eclipse"] },
  { key: "escape_rooms", label: "an escape room", needles: ["escape room"] },
] as const;

const ODD_NEEDLES = [...new Set(ODD_AGENDA_TERMS.flatMap((t) => [...t.needles]))];
export const ODD_LIKE_PATTERNS = ODD_NEEDLES.map(
  (n) => `%${n.replace(/[\\%_]/g, (c) => `\\${c}`)}%`,
);

/**
 * Keeps only the votes that belong with an item's recorded action and outcome. Legistar has one roll
 * call per item (motion 0). CivicClerk lists every motion, and the stored action is the last one's:
 * so its last voted motion counts, and only when it has the recorded action's name. (Motions without
 * named votes are not stored: when two share a name and the later has none, the earlier is told.) In
 * the public file of 2026-12-23, 326 items had a first motion with another name and another count.
 * `v` is the vote (or its grouped motion), `item` the agenda item.
 */
const ownVoteSql = (v: string, item: string) => `${v}.motion_seq = (
       SELECT MAX(x.motion_seq) FROM agenda_item_votes x WHERE x.agenda_item_id = ${item}.id)
     AND (${item}.platform <> 'civicclerk' OR ${v}.motion IS ${item}.action)`;

/**
 * One pass over agenda_items for every odd term (a LIKE prefilter, as AGENDA_HITS_SQL: about 3 s
 * in all on the 2026-12 table, in steps: scanAgenda), with each hit's meeting and government. Terms
 * are matched to rows in code, and the roll calls looked up for the rows kept (tallySql). Shared by
 * the five agenda_* place kinds through BuildContext.cache.
 */
const ODD_AGENDA_SQL = `WITH hits AS MATERIALIZED (
  SELECT a.id, a.government_id, a.meeting_id, a.snapshot_id, a.outcome, a.action,
    ${publicTitleSql("a")} AS title, lower(substr(a.title, 1, 2000)) AS t
  FROM agenda_items a
  WHERE a.superseded_at IS NULL AND a.platform <> 'agendacenter'
    AND (${ODD_LIKE_PATTERNS.map(() => "a.title LIKE ? ESCAPE '\\'").join("\n      OR ")})
    AND a.id > ? AND a.id <= ?)
SELECT h.id, h.government_id, h.meeting_id, h.snapshot_id, h.outcome, h.action, m.meeting_date, m.body,
  g.name, g.state, g.population,
  CASE WHEN length(h.title) <= ${AGENDA_EXAMPLE_FETCH_MAX_CHARS} THEN h.title END AS title,
  h.t
FROM hits h JOIN meetings m ON m.id = h.meeting_id
  JOIN governments g ON g.id = h.government_id
WHERE m.cancelled = 0`;
/** Items one roll-call lookup asks for (D1 takes at most 100 parameters). */
const TALLY_ITEMS = 90;
/**
 * The roll calls of some items: each one's own vote (ownVoteSql), misattributed Legistar votes
 * skipped, as every reader does.
 */
const tallySql = (ids: string) => `SELECT a.id, SUM(v.vote = 'yes') AS yes, SUM(v.vote = 'no') AS no
FROM agenda_items a JOIN agenda_item_votes v ON v.agenda_item_id = a.id
WHERE a.id IN (${ids}) AND ${ownVoteSql("v", "a")}
  AND (v.attribution IS NULL OR v.attribution = 'direct')
GROUP BY a.id`;
/**
 * The denominator of "only N of the M governments whose agendas we read". From the sources, with
 * one look into each one's items, not from a scan of all items.
 */
const AGENDA_GOVERNMENTS_SQL = `SELECT g.state, COUNT(*) AS n
FROM governments g
WHERE g.id IN (SELECT government_id FROM meeting_sources WHERE platform <> 'agendacenter')
  AND EXISTS (SELECT 1 FROM agenda_items a
    WHERE a.government_id = g.id AND a.platform <> 'agendacenter')
GROUP BY g.state`;

const ODD_SQL_CITED = `${ODD_AGENDA_SQL};\n${tallySql("?")};\n${AGENDA_GOVERNMENTS_SQL}`;

interface OddHit {
  /** What ODD_SQL_CITED takes to give this item and its roll call. */
  params?: (string | number)[];
  id: number;
  government_id: string;
  meeting_id: number;
  snapshot_id: number;
  outcome: string | null;
  /** What `outcome` says about the item (agenda-outcome.ts): a passed motion can be to deny it. */
  reading: OutcomeReading;
  meeting_date: string;
  /** The board that met, null when the record names none or its name could name a person. */
  body: string | null;
  name: string;
  state: string;
  population: number;
  /** Scrubbed and checked: null when the title is too long or names a person. */
  shown: string | null;
  yes: number;
  no: number;
  terms: string[];
}
interface OddPass {
  /** Of the pass as cited: the search terms, then the id bounds. */
  params: (string | number)[];
  hits: OddHit[];
  totalGovernments: number;
  /** Governments whose agendas are read, per state. */
  governmentsByState: Map<string, number>;
  rejected: FactRejection[];
}

/** The title an agenda fact may show, or a rejection when it names or locates a person. */
function showableTitle(raw: string | null): { title: string | null; reasons: string[] } {
  if (raw === null) return { title: null, reasons: [] };
  const title = scrubAgendaTitle(raw);
  const reasons = personalInfoReasons(title);
  if (reasons.length > 0) return { title: null, reasons };
  if (title.length > AGENDA_EXAMPLE_MAX_CHARS || title.length < 12) return { title: null, reasons };
  return { title: title.replace(/[.;:,]+$/, ""), reasons };
}

/**
 * Words that, right after an odd term, make it part of a name rather than the thing: Ice Cream
 * Way (a street), Faribault Ducks Unlimited and Pirates 12U (clubs), The Zombie Stop and
 * Rooster's Cafe (businesses), Dinosaur-Longshore (a power line). Seen in the 2026-12 live run.
 */
const NAME_AFTER_TERM = new RegExp(
  `^(?:'s|s|es)?[\\s-]+(?:${[
    "way|street|st|road|rd|drive|dr|lane|ln|avenue|ave|boulevard|blvd|court|ct|circle|cir|place|pl",
    "creek|lake|ridge|hill|hollow|meadows?|point|bayou|bay|island|canyon|springs?|valley|longshore",
    "subdivision|estates|crossing|landing|apartments|plaza|building|line",
    "unlimited|baseball|softball|football|hockey|soccer|basketball|lacrosse|volleyball|wrestling|\\d+u",
    "tavern|cafe|café|stop|running|company|co|llc|inc|holdings|lounge|bar|grill|restaurant",
    "brewing|brewery|saloon|market|shop|store|boutique",
  ].join("|")})\\b`,
  "i",
);
const DBA = /\bd\/?b\/?a\b/i;

/** True when every mention of `needle` in `text` is part of a name (NAME_AFTER_TERM, a d/b/a). */
export function isNamedThing(text: string, needle: string): boolean {
  if (DBA.test(text)) return true;
  const lower = text.toLowerCase();
  let at = lower.indexOf(needle);
  if (at < 0) return false;
  while (at >= 0) {
    if (!NAME_AFTER_TERM.test(text.slice(at + needle.length))) return false;
    at = lower.indexOf(needle, at + 1);
  }
  return true;
}

/** An agenda row as a hit: its odd terms (names dropped), its showable title, its tally. */
function oddHitOf(r: Row, kind: FactKind, rejected: FactRejection[]): OddHit {
  const t = str(r["t"]);
  const raw = r["title"] === null || r["title"] === undefined ? null : str(r["title"]);
  const terms: string[] = [];
  for (const k of ODD_AGENDA_TERMS) {
    const found = k.needles.filter((n) => t.includes(n));
    if (found.length === 0) continue;
    if (found.every((n) => isNamedThing(t, n))) {
      rejected.push({
        kind,
        key: `item:${str(r["id"])}:${k.key}`,
        reason: "named_thing",
        detail: found.join(","),
      });
      continue;
    }
    terms.push(k.key);
  }
  const { title, reasons } = showableTitle(raw);
  if (reasons.length > 0) {
    rejected.push({
      kind,
      key: `item:${str(r["id"])}`,
      reason: "personal_info",
      detail: reasons.join(","),
    });
  }
  return {
    id: num(r["id"]),
    government_id: str(r["government_id"]),
    meeting_id: num(r["meeting_id"]),
    snapshot_id: num(r["snapshot_id"]),
    outcome: nullable(r["outcome"]),
    reading: outcomeReading(nullable(r["outcome"]), nullable(r["action"])),
    meeting_date: str(r["meeting_date"]),
    body: showableTitle(boardName(nullable(r["body"]))).title,
    name: str(r["name"]),
    state: str(r["state"]),
    population: num(r["population"]),
    shown: title,
    yes: num(r["yes"]),
    no: num(r["no"]),
    terms,
  };
}

/** A board's name without the party some meetings add to it ("Zoning Board - Roe, 12 Elm St"). */
export const boardName = (body: string | null): string | null =>
  body !== null && isPartyMeeting(body) ? partyMeetingName(body) : body;

function oddAgendaPass(db: FactDb, ctx: BuildContext): Promise<OddPass> {
  const cached = ctx.cache.get("odd_agenda") as Promise<OddPass> | undefined;
  if (cached) return cached;
  const p = (async () => {
    const { rows, params } = await scanAgenda(db, ctx, ODD_AGENDA_SQL, ODD_LIKE_PATTERNS);
    const govs = await db.all(AGENDA_GOVERNMENTS_SQL, []);
    const rejected: FactRejection[] = [];
    const hits: OddHit[] = [];
    for (const r of rows) {
      const h = oddHitOf(r, "agenda_odd_item", rejected);
      h.params = [...params, h.id];
      if (h.terms.length > 0) hits.push(h);
    }
    for (let i = 0; i < hits.length; i += TALLY_ITEMS) {
      const some = hits.slice(i, i + TALLY_ITEMS);
      const tallies = await db.all(
        tallySql(some.map(() => "?").join(", ")),
        some.map((h) => h.id),
      );
      const of = new Map(tallies.map((r) => [num(r["id"]), r]));
      for (const h of some) {
        h.yes = num(of.get(h.id)?.["yes"]);
        h.no = num(of.get(h.id)?.["no"]);
      }
    }
    const governmentsByState = new Map(govs.map((g) => [str(g["state"]), num(g["n"])]));
    const totalGovernments = [...governmentsByState.values()].reduce((a, b) => a + b, 0);
    return { params, hits, totalGovernments, governmentsByState, rejected };
  })();
  ctx.cache.set("odd_agenda", p);
  return p;
}

/**
 * Items decided by one vote or tied, on any subject (a roll call on an odd term is too rare to
 * fill a kind: one in the 2026-12 data, and its title was hidden). The item's own vote
 * (ownVoteSql), misattributed Legistar votes skipped. In steps: scanAgenda.
 */
const CLOSE_VOTE_SQL = `WITH v AS (
  SELECT agenda_item_id, motion_seq, MAX(motion) AS motion, SUM(vote = 'yes') AS yes,
    SUM(vote = 'no') AS no
  FROM agenda_item_votes
  WHERE agenda_item_id > ?2 AND agenda_item_id <= ?3
    AND (attribution IS NULL OR attribution = 'direct')
  GROUP BY agenda_item_id, motion_seq
  HAVING no > 0 AND yes + no >= ?1 AND abs(yes - no) <= 1)
SELECT a.id, a.government_id, a.meeting_id, a.snapshot_id, a.outcome, a.action, m.meeting_date, m.body,
  g.name, g.state, g.population, ${publicTitleSql("a")} AS title, lower(a.title) AS t, v.yes, v.no
FROM v JOIN agenda_items a ON a.id = v.agenda_item_id
  JOIN meetings m ON m.id = a.meeting_id
  JOIN governments g ON g.id = a.government_id
WHERE a.superseded_at IS NULL AND a.platform <> 'agendacenter' AND m.cancelled = 0
  AND ${ownVoteSql("v", "a")}
  AND length(a.title) <= ${AGENDA_EXAMPLE_FETCH_MAX_CHARS}`;

/**
 * Headers and routine motions that carry a roll call but no subject ("Committee Reports",
 * "Unfinished Business": 3 to 3 ties on these led the first live run). Never a close-vote fact.
 */
const PROCEDURAL_TITLE =
  /^(?:(?:approval of |approve )?(?:the )?minutes|committee reports?|unfinished business|new business|old business|consent (?:agenda|calendar)|adjourn(?:ment)?|call to order|roll call|public comments?|(?:executive|closed) session|reports?|announcements|agenda)\b/i;
const isSubstantive = (title: string) =>
  !PROCEDURAL_TITLE.test(title.trim()) && title.trim().split(/\s+/).length >= 4;

/** Odd term, a tie or a failure, a smaller place, a shorter title: the better close vote. */
function closeVoteScore(h: OddHit): number {
  return (
    (h.terms.length > 0 ? 0.3 : 0) +
    (h.yes === h.no || h.outcome === "failed" ? 0.1 : 0) +
    (h.population < 50_000 ? 0.1 : 0) -
    (h.shown?.length ?? 0) / 10_000
  );
}

const termOf = (key: string) => ODD_AGENDA_TERMS.find((t) => t.key === key);
const govsWith = (hits: OddHit[], term: string) =>
  new Set(hits.filter((h) => h.terms.includes(term)).map((h) => h.government_id));

/**
 * The names a government's own elected board goes by, alone or with the kind of meeting. Anything
 * else is named in the narration, which is never wrong; so this errs toward naming.
 */
const GOVERNING_BODY =
  /^(?:(?:the|special|regular|joint) )*(?:(?:city|town|village|borough|county|township|common|metro(?:politan)?) (?:council|commission(?:ers)?|board)|(?:council|board of (?:aldermen|selectmen|supervisors|trustees|county commissioners|commissioners)|mayor and (?:city |town )?council))(?: (?:regular|special|work(?: ?shop)?|study|business|formal|meeting|session))*$/i;
export const isGoverningBodyName = (body: string): boolean =>
  GOVERNING_BODY.test(
    body
      .trim()
      .replace(/\s+/g, " ")
      .replace(/\s*[-–:]\s*/g, " "),
  );

/** The board to name with a vote: null for the governing body; `unknown` when no record names it. */
const votingBody = (h: OddHit): { name: string | null; unknown: boolean } =>
  h.body === null
    ? { name: null, unknown: true }
    : { name: isGoverningBodyName(h.body) ? null : h.body, unknown: false };

/** "Lebanon, Missouri" or, for any board but the governing one, "the America 250 Commission of ...". */
function whoVoted(h: OddHit): string {
  const { name } = votingBody(h);
  const place = placeAndState(h.name, h.state);
  return name ? `the ${name.replace(/^the /i, "")} of ${place}` : place;
}
/** After an outcome or a tally: whose vote it was, when it was not the governing body's. */
function bodyWords(h: OddHit): string {
  const { name, unknown } = votingBody(h);
  if (unknown) return " The record does not say which board voted.";
  return name ? ` The vote was by the ${name.replace(/^the /i, "")}.` : "";
}
const voteHold = (h: OddHit): string | undefined =>
  [
    votingBody(h).unknown ? "the record does not say which board voted" : "",
    // "4 to 4" on "Discussion of ..." was a vote to remove the project (Carl Junction, MO).
    h.outcome === "passed" || h.outcome === "failed"
      ? ""
      : "the record gives no passed or failed result: say what the motion was",
  ]
    .filter(Boolean)
    .join("; ") || undefined;

/**
 * "It passed 3 to 2." / "It passed." / "" when nothing is recorded. "It" is the item, so a motion
 * to deny, table or amend it says nothing here.
 */
function outcomeWords(h: OddHit): string {
  if (h.reading !== "plain") return "";
  const tally = h.yes + h.no > 0 ? ` ${h.yes} to ${h.no}` : "";
  if (h.outcome === "passed") return `It passed${tally}.${bodyWords(h)}`;
  if (h.outcome === "failed") return `It failed${tally}.${bodyWords(h)}`;
  return tally ? `The recorded vote was${tally}.${bodyWords(h)}` : "";
}

/** Shorter first, then a recorded vote, then the newest: the most specific hit to show. */
function bestHit(hits: OddHit[]): OddHit | undefined {
  return [...hits].sort(
    (a, b) =>
      Number(b.yes + b.no > 0) - Number(a.yes + a.no > 0) ||
      Number(b.outcome === "passed" || b.outcome === "failed") -
        Number(a.outcome === "passed" || a.outcome === "failed") ||
      a.population - b.population ||
      b.meeting_date.localeCompare(a.meeting_date) ||
      a.id - b.id,
  )[0];
}

function agendaDraft(
  kind: FactKind,
  key: string,
  h: OddHit,
  headline: string,
  narration: string[],
  surprise: number,
): Draft {
  return {
    kind,
    key,
    subject: displayGovName(h.name),
    state: h.state,
    place_ids: [h.government_id],
    population: h.population || null,
    surprise: Math.max(0, Math.min(1, surprise)),
    value: h.yes + h.no,
    unit: "agenda item",
    headline,
    narration: narration.filter(Boolean),
    bars:
      h.yes + h.no > 0
        ? [
            { label: "Yes", value: h.yes, display: String(h.yes), highlight: true },
            { label: "No", value: h.no, display: String(h.no), highlight: false },
          ]
        : [],
    bars_title: h.yes + h.no > 0 ? "The roll call" : "",
    map_states: h.state in US_STATE_TILES ? [h.state] : [],
    caveat:
      "Agenda titles as the government published them; counts cover only the governments whose agendas Open Data Works reads.",
    source_label: AGENDAS,
    snapshot_ids: [h.snapshot_id],
    ...(h.params ? { params: h.params } : {}),
  };
}

const READ_SCOPE =
  "Open Data Works reads agendas posted on Legistar, CivicClerk and eScribe, so a place that posts elsewhere may have done it too.";

const PLACE_QUERIES = {
  agenda_odd_item: {
    sql: ODD_SQL_CITED,
    async run(db: FactDb, ctx: BuildContext): Promise<QueryResult> {
      const pass = await oddAgendaPass(db, ctx);
      const drafts: Draft[] = [];
      const usedItems = new Set<number>();
      for (const term of ODD_AGENDA_TERMS) {
        const govs = govsWith(pass.hits, term.key);
        if (govs.size < 2 || govs.size > ctx.t.oddItemMaxGovernments) continue;
        const h = bestHit(
          pass.hits.filter((x) => x.terms.includes(term.key) && x.shown && !usedItems.has(x.id)),
        );
        if (!h?.shown) continue;
        usedItems.add(h.id);
        const size = sizeWords(h.name, h.population);
        drafts.push(
          agendaDraft(
            "agenda_odd_item",
            String(h.id),
            h,
            `${placeAndState(h.name, h.state)} put ${term.label} on the agenda`,
            [
              `${placeAndState(h.name, h.state)}${size ? `, ${size},` : ""} put ${term.label} on its agenda.`,
              `At the ${dateWords(h.meeting_date)} meeting, the item read: ${h.shown}.`,
              outcomeWords(h),
              `Only ${count(govs.size)} of the ${count(pass.totalGovernments)} local governments whose agendas Open Data Works reads have had ${term.label} on an agenda.`,
              READ_SCOPE,
            ],
            0.6 + 0.4 * (1 - (govs.size - 2) / Math.max(1, ctx.t.oddItemMaxGovernments - 2)),
          ),
        );
      }
      return { drafts, rejected: pass.rejected, params: pass.params };
    },
  },

  agenda_recurring_item: {
    sql: ODD_SQL_CITED,
    async run(db: FactDb, ctx: BuildContext): Promise<QueryResult> {
      const pass = await oddAgendaPass(db, ctx);
      const drafts: Draft[] = [];
      for (const term of ODD_AGENDA_TERMS) {
        const mine = pass.hits.filter((x) => x.terms.includes(term.key));
        const byGov = new Map<string, OddHit[]>();
        for (const h of mine)
          byGov.set(h.government_id, [...(byGov.get(h.government_id) ?? []), h]);
        let best: { hits: OddHit[]; meetings: number } | null = null;
        for (const hs of byGov.values()) {
          const meetings = new Set(hs.map((h) => h.meeting_id)).size;
          if (meetings < ctx.t.recurringMinMeetings) continue;
          if (!hs.some((h) => h.shown)) continue;
          if (!best || meetings > best.meetings) best = { hits: hs, meetings };
        }
        if (!best) continue;
        const dates = best.hits.map((h) => h.meeting_date).sort();
        const latest = [...best.hits]
          .filter((h) => h.shown)
          .sort((a, b) => b.meeting_date.localeCompare(a.meeting_date) || b.id - a.id)[0];
        if (!latest?.shown) continue;
        const others = byGov.size - 1;
        drafts.push(
          agendaDraft(
            "agenda_recurring_item",
            `${term.key}:${latest.government_id}`,
            { ...latest, yes: 0, no: 0 },
            `${capitalize(term.label)} came up at ${count(best.meetings)} meetings in ${placeName(latest.name, latest.state).name}`,
            [
              `${placeAndState(latest.name, latest.state)} has put ${term.label} on the agenda at ${count(best.meetings)} different meetings since ${monthYear(dates[0] ?? "")}.`,
              latest.meeting_date === dates[dates.length - 1]
                ? `The latest, on ${dateWords(latest.meeting_date)}, read: ${latest.shown}.`
                : `The latest was on ${dateWords(dates[dates.length - 1] ?? "")}; the one on ${dateWords(latest.meeting_date)} read: ${latest.shown}.`,
              others === 0
                ? `None of the other ${count(pass.totalGovernments - 1)} local governments whose agendas Open Data Works reads has had ${term.label} on an agenda at all.`
                : `Only ${count(others)} of the other ${count(pass.totalGovernments - 1)} local governments whose agendas Open Data Works reads ${others === 1 ? "has" : "have"} had ${term.label} on an agenda at all.`,
              `Agendas are posted before each meeting, so anyone can follow the next round.`,
            ],
            0.5 + 0.1 * best.meetings,
          ),
        );
      }
      return { drafts, rejected: [], params: pass.params };
    },
  },

  agenda_only_one: {
    sql: ODD_SQL_CITED,
    async run(db: FactDb, ctx: BuildContext): Promise<QueryResult> {
      const pass = await oddAgendaPass(db, ctx);
      const drafts: Draft[] = [];
      for (const term of ODD_AGENDA_TERMS) {
        const mine = pass.hits.filter((x) => x.terms.includes(term.key));
        // The whole country first; else the state with the most governments read where only
        // one has the term (and enough are read for "only one" to mean something).
        const scopes: { state: string | null; read: number; hits: OddHit[] }[] = [];
        if (new Set(mine.map((h) => h.government_id)).size === 1) {
          scopes.push({ state: null, read: pass.totalGovernments, hits: mine });
        } else {
          for (const [state, read] of pass.governmentsByState) {
            const inState = mine.filter((h) => h.state === state);
            if (read < ctx.t.onlyOneMinStateGovernments) continue;
            if (new Set(inState.map((h) => h.government_id)).size !== 1) continue;
            scopes.push({ state, read, hits: inState });
          }
          scopes.sort((a, b) => b.read - a.read);
        }
        for (const scope of scopes) {
          const h = bestHit(scope.hits.filter((x) => x.shown));
          if (!h?.shown) continue;
          const among = scope.state
            ? `Of the ${count(scope.read)} ${stateName(scope.state).replace(/^the /, "")} local governments`
            : `Of the ${count(scope.read)} local governments`;
          drafts.push(
            agendaDraft(
              "agenda_only_one",
              scope.state ? `${term.key}:${scope.state}` : term.key,
              h,
              `Only one of ${count(scope.read)}${scope.state ? ` in ${stateName(scope.state).replace(/^the /, "")}` : ""}: ${placeName(h.name, h.state).name} put ${term.label} on the agenda`,
              [
                `${among} whose agendas Open Data Works reads, only one has put ${term.label} on an agenda: ${placeAndState(h.name, h.state)}.`,
                `It came up on ${dateWords(h.meeting_date)}: ${h.shown}.`,
                outcomeWords(h),
                READ_SCOPE,
              ],
              scope.state ? 0.75 : 0.9,
            ),
          );
          break;
        }
      }
      return { drafts, rejected: [], params: pass.params };
    },
  },

  agenda_close_vote: {
    sql: CLOSE_VOTE_SQL,
    async run(db: FactDb, ctx: BuildContext): Promise<QueryResult> {
      const { rows, params } = await scanAgenda(db, ctx, CLOSE_VOTE_SQL, [
        ctx.t.closeVoteMinVoters,
      ]);
      const rejected: FactRejection[] = [];
      const close = rows
        .map((r) => oddHitOf(r, "agenda_close_vote", rejected))
        // "One vote decided it" is about the item: not a vote to table, amend or deny it.
        .filter((h) => h.reading === "plain" && h.shown !== null && isSubstantive(h.shown))
        .sort((a, b) => closeVoteScore(b) - closeVoteScore(a) || a.id - b.id)
        .filter((h, i, all) => all.findIndex((x) => x.government_id === h.government_id) === i)
        .slice(0, 5);
      const drafts = close.map((h) => {
        const label = termOf(h.terms[0] ?? "")?.label;
        const tie = h.yes === h.no;
        const where = whoVoted(h);
        const on = label ? ` on ${label}` : "";
        const draft = agendaDraft(
          "agenda_close_vote",
          String(h.id),
          h,
          tie
            ? `${h.yes} to ${h.no}: a tie in ${placeName(h.name, h.state).name}`
            : `${h.yes} to ${h.no}: one vote decided it in ${placeName(h.name, h.state).name}`,
          [
            tie
              ? `A tie: ${where} voted ${h.yes} to ${h.no}${on}.`
              : `One vote decided it: ${where} voted ${h.yes} to ${h.no}${on}.`,
            `The item, on ${dateWords(h.meeting_date)}, read: ${h.shown}.`,
            h.outcome === "passed" ? "It passed." : h.outcome === "failed" ? "It failed." : "",
            // Measured 2026-12-05: 105,670 of 110,452 roll calls (96%) had no "no" vote.
            `Most roll calls in the agendas Open Data Works reads have no "no" votes at all, so a split like this stands out.`,
            `Roll-call votes are public record: the minutes say who voted which way.`,
          ],
          0.75 + closeVoteScore(h) / 2,
        );
        return { ...draft, hold: voteHold(h) };
      });
      return { drafts, rejected, params };
    },
  },

  agenda_unanimous_vote: {
    sql: ODD_SQL_CITED,
    async run(db: FactDb, ctx: BuildContext): Promise<QueryResult> {
      const pass = await oddAgendaPass(db, ctx);
      const drafts: Draft[] = [];
      const usedItems = new Set<number>();
      for (const term of ODD_AGENDA_TERMS) {
        const unanimous = pass.hits.filter(
          (h) =>
            h.shown &&
            !usedItems.has(h.id) &&
            h.terms.includes(term.key) &&
            h.no === 0 &&
            h.yes >= ctx.t.unanimousMinVoters &&
            h.outcome === "passed" &&
            h.reading === "plain",
        );
        const h = bestHit(unanimous);
        if (!h?.shown) continue;
        usedItems.add(h.id);
        const govs = govsWith(pass.hits, term.key).size;
        drafts.push({
          ...agendaDraft(
            "agenda_unanimous_vote",
            String(h.id),
            h,
            `${h.yes} to 0 on ${term.label} in ${placeName(h.name, h.state).name}`,
            [
              `Not a single no vote: ${whoVoted(h)} voted ${h.yes} to 0 on ${term.label}.`,
              `The item, on ${dateWords(h.meeting_date)}, read: ${h.shown}.`,
              `${count(govs)} of the ${count(pass.totalGovernments)} local governments whose agendas Open Data Works reads have had ${term.label} on an agenda.`,
              `Roll-call votes are public record: the minutes say who voted which way.`,
            ],
            0.5 + 0.3 * (1 - Math.min(1, govs / 20)),
          ),
          hold: voteHold(h),
        });
      }
      return { drafts, rejected: [], params: pass.params };
    },
  },

  small_town_debt_per_resident: {
    sql: `${SMALL_DEBT_SQL};\n${BIG_DEBT_SQL}`,
    async run(db: FactDb, { t }: BuildContext): Promise<QueryResult> {
      const params = [t.smallTownMinPopulation, t.smallTownMaxPopulation, BIG_CITY_POPULATION];
      // SMALL_DEBT_SQL reads ?1 and ?2, BIG_DEBT_SQL ?3: the cited params re-run both.
      const rows = await db.all(SMALL_DEBT_SQL, params.slice(0, 2));
      const big = (await db.all(BIG_DEBT_SQL, params))[0];
      const debt = (r: Row) => censusThousandsToDollars(num(r["debt_thousands"]));
      const per = (r: Row) => Math.round(debt(r) / num(r["population"]));
      const out = ranked(
        "small_town_debt_per_resident",
        rows,
        (r) =>
          num(r["population"]) < t.smallTownMinPopulation
            ? ["small_denominator", `population ${num(r["population"])}`]
            : null,
        (r, rank) => {
          const name = str(r["name"]);
          const state = str(r["state"]);
          const year = str(r["data_year"]) || "(year not given)";
          const bigPer = big ? per(big) : 0;
          const bigName = big ? placeName(str(big["name"]), str(big["state"])).name : "";
          const bars: FactBar[] = [
            {
              label: placeName(name, state).name,
              value: per(r),
              display: displayMoney(per(r)),
              highlight: true,
            },
          ];
          if (big && bigPer > 0)
            bars.push({
              label: bigName,
              value: bigPer,
              display: displayMoney(bigPer),
              highlight: false,
            });
          return {
            kind: "small_town_debt_per_resident",
            key: str(r["key"]),
            subject: displayGovName(name),
            state,
            population: num(r["population"]),
            place_ids: [str(r["key"])],
            surprise: big && per(r) > bigPer ? 0.95 : 0.75,
            hold: debtHold(r, t.maxSurveyJump),
            value: per(r),
            unit: "dollars of long-term debt per resident",
            headline: `${displayMoney(per(r))} of debt for every resident of ${placeName(name, state).name}`,
            narration: [
              `${placeAndState(name, state)}, owed ${spokenMoney(debt(r))} in long-term debt in the Census Bureau's ${year} finance survey, and its government directory lists ${count(num(r["population"]))} residents as of ${directoryPopulationYear(str(r["key"]))}.`,
              `That is about ${spokenMoney(per(r))} for every resident${big && per(r) > bigPer ? `, more than ${bigName}, the big city with the most debt per resident, at ${spokenMoney(bigPer)}` : ""}.`,
              `Among ${count(num(r["peer_count"]))} places with ${count(t.smallTownMinPopulation)} to ${count(t.smallTownMaxPopulation - 1)} residents that reported their finances to the Census Bureau, that is ${RANK_WORDS[rank]} debt per resident.`,
              `A small place can carry big debt when it borrows for an arena, a power plant or bonds issued for a company's plant, and the Census survey counts it all.`,
            ],
            bars,
            bars_title: `Long-term debt per resident, ${year} Census survey`,
            map_states: [state],
            caveat:
              "Census unit figures; debt a government issues for others (such as industrial revenue bonds) can be counted too.",
            source_label: CENSUS_FINANCE,
            snapshot_ids: [num(r["snapshot_id"])],
          };
        },
      );
      return { ...out, params };
    },
  },

  small_town_employees_per_resident: {
    sql: SMALL_EMPLOYMENT_SQL,
    async run(db: FactDb, { t }: BuildContext): Promise<QueryResult> {
      const params = [t.smallTownMinPopulation, t.smallTownMaxPopulation];
      const rows = await db.all(SMALL_EMPLOYMENT_SQL, params);
      const perK = (r: Row) =>
        Math.round((num(r["ft_employees"]) * 10000) / num(r["population"])) / 10;
      const out = ranked(
        "small_town_employees_per_resident",
        rows,
        (r) =>
          num(r["population"]) < t.smallTownMinPopulation
            ? ["small_denominator", `population ${num(r["population"])}`]
            : null,
        (r, rank) => {
          const name = str(r["name"]);
          const state = str(r["state"]);
          const ft = num(r["ft_employees"]);
          const pop = num(r["population"]);
          const avg = Math.round(num(r["avg_per_k"]) * 10) / 10;
          const everyN = Math.round((pop / ft) * 10) / 10;
          return {
            kind: "small_town_employees_per_resident",
            key: str(r["key"]),
            subject: displayGovName(name),
            state,
            population: pop,
            place_ids: [str(r["key"])],
            surprise: perK(r) >= 100 ? 0.95 : 0.75,
            value: perK(r),
            unit: "full-time employees per 1,000 residents",
            headline: `${placeName(name, state).name}: ${count(ft)} full-time employees for ${count(pop)} residents`,
            narration: [
              `${placeAndState(name, state)}, had ${count(ft)} full-time government employees in the Census Bureau's 2022 count, and its government directory lists ${count(pop)} residents as of ${directoryPopulationYear(str(r["key"]))}.`,
              `That is one employee for every ${everyN} residents, or ${perK(r)} for every 1,000.`,
              `The average among ${count(num(r["peer_count"]))} places with ${count(t.smallTownMinPopulation)} to ${count(t.smallTownMaxPopulation - 1)} residents is ${avg}, so this is ${RANK_WORDS[rank]} ratio of them all.`,
              hospitalWords(r) ??
                `A government that runs its own hospital, power company or schools counts those workers too.`,
            ],
            bars: [
              {
                label: placeName(name, state).name,
                value: perK(r),
                display: String(perK(r)),
                highlight: true,
              },
              { label: "Average", value: avg, display: String(avg), highlight: false },
            ],
            bars_title: "Full-time employees per 1,000 residents, March 2022",
            map_states: [state],
            caveat: `Counts as reported to Census; governments that run hospitals, utilities or schools include those staff; ${POPULATION_CAVEAT}`,
            source_label: CENSUS_EMPLOYMENT,
            snapshot_ids: [num(r["snapshot_id"])],
          };
        },
      );
      return { ...out, params };
    },
  },

  town_vs_town_debt: {
    sql: CONTRAST_DEBT_SQL,
    async run(db: FactDb, { t }: BuildContext): Promise<QueryResult> {
      const params = [t.contrastMinPopulation, t.contrastMaxPopulation];
      const rows = await db.all(CONTRAST_DEBT_SQL, params);
      const value = (r: Row) =>
        censusThousandsToDollars(num(r["debt_thousands"])) / num(r["population"]);
      const pairs = sameSizePairs(rows, value, 100, t.contrastPopulationRatio);
      const drafts = pairs.map(({ hi, lo, ratio }) => {
        const state = str(hi["state"]);
        const year = str(hi["data_year"]) || "(year not given)";
        const [a, b] = [
          placeName(str(hi["name"]), state).name,
          placeName(str(lo["name"]), state).name,
        ];
        const sentence = (r: Row) =>
          `${placeName(str(r["name"]), state).name}, with ${count(num(r["population"]))} residents, owed ${spokenMoney(censusThousandsToDollars(num(r["debt_thousands"])))} in long-term debt, about ${spokenMoney(Math.round(value(r)))} per resident.`;
        return {
          kind: "town_vs_town_debt" as const,
          key: [str(hi["key"]), str(lo["key"])].sort().join("-"),
          subject: `${a} vs ${b}`,
          state,
          population: Math.max(num(hi["population"]), num(lo["population"])),
          place_ids: [str(hi["key"]), str(lo["key"])],
          surprise: Math.min(1, 0.5 + Math.log10(ratio) / 4),
          hold: [hi, lo].flatMap((r) => debtHold(r, t.maxSurveyJump) ?? []).join("; ") || undefined,
          value: Math.round(ratio),
          unit: "times the debt per resident",
          headline: `Similar size, ${count(Math.round(ratio))} times the debt: ${a} vs ${b}`,
          narration: [
            `${a} and ${b}, ${stateName(state).replace(/^the /, "")}, are about the same size, and ${a} owes ${count(Math.round(ratio))} times as much debt per resident.`,
            `${sentence(hi)} That is from the Census Bureau's ${year} finance survey.`,
            sentence(lo),
            `Debt follows what a place builds and runs, like a water plant, a hospital or an arena, so the bigger number is not automatically the worse one.`,
          ],
          bars: [hi, lo].map((r, i) => ({
            label: placeName(str(r["name"]), state).name,
            value: Math.round(value(r)),
            display: displayMoney(Math.round(value(r))),
            highlight: i === 0,
          })),
          bars_title: `Long-term debt per resident, ${year} Census survey`,
          map_states: [state],
          caveat: `Census unit figures; ${POPULATION_CAVEAT}`,
          source_label: CENSUS_FINANCE,
          snapshot_ids: [...new Set([num(hi["snapshot_id"]), num(lo["snapshot_id"])])],
        };
      });
      return { drafts, rejected: [], params };
    },
  },

  town_vs_town_employees: {
    sql: CONTRAST_EMPLOYMENT_SQL,
    async run(db: FactDb, { t }: BuildContext): Promise<QueryResult> {
      const params = [t.contrastMinPopulation, t.contrastMaxPopulation];
      const rows = await db.all(CONTRAST_EMPLOYMENT_SQL, params);
      const perK = (r: Row) => (num(r["ft_employees"]) * 1000) / num(r["population"]);
      const pairs = sameSizePairs(rows, perK, 1, t.contrastPopulationRatio);
      const drafts = pairs.map(({ hi, lo, ratio }) => {
        const state = str(hi["state"]);
        const [a, b] = [
          placeName(str(hi["name"]), state).name,
          placeName(str(lo["name"]), state).name,
        ];
        const sentence = (r: Row) =>
          `${placeName(str(r["name"]), state).name} has ${count(num(r["population"]))} residents and ${count(num(r["ft_employees"]))} full-time government employees, ${oneDecimal(perK(r))} for every 1,000 residents.`;
        return {
          kind: "town_vs_town_employees" as const,
          key: [str(hi["key"]), str(lo["key"])].sort().join("-"),
          subject: `${a} vs ${b}`,
          state,
          population: Math.max(num(hi["population"]), num(lo["population"])),
          place_ids: [str(hi["key"]), str(lo["key"])],
          surprise: Math.min(1, 0.5 + Math.log10(ratio) / 3),
          value: Math.round(ratio),
          unit: "times the employees per resident",
          headline: `Similar size, ${count(Math.round(ratio))} times the staff: ${a} vs ${b}`,
          narration: [
            `${a} and ${b}, ${stateName(state).replace(/^the /, "")}, are about the same size, and ${a} has ${count(Math.round(ratio))} times as many government workers per resident.`,
            `${sentence(hi)} That is the Census Bureau's count for March 2022.`,
            sentence(lo),
            hospitalWords(hi) ??
              `The difference is usually what the government runs itself, like a hospital, a power company or schools, rather than how it is managed.`,
          ],
          bars: [hi, lo].map((r, i) => ({
            label: placeName(str(r["name"]), state).name,
            value: Math.round(perK(r) * 10) / 10,
            display: oneDecimal(perK(r)),
            highlight: i === 0,
          })),
          bars_title: "Full-time employees per 1,000 residents, March 2022",
          map_states: [state],
          caveat: `Counts as reported to Census; governments that run hospitals, utilities or schools include those staff; ${POPULATION_CAVEAT}`,
          source_label: CENSUS_EMPLOYMENT,
          snapshot_ids: [...new Set([num(hi["snapshot_id"]), num(lo["snapshot_id"])])],
        };
      });
      return { drafts, rejected: [], params };
    },
  },

  water_small_town_violations: {
    sql: SMALL_WATER_SQL,
    async run(db: FactDb, { t }: BuildContext): Promise<QueryResult> {
      const params = [t.waterSmallSystemMinServed, t.smallTownMaxPopulation];
      const rows = await db.all(SMALL_WATER_SQL, params);
      const out = ranked(
        "water_small_town_violations",
        rows,
        () => null,
        (r, rank, kept) => {
          const name = str(r["gov_name"]);
          const tied = kept.some(
            (x) => x !== r && num(x["health_violations_5y"]) === num(r["health_violations_5y"]),
          );
          const state = str(r["state"]);
          const n = num(r["health_violations_5y"]);
          const open = num(r["open_health_violations"]);
          return {
            kind: "water_small_town_violations",
            key: str(r["key"]),
            subject: displayGovName(name),
            state,
            population: num(r["population"]) || null,
            place_ids: [str(r["government_id"])],
            surprise: 0.8,
            value: n,
            unit: "health-based violations in 5 years",
            headline: `${count(n)} health-based water violations in 5 years in ${placeName(name, state).name}`,
            narration: [
              `The water system in ${placeAndState(name, state)}, logged ${count(n)} health-based violations in five years, according to EPA's drinking water records.`,
              `EPA lists the system as ${displayGovName(str(r["system_name"]))}, and it serves about ${count(num(r["population_served"]))} people.`,
              `That is ${tied ? "tied for " : ""}${(RANK_WORDS[rank] ?? "").replace("highest", "most")} among ${count(num(r["peer_count"]))} community water systems in our data that serve at least ${count(t.waterSmallSystemMinServed)} people for a place of under ${count(t.smallTownMaxPopulation)} residents.`,
              `A health-based violation means the water broke a safety limit or missed a required treatment step. ${open > 0 ? `${count(open)} of them are still open in EPA's records.` : "EPA's records show none still open."}`,
            ],
            bars: [],
            bars_title: "",
            map_states: [state],
            caveat:
              "EPA does not name the owning government; the system is matched by its name and the places it serves.",
            source_label: EPA_SDWA,
            snapshot_ids: [num(r["snapshot_id"])],
          };
        },
      );
      return { ...out, params };
    },
  },
} satisfies Record<string, FactQuery>;

/** "1,125 of them work in hospitals it runs." when hospitals are most of the staff; else null. */
function hospitalWords(r: Row): string | null {
  const ft = num(r["ft_employees"]);
  const hosp = num(r["hospital_ft"]);
  if (!(ft > 0) || hosp * 2 < ft) return null;
  return `${count(hosp)} of those full-time employees work in hospitals, the Census Bureau's count shows, so the government runs a hospital.`;
}

/**
 * Same-state pairs of places within `ratioLimit` of each other in population whose `value` is
 * furthest apart (the smaller at least `floor`), best first, no place in two pairs. Rows must
 * carry key, state and population.
 */
export function sameSizePairs(
  rows: Row[],
  value: (r: Row) => number,
  floor: number,
  ratioLimit: number,
  n = FACT_RANKS,
): { hi: Row; lo: Row; ratio: number }[] {
  const byState = new Map<string, Row[]>();
  for (const r of rows) {
    if (!(num(r["population"]) > 0)) continue;
    const s = str(r["state"]);
    byState.set(s, [...(byState.get(s) ?? []), r]);
  }
  const pairs: { hi: Row; lo: Row; ratio: number }[] = [];
  for (const list of byState.values()) {
    list.sort((a, b) => num(a["population"]) - num(b["population"]));
    for (let i = 0; i < list.length; i++) {
      const a = list[i] as Row;
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j] as Row;
        if (num(b["population"]) > num(a["population"]) * ratioLimit) break;
        const [va, vb] = [value(a), value(b)];
        const [hi, lo, vh, vl] = va >= vb ? [a, b, va, vb] : [b, a, vb, va];
        if (vl < floor || vh < vl * 2) continue;
        pairs.push({ hi, lo, ratio: vh / vl });
      }
    }
  }
  pairs.sort((x, y) => y.ratio - x.ratio);
  const used = new Set<string>();
  const out: { hi: Row; lo: Row; ratio: number }[] = [];
  for (const p of pairs) {
    if (out.length >= n) break;
    const [k1, k2] = [str(p.hi["key"]), str(p.lo["key"])];
    if (used.has(k1) || used.has(k2)) continue;
    used.add(k1);
    used.add(k2);
    out.push(p);
  }
  return out;
}

export const FACT_QUERIES: Record<FactKind, FactQuery> = {
  finance_debt_per_resident: {
    sql: FINANCE_SQL,
    async run(db, { t }) {
      const params = [t.financePopulation];
      const rows = await db.all(FINANCE_SQL, params);
      const perResident = (r: Row) =>
        Math.round(censusThousandsToDollars(num(r["debt_thousands"])) / num(r["population"]));
      const out = ranked(
        "finance_debt_per_resident",
        rows,
        (r) =>
          num(r["population"]) < t.financePopulation
            ? ["small_denominator", `population ${num(r["population"])}`]
            : num(r["imputed"]) !== 0 || num(r["reported_item_count"]) === 0
              ? ["imputed", "Census imputed this unit's finances"]
              : null,
        (r, rank, kept) => {
          const subject = displayGovName(str(r["name"]));
          const state = str(r["state"]);
          const debt = censusThousandsToDollars(num(r["debt_thousands"]));
          const value = perResident(r);
          const year = str(r["data_year"]) || "(year not given)";
          return {
            kind: "finance_debt_per_resident",
            key: str(r["key"]),
            subject,
            state,
            population: num(r["population"]),
            place_ids: [str(r["key"])],
            hold: debtHold(r, t.maxSurveyJump),
            value,
            unit: "dollars of long-term debt per resident",
            headline: `${displayMoney(value)} of long-term debt per resident`,
            narration: [
              `${subject}, ${stateName(state)}, owed ${spokenMoney(debt)} in long-term debt, according to the Census Bureau's ${year} survey of government finances.`,
              `That works out to about ${spokenMoney(value)} for each of the ${count(num(r["population"]))} residents the Census Bureau's government directory lists as of ${directoryPopulationYear(str(r["key"]))}.`,
              `Among ${count(num(r["peer_count"]))} city, county and town governments with at least ${count(t.financePopulation)} residents that reported their finances to the Census Bureau, that is ${RANK_WORDS[rank]} debt per resident.`,
              `Long-term debt usually pays for things that last, like water plants, airports, transit and buildings, so a big number is not automatically a bad sign.`,
            ],
            bars: rankBars(
              kept,
              (x) => displayGovName(str(x["name"])),
              perResident,
              displayMoney,
              rank,
            ),
            bars_title: `Long-term debt per resident, ${year} Census survey`,
            map_states: [state],
            caveat:
              "Census unit figures; a government that also runs county services, an airport or a utility carries that debt too.",
            source_label: CENSUS_FINANCE,
            snapshot_ids: [num(r["snapshot_id"])],
          };
        },
      );
      return { ...out, params };
    },
  },

  employment_per_resident: {
    sql: EMPLOYMENT_SQL,
    async run(db, { t }) {
      const params = [t.employmentPopulation];
      const rows = await db.all(EMPLOYMENT_SQL, params);
      const perK = (r: Row) =>
        Math.round((num(r["ft_employees"]) * 10000) / num(r["population"])) / 10;
      const out = ranked(
        "employment_per_resident",
        rows,
        (r) =>
          num(r["population"]) < t.employmentPopulation
            ? ["small_denominator", `population ${num(r["population"])}`]
            : null,
        (r, rank, kept) => {
          const subject = displayGovName(str(r["name"]));
          const state = str(r["state"]);
          const value = perK(r);
          return {
            kind: "employment_per_resident",
            key: str(r["key"]),
            subject,
            state,
            population: num(r["population"]),
            place_ids: [str(r["key"])],
            value,
            unit: "full-time employees per 1,000 residents",
            headline: `${value} full-time employees for every 1,000 residents`,
            narration: [
              `${subject}, ${stateName(state)}, had ${count(num(r["ft_employees"]))} full-time employees in March 2022, according to the Census Bureau's survey of government employment.`,
              `That is about ${value} full-time workers for every 1,000 of the ${count(num(r["population"]))} residents the Census Bureau's government directory lists as of ${directoryPopulationYear(str(r["key"]))}.`,
              `Among ${count(num(r["peer_count"]))} local governments with at least ${count(t.employmentPopulation)} residents and reported counts, that is ${RANK_WORDS[rank]} ratio.`,
              `Governments that run their own schools, hospitals, transit or utilities count those workers too, so the ratio says as much about what a government does as about how big it is.`,
            ],
            bars: rankBars(kept, (x) => displayGovName(str(x["name"])), perK, String, rank),
            bars_title: "Full-time employees per 1,000 residents, March 2022",
            map_states: [state],
            caveat:
              "Counts as reported to Census; governments that run schools or hospitals include those staff.",
            source_label: CENSUS_EMPLOYMENT,
            snapshot_ids: [num(r["snapshot_id"])],
          };
        },
      );
      return { ...out, params };
    },
  },

  permits_most_homes: {
    sql: PERMITS_SQL,
    async run(db) {
      const rows = await db.all(PERMITS_SQL, []);
      const out = ranked(
        "permits_most_homes",
        rows,
        () => null,
        (r, rank, kept) => {
          const subject = displayGovName(str(r["name"]));
          const state = str(r["state"]);
          const units = num(r["units"]);
          const multi = num(r["units_5p"]);
          return {
            kind: "permits_most_homes",
            key: str(r["key"]),
            subject,
            state,
            population: r["population"] === null ? null : num(r["population"]),
            place_ids: [str(r["key"])],
            value: units,
            unit: "new homes authorized by building permits",
            headline: `${count(units)} new homes permitted in ${str(r["period"])}`,
            narration: [
              `In ${str(r["period"])}, ${subject}, ${stateName(state)}, issued building permits for ${count(units)} new homes, according to the Census Bureau's Building Permits Survey.`,
              `${count(multi)} of them are in buildings with five or more homes, like apartments and condos.`,
              `Among ${count(num(r["peer_count"]))} cities, towns, townships and villages that reported all twelve months, that is ${RANK_WORDS[rank]?.replace("highest", "most") ?? ""}.`,
              `A permit is a plan, not a finished house, but it is one of the earliest signs of where the country is building.`,
            ],
            bars: rankBars(
              kept,
              (x) => displayGovName(str(x["name"])),
              (x) => num(x["units"]),
              count,
              rank,
            ),
            bars_title: `New homes permitted, ${str(r["period"])}`,
            map_states: [state],
            caveat:
              "Permits count homes authorized, not built; only places that reported all twelve months are ranked.",
            source_label: CENSUS_BPS,
            snapshot_ids: str(r["snapshot_ids"]).split(",").filter(Boolean).map(Number),
          };
        },
      );
      return { ...out, params: [] };
    },
  },

  water_health_violation_share: {
    sql: WATER_SHARE_SQL,
    async run(db, { t }) {
      const params = [t.waterStateSystems];
      const rows = await db.all(WATER_SHARE_SQL, params);
      const share = (r: Row) => num(r["with_health"]) / num(r["systems"]);
      const pct = (r: Row) => Math.round(share(r) * 100);
      const out = ranked(
        "water_health_violation_share",
        rows,
        (r) =>
          num(r["systems"]) < t.waterStateSystems
            ? ["small_denominator", `${num(r["systems"])} systems`]
            : null,
        (r, rank, kept) => {
          const state = str(r["state"]);
          const name = stateName(state);
          return {
            kind: "water_health_violation_share",
            key: state,
            subject: name,
            state,
            value: pct(r),
            unit: "percent of community water systems",
            headline: `${pct(r)}% of community water systems in ${name.replace(/^the /, "")} had a health-based violation in 5 years`,
            narration: [
              `In ${name}, ${count(num(r["with_health"]))} of ${count(num(r["systems"]))} active community water systems had at least one health-based violation in the past five years, according to EPA's drinking water records.`,
              `That is ${pct(r)} percent, ${RANK_WORDS[rank]} share among the ${count(num(r["peer_count"]))} states with at least ${count(t.waterStateSystems)} systems.`,
              `A health-based violation means the water broke a safety limit or a required treatment step was missed. Many are fixed quickly, and a tiny system counts the same as a big city's.`,
              `You can look up your own water system in EPA's records by name.`,
            ],
            bars: rankBars(
              kept,
              (x) => str(x["state"]),
              (x) => pct(x),
              (v) => `${v}%`,
              rank,
            ),
            bars_title: "Community water systems with a health-based violation, 5 years",
            map_states: [state],
            caveat: "Counts systems, not people; a violation may already be resolved.",
            source_label: EPA_SDWA,
            snapshot_ids: [num(r["snapshot_id"])],
          };
        },
      );
      return { ...out, params };
    },
  },

  water_lead_above_action_level: {
    sql: `${LEAD_SQL};\n${LEAD_DROPPED_SQL}`,
    async run(db, { t, asOf }) {
      // The window is in the SQL so that many implausible rows ranking first cannot crowd out
      // every real result; the guards below still check each row that comes back.
      const [floor, ceiling] = leadSampleWindow(asOf);
      const params = [
        t.leadSystemPopulation,
        LEAD_ACTION_LEVEL_MG_L,
        LEAD_90TH_MAX_PLAUSIBLE_MG_L,
        floor,
        ceiling,
      ];
      const rows = [
        ...(await db.all(LEAD_DROPPED_SQL, params)),
        ...(await db.all(LEAD_SQL, params)),
      ];
      const rejected: FactRejection[] = [];
      const drafts: Draft[] = [];
      for (const r of rows) {
        const mgL = num(r["lead_90th_mg_l"]);
        const key = str(r["key"]);
        const date = r["lead_90th_date"] === null ? null : str(r["lead_90th_date"]);
        if (isLeadUnitError(mgL)) {
          rejected.push({
            kind: "water_lead_above_action_level",
            key,
            reason: "unit_error",
            detail: `${mgL} mg/L`,
          });
          continue;
        }
        if (!isRecentLeadSample(date, asOf)) {
          rejected.push({
            kind: "water_lead_above_action_level",
            key,
            reason: "stale",
            detail: `sample period ${date ?? "undated"}`,
          });
          continue;
        }
        if (drafts.length >= FACT_RANKS) continue;
        const subject = displayGovName(str(r["gov_name"]));
        const state = str(r["state"]);
        const ppb = Math.round(mgL * 10000) / 10;
        drafts.push({
          kind: "water_lead_above_action_level",
          key,
          subject,
          state,
          population: num(r["population_served"]),
          value: ppb,
          unit: "parts per billion of lead, 90th percentile",
          headline: `${ppb} parts per billion of lead at the 90th percentile`,
          narration: [
            `${subject}, ${stateName(state)}: the newest lead result in EPA's records for its water system, listed as ${displayGovName(str(r["system_name"]))}, is ${ppb} parts per billion at the 90th percentile.`,
            `That means one in ten homes sampled had at least that much lead in their tap water.`,
            `EPA's action level is 15 parts per billion. Above it, a system has to take steps such as treating its water to be less corrosive and telling its customers.`,
            `The sampling period ${(date ?? "") > asOf ? "runs through" : "ended"} ${dateWords(date ?? "")}, and the system serves about ${count(num(r["population_served"]))} people.`,
          ],
          bars: [
            { label: "This result", value: ppb, display: `${ppb} ppb`, highlight: true },
            { label: "EPA action level", value: 15, display: "15 ppb", highlight: false },
          ],
          bars_title: "Lead, 90th percentile of homes sampled",
          map_states: [state],
          caveat:
            "EPA does not name the owning government; the system is matched by its name and the places it serves.",
          source_label: EPA_SDWA,
          snapshot_ids: [num(r["snapshot_id"])],
        });
      }
      return { drafts, rejected, params };
    },
  },

  opioid_paid_national: {
    sql: OPIOID_SETTLEMENTS_SQL,
    async run(db) {
      const rows = await db.all(OPIOID_SETTLEMENTS_SQL, []);
      if (rows.length === 0) return { drafts: [], rejected: [], params: [] };
      const dollars = (r: Row) => num(r["paid_cents"]) / 100;
      const total = rows.reduce((s, r) => s + dollars(r), 0);
      const dates = [...new Set(rows.map((r) => str(r["as_of"])))].sort();
      const asOfWords =
        dates.length === 1
          ? dateWords(dates[0] ?? "")
          : `${dateWords(dates[0] ?? "")} to ${dateWords(dates[dates.length - 1] ?? "")}`;
      const settlementName = (r: Row) => {
        const s = str(r["settlement"]);
        return s.charAt(0).toUpperCase() + s.slice(1);
      };
      const top = rows[0] as Row;
      return {
        params: [],
        rejected: [],
        drafts: [
          {
            kind: "opioid_paid_national",
            key: dates[dates.length - 1] ?? "",
            subject: "National opioid settlements",
            state: null,
            value: total,
            unit: "dollars paid",
            headline: `${displayMoney(total)} paid out under ${rows.length} national opioid settlements`,
            narration: [
              `Companies sued over the opioid crisis have paid out ${spokenMoney(total)} under ${rows.length} national opioid settlements, according to the settlement administrator's payment dashboards as of ${asOfWords}.`,
              `The largest is the ${settlementName(top).toLowerCase()} settlement, at ${spokenMoney(dollars(top))}.`,
              `The money goes to states, counties and cities, which agreed to spend most of it on fighting the opioid crisis, such as treatment, prevention and recovery.`,
              `Many local governments post what they received and how they spent it, so check your own county's opioid settlement page.`,
            ],
            bars: rows.map((r, i) => ({
              label: settlementName(r),
              value: dollars(r),
              display: displayMoney(dollars(r)),
              highlight: i === 0,
            })),
            bars_title: `Paid by settlement, as of ${asOfWords}`,
            map_states: [],
            caveat:
              "Totals paid to states and their eligible local governments, as the dashboards report.",
            source_label: OPIOID_DASHBOARDS,
            snapshot_ids: [...new Set(rows.map((r) => num(r["snapshot_id"])))],
          },
        ],
      };
    },
  },

  opioid_paid_state: {
    sql: OPIOID_STATE_SQL,
    async run(db) {
      const rows = await db.all(OPIOID_STATE_SQL, []);
      const dollars = (r: Row) => num(r["paid_cents"]) / 100;
      const out = ranked(
        "opioid_paid_state",
        rows,
        () => null,
        (r, rank, kept) => {
          const name = str(r["state_name"]);
          const code = stateCodeFromName(name);
          const value = dollars(r);
          return {
            kind: "opioid_paid_state",
            key: name,
            subject: name,
            state: code,
            value,
            unit: "dollars paid",
            headline: `${displayMoney(value)} in opioid settlement payments to ${name}`,
            narration: [
              `${name} and its eligible local governments have been paid ${spokenMoney(value)} under ${num(r["settlements"])} national opioid settlements, according to the settlement administrator's dashboards as of ${dateWords(str(r["as_of"]))}.`,
              `That is ${RANK_WORDS[rank]} total among the ${count(num(r["peer_count"]))} states and territories on the dashboards.`,
              `Bigger states get more because the shares are based on things like population and the toll of the opioid crisis there.`,
              `Ask your county or city what it has received and what it is paying for.`,
            ],
            bars: rankBars(kept, (x) => str(x["state_name"]), dollars, displayMoney, rank),
            bars_title: "Paid under national opioid settlements",
            map_states: code ? [code] : [],
            caveat:
              "Dashboard totals for the state and its local governments; states that settled some cases on their own appear on fewer dashboards.",
            source_label: OPIOID_DASHBOARDS,
            snapshot_ids: str(r["snapshot_ids"]).split(",").filter(Boolean).map(Number),
          };
        },
      );
      return { ...out, params: [] };
    },
  },

  agenda_keyword: {
    sql: AGENDA_HITS_SQL,
    async run(db, ctx) {
      const { t } = ctx;
      const drafts: Draft[] = [];
      const rejected: FactRejection[] = [];
      const asked: (string | number)[] = AGENDA_KEYWORDS.flatMap((kw) => {
        const n: readonly string[] = kw.needles;
        return [kw.key, n[0] ?? kw.key, n[1] ?? n[0] ?? kw.key, n[2] ?? n[0] ?? kw.key];
      });
      asked.push(...AGENDA_LIKE_PATTERNS);
      const { rows: hits, params } = await scanAgenda(db, ctx, AGENDA_HITS_SQL, asked);
      const summaries = new Map(
        AGENDA_KEYWORDS.map((kw) => [
          kw.key,
          agendaSummary(hits.filter((r) => str(r["key"]) === kw.key)),
        ]),
      );
      for (const kw of AGENDA_KEYWORDS) {
        const summary = summaries.get(kw.key);
        const items = summary?.items ?? 0;
        const governments = summary?.governments ?? 0;
        if (!summary || governments < t.agendaGovernments) {
          rejected.push({
            kind: "agenda_keyword",
            key: kw.key,
            reason: "too_few_places",
            detail: `${governments} governments`,
          });
          continue;
        }
        const examples = summary?.examples ?? [];
        let example: { row: Row; title: string } | null = null;
        for (const row of examples) {
          const title = scrubAgendaTitle(str(row["title"]));
          if (personalInfoReasons(title).length > 0) {
            rejected.push({
              kind: "agenda_keyword",
              key: `${kw.key}:item:${str(row["id"])}`,
              reason: "personal_info",
              detail: personalInfoReasons(title).join(","),
            });
            continue;
          }
          if (title.length > AGENDA_EXAMPLE_MAX_CHARS || title.length < 12) continue;
          example = { row, title };
          break;
        }
        const states = summary.states;
        const statesWords = states.length === 1 ? "one state" : `${count(states.length)} states`;
        const narration = [
          `Since ${dateWords(summary.first_date)}, ${count(items)} agenda items in ${count(governments)} local governments across ${statesWords} have mentioned ${kw.label}, in the city, county and town meeting agendas Open Data Works reads.`,
        ];
        if (example) {
          narration.push(
            `One example, from ${displayGovName(str(example.row["name"]))}, ${stateName(str(example.row["state"]))}: ${example.title.replace(/[.;:,]+$/, "")}.`,
          );
        }
        narration.push(
          `Agendas are where local decisions start, and anyone can read them before the meeting and show up to speak.`,
          `We only read governments that post agendas on Legistar, CivicClerk or eScribe, so across the whole country the real number is higher.`,
        );
        const latestRow = examples[0];
        drafts.push({
          kind: "agenda_keyword",
          key: kw.key,
          params,
          subject: "In city, county and town meeting agendas",
          state: null,
          value: governments,
          unit: "local governments",
          headline: `${count(governments)} local governments put ${kw.label} on the agenda`,
          narration,
          bars: [],
          bars_title: "",
          map_states: states.filter((s) => s in US_STATE_TILES),
          caveat: "Agenda titles only; examples are shown without any private person's name.",
          source_label: AGENDAS,
          snapshot_ids: example
            ? [num(example.row["snapshot_id"])]
            : latestRow
              ? [num(latestRow["snapshot_id"])]
              : [],
        });
      }
      return { drafts, rejected, params };
    },
  },
  ...PLACE_QUERIES,
};

// ---------------------------------------------------------------- finder

export interface FindFactsOptions {
  /** YYYY-MM-DD the facts describe; defaults to today (UTC). */
  asOf?: string;
  kinds?: FactKind[];
  thresholds?: Partial<FactThresholds>;
  /** Waits between statements; tests replace it. */
  sleep?: (ms: number) => Promise<void>;
}
export interface FindFactsResult {
  as_of: string;
  facts: Fact[];
  rejected: FactRejection[];
  /**
   * Kinds whose queries failed: the other kinds still answer, except after D1 was strained. Then
   * nothing more is asked, and each kind left says NOT_RUN.
   */
  errors: { kind: FactKind | "sources"; error: string }[];
}

async function sourcesFor(db: FactDb, ids: number[]): Promise<Map<number, FactSource>> {
  const map = new Map<number, FactSource>();
  const unique = [...new Set(ids)].filter((n) => Number.isInteger(n));
  for (let i = 0; i < unique.length; i += 90) {
    const chunk = unique.slice(i, i + 90);
    const rows = await db.all(
      `SELECT id, source, source_url, r2_key, fetched_at FROM source_snapshots
       WHERE id IN (${chunk.map(() => "?").join(", ")})`,
      chunk,
    );
    for (const r of rows) {
      map.set(num(r["id"]), {
        snapshot_id: num(r["id"]),
        source: str(r["source"]),
        source_url: str(r["source_url"]),
        r2_key: str(r["r2_key"]),
        fetched_at: str(r["fetched_at"]),
      });
    }
  }
  return map;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\d?\./, "");
  } catch {
    return url;
  }
}

/**
 * Runs the fact queries (all, or `kinds`), applies the guards and attaches every source. It rests
 * between statements (pacedDb), so all kinds take well over half a minute on live data.
 */
export async function findFacts(
  d1: D1Database,
  opts: FindFactsOptions = {},
): Promise<FindFactsResult> {
  const asOf = opts.asOf ?? new Date().toISOString().slice(0, 10);
  const t = { ...DEFAULT_FACT_THRESHOLDS, ...opts.thresholds };
  const kinds = opts.kinds ?? [...FACT_KINDS];
  const cache = new Map<string, Promise<unknown>>();
  const db = pacedDb(d1, opts.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms))));
  const drafts: { draft: Draft; params: (string | number)[] }[] = [];
  const rejected: FactRejection[] = [];
  const errors: FindFactsResult["errors"] = [];
  const sources = new Map<number, FactSource>();
  for (const kind of kinds) {
    if (db.stopped()) {
      errors.push({ kind, error: NOT_RUN });
      continue;
    }
    let ids: number[] = [];
    try {
      const res = await FACT_QUERIES[kind].run(db, { asOf, t, cache });
      for (const d of res.drafts) drafts.push({ draft: d, params: d.params ?? res.params });
      rejected.push(...res.rejected);
      ids = res.drafts.flatMap((d) => d.snapshot_ids).filter((id) => !sources.has(id));
    } catch (err) {
      errors.push({ kind, error: err instanceof Error ? err.message : String(err) });
    }
    try {
      // Kind by kind, so an overload later does not cost the facts found before it.
      for (const [id, source] of await sourcesFor(db, ids)) sources.set(id, source);
    } catch (err) {
      // No citation, no fact: these drafts are then rejected below as no_source.
      errors.push({ kind: "sources", error: err instanceof Error ? err.message : String(err) });
    }
  }
  const facts: Fact[] = [];
  for (const { draft, params } of drafts) {
    const found = draft.snapshot_ids.map((id) => sources.get(id));
    if (found.length === 0 || found.some((s) => s === undefined)) {
      rejected.push({
        kind: draft.kind,
        key: draft.key,
        reason: "no_source",
        detail: `snapshots ${draft.snapshot_ids.join(",") || "none"} not registered`,
      });
      continue;
    }
    const cited = found as FactSource[];
    const fetched = cited.map((s) => s.fetched_at.slice(0, 10)).sort();
    const hosts = [...new Set(cited.map((s) => hostOf(s.source_url)))].slice(0, 2).join(", ");
    const profile = KIND_PROFILES[draft.kind];
    facts.push({
      ...draft,
      shape: profile.shape,
      table: profile.table,
      population: draft.population ?? null,
      surprise: draft.surprise ?? profile.surprise,
      specificity: profile.specificity,
      place_ids: draft.place_ids ?? [],
      id: `${draft.kind}:${draft.key}`,
      sql: FACT_QUERIES[draft.kind].sql,
      params,
      sources: cited,
      source_line: `Source: ${draft.source_label} (${hosts}), retrieved ${fetched[fetched.length - 1] ?? ""}`,
      dataset_link: DATASET_LINK_PLACEHOLDER,
    });
  }
  return { as_of: asOf, facts, rejected, errors };
}

/**
 * Picks up to `n` facts for the day's videos, one kind at a time in turn (so a run of days is not
 * all debt rankings), skipping facts already used.
 */
export function pickFacts<T extends Pick<Fact, "id" | "kind" | "hold">>(
  facts: T[],
  n: number,
  used: ReadonlySet<string> = new Set(),
): T[] {
  const queues = new Map<string, T[]>();
  for (const f of facts) {
    if (used.has(f.id) || f.hold) continue;
    const q = queues.get(f.kind) ?? [];
    q.push(f);
    queues.set(f.kind, q);
  }
  const out: T[] = [];
  while (out.length < n && [...queues.values()].some((q) => q.length > 0)) {
    for (const q of queues.values()) {
      const next = q.shift();
      if (next && out.length < n) out.push(next);
    }
  }
  return out;
}
