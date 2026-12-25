/**
 * One section of a government's page: its shape, how it says where its rows come from, and what an
 * empty one says. Shared by public-site.ts (the profile) and numbers.ts (the dataset registry).
 * @module
 */
import type { WastewaterBundle } from "./epa-wastewater.js";
import type { GrantBundle } from "./federal-grants.js";
import type { BridgeBundle } from "./nbi.js";
import type { ElectricBundle } from "./city-electric.js";
import type { TransitBundle } from "./city-transit.js";
import type { HudBundle } from "./hud-allocations.js";
import type { LibraryBundle } from "./libraries.js";
import type { CaliforniaReturnsBundle } from "./california-returns.js";
import type { CensusPensionBundle } from "./census-pensions.js";
import type { PensionBundle } from "./pensions.js";
import type { PropertyTaxBundle } from "./property-tax.js";
import type { TurnoutBundle } from "./voter-turnout.js";
import { STATE_NAMES } from "./website-assess.js";

export type Cell = string | number | null;
export type Row = Record<string, Cell>;

/** National files small enough to ship with the api instead of living in D1. */
export interface BundledFiles {
  bridges?: BridgeBundle;
  grants?: GrantBundle;
  turnout?: TurnoutBundle;
  libraries?: LibraryBundle;
  electric?: ElectricBundle;
  transit?: TransitBundle;
  property_tax?: PropertyTaxBundle;
  pensions?: PensionBundle;
  census_pensions?: CensusPensionBundle;
  /** California's own plans, on the same card as the survey. */
  california_returns?: CaliforniaReturnsBundle;
  /** A line on the Federal grants card, not a card of its own. */
  hud?: HudBundle;
  /** Read from R2 (stored-files.ts): absent until its file is stored, and then nothing is shown. */
  wastewater?: WastewaterBundle;
}

export interface Section {
  id: string;
  title: string;
  /** "data": rows below. "none": nothing recorded, `checked` says what was looked at. */
  status: "data" | "none";
  source: string;
  /** Date of the snapshot or check the rows come from (YYYY-MM-DD), when known. */
  source_date: string | null;
  /** What was checked, for an empty section. */
  checked: string | null;
  note: string | null;
  rows: Row[];
  /**
   * How we hold this section's facts: `read` (we copied the records and keep the source),
   * `linked` (we found the page and link to it; we have not read it), or null (neither applies).
   */
  holding: Holding | null;
  /** What the section is not, where it matters ("From the Census, not the city's own budget."). */
  not_from: string | null;
  /** Meetings only: the full count and where all of them live. */
  total?: number;
  all_url?: string | null;
  /** Meetings only: one entry per board, most meetings first. */
  bodies?: MeetingBody[];
  /** Meetings only: one entry per meeting platform we read for this government. */
  sources?: MeetingSourceSummary[];
  /** Meetings only: boards with nothing in QUIET_DAYS while another board or source is current. */
  quiet?: QuietBody[];
  /** Meetings only: what is scheduled ahead. */
  upcoming?: UpcomingSummary;
  /**
   * Meetings only: the latest meetings listed on the government's own website, when we hold none
   * from a platform (`status` is then "none"); null otherwise.
   */
  own_site?: OwnSiteMeetings | null;
}

/** Meetings read from a government's own meetings page. Board and title are left out: unchecked. */
export interface OwnSiteMeetings {
  /** The pages that list the meetings below, each with the day we read it. */
  pages: { url: string; read_at: string | null }[];
  meetings: OwnSiteMeeting[];
}

export interface OwnSiteMeeting {
  date: string;
  agenda_url: string | null;
  minutes_url: string | null;
  video_url: string | null;
  /** Dated after today. */
  upcoming: boolean;
  /** How it was checked: MEETING_READINGS (meetings-links.ts). */
  reading: string;
  /** The oldest day its links were checked (YYYY-MM-DD). */
  links_checked_on: string;
}

export type Holding = "read" | "linked";

/** One board's meetings across every source (names folded with meetingBodyKey). */
export interface MeetingBody {
  name: string;
  /** Meetings held (dated today or earlier). */
  held: number;
  /** First and last held meeting (YYYY-MM-DD); null when none is held yet. */
  first: string | null;
  last: string | null;
  /** Meetings scheduled in the next UPCOMING_WINDOW_DAYS days, and the next one at all. */
  upcoming: number;
  next: string | null;
  /** Platforms the board's meetings were read from. */
  platforms: string[];
  /** True when the name reads as the government's own council or board. */
  governing: boolean;
}

export interface MeetingSourceSummary {
  platform: string;
  /** The platform's name for people (PLATFORM_NAMES). */
  platform_name: string;
  host: string | null;
  portal_url: string;
  /** Meetings we publish from this source. */
  held: number;
  /** Date of the last read that worked (YYYY-MM-DD). */
  read_at: string | null;
  /** Said when new meetings may be missing (meetings-summary.ts lateNote), else null. */
  late_note: string | null;
  /** Last held meeting from this source. */
  last: string | null;
  /**
   * Set (to its last held meeting) when this source has nothing in QUIET_DAYS while another source
   * is current: a source the government replaced. The page keeps it listed, marked "no longer
   * updated since".
   */
  quiet_since: string | null;
  /** Boards this source has gone quiet on while another source still has them. */
  stale_bodies: { name: string; last: string }[];
}

export interface QuietBody {
  name: string;
  last: string;
  governing: boolean;
}

export interface UpcomingSummary {
  /** Meetings in the next `window_days` days. */
  count: number;
  window_days: number;
  next_date: string | null;
  next_body: string | null;
}

export const SECTION_IDS = [
  "website",
  "site_map",
  "meetings",
  "officials",
  "finance",
  "employment",
  "building_permits",
  "bridges",
  "federal_grants",
  "drinking_water",
  "sewage_plants",
  "opioid_payments",
  "voter_turnout",
  "public_libraries",
  "electric_utility",
  "public_transit",
  "property_tax",
  "pensions",
  "pension_investments",
] as const;
export type SectionId = (typeof SECTION_IDS)[number];

/** Sections of number datasets that are not public yet (NUMBER_DRAFTS in numbers.ts). */
export const DRAFT_SECTION_IDS = [] as const;
/** A public section, or a draft number dataset's. */
export type NumberSectionId = [...typeof SECTION_IDS, ...typeof DRAFT_SECTION_IDS][number];

export const day = (s: string | null | undefined): string | null => (s ? s.slice(0, 10) : null);

export function section(
  id: NumberSectionId,
  title: string,
  source: string,
  sourceDate: string | null,
  rows: Row[],
  checked: string,
  extra: Partial<Section> = {},
): Section {
  return {
    id,
    title,
    status: rows.length ? "data" : "none",
    source,
    source_date: sourceDate,
    checked: rows.length ? null : checked,
    note: null,
    holding: rows.length ? (SECTION_HOLDING[id] ?? null) : null,
    not_from: rows.length ? (SECTION_NOT_FROM[id] ?? null) : null,
    rows,
    ...extra,
  };
}

/** How each section holds its facts when it has rows (Section.holding). */
export const SECTION_HOLDING: Partial<Record<NumberSectionId, Holding>> = {
  site_map: "linked",
  meetings: "read",
  officials: "read",
  finance: "read",
  employment: "read",
  building_permits: "read",
  bridges: "read",
  federal_grants: "read",
  drinking_water: "read",
  sewage_plants: "read",
  opioid_payments: "read",
  voter_turnout: "read",
  public_libraries: "read",
  electric_utility: "read",
  public_transit: "read",
  property_tax: "read",
  pensions: "read",
  pension_investments: "read",
};

/** What a section is not, where a reader could take it for something else (Section.not_from). */
export const SECTION_NOT_FROM: Partial<Record<NumberSectionId, string>> = {
  site_map: "We found these pages and link to them; we have not read them.",
  officials:
    "As each source listed them on the day we read it. Someone may have left office since.",
  finance: "From the Census survey of government finances, not the government's own budget.",
  employment: "From the Census survey of public employment, not the government's payroll records.",
  building_permits: "From the Census permits survey, not the government's own permit office.",
  bridges: "From the federal bridge inventory, not the government's own inspection reports.",
  federal_grants: "From federal records of grants, not the government's own books.",
  drinking_water: "From the EPA's records, not the water system's own reports.",
  sewage_plants: "From the EPA's permit records, not the government's own reports.",
  opioid_payments:
    "From the settlement administrators' payment tables, not the government's books.",
  voter_turnout: "From a federal survey of election offices, not the official election results.",
  public_libraries: "From a federal survey of public libraries, not the library's own reports.",
  electric_utility: "From a federal survey of electric utilities, not the utility's own reports.",
  public_transit: "From a federal database of transit agencies, not the agency's own reports.",
  property_tax: "From the state's file of local property taxes, not the government's own budget.",
  pensions: "From the state's file of local pensions, not the plans' own reports.",
  pension_investments:
    "From a federal survey of pension plans, and in California also the state's files, not the plans' own reports.",
};

interface Rows<T> {
  results: T[];
}
export const rowsOf = <T>(r: unknown): T[] => (r as Rows<T> | undefined)?.results ?? [];

export function stateName(code: string): string {
  const n = STATE_NAMES[code];
  return n ? n.replace(/(^|\s)([a-z])/g, (_m, p: string, c: string) => p + c.toUpperCase()) : code;
}
