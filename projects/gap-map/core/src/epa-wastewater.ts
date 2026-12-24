/**
 * Sewage treatment plants and their pollution record, from EPA's ICIS-NPDES bulk file (public
 * domain; echo.epa.gov, refreshed weekly). scripts/load-wastewater.mjs stores the zip raw, joins
 * each permit to the government that holds it, and writes workers/api/src/data/wastewater.json,
 * which ships with the api (no D1 table). docs/research/wastewater/README.md has the counts and
 * the checks.
 *
 * What is counted: active individual discharge permits of public sewage plants (POTW), and of other
 * holders whose main business is sewage (SIC 4952): utilities, mobile home parks, camps, homes.
 *
 * EPA counts, per plant and quarter, results over a permit limit (NUME90Q) and late or missing
 * reports (NUMD8090Q). They mean different things and are never added together. Quarters are
 * federal fiscal quarters: 20264 is July to September 2026.
 *
 * The join never guesses: the permit holder's own name must be a government in the plant's county.
 * A plant held by a district, an authority or a company is listed under its county instead, with the
 * holder's name as published.
 * @module
 */
import { TAKEDOWN_MASK } from "./takedowns.js";
import {
  type GovernmentIndex,
  type MatchGovernment,
  buildGovernmentIndex,
  matchWaterSystem,
  parseSystemName,
} from "./epa-water.js";
import { type GrantGovernment, createGrantMatcher } from "./federal-grants.js";

/** Source id in `source_snapshots.source` (stored through the research archive). */
export const WASTEWATER_SOURCE = "epa_npdes";
export const WASTEWATER_URL = "https://echo.epa.gov/files/echodownloads/npdes_downloads.zip";
/** Largest file the archive takes for this source (the December 2026 zip is 362 MB). */
export const WASTEWATER_MAX_BYTES = 1024 * 1024 * 1024;
/** The file this module builds, which the page reads from R2: holders' names stay out of git. */
export const WASTEWATER_BUILT_SOURCE = "epa_npdes_built";
export const WASTEWATER_BUILT_MAX_BYTES = 16 * 1024 * 1024;
/** Raise it with any change to what the built file says for the same EPA file. */
export const WASTEWATER_BUILD = 2;
export const WASTEWATER_LABEL = "EPA wastewater discharge permits (ICIS-NPDES)";
export const WASTEWATER_PAGE_URL = "https://echo.epa.gov/tools/data-downloads";

/** The files inside the zip the loader reads, with the columns it needs. */
export const WASTEWATER_FILES = {
  sics: { name: "NPDES_SICS.csv", columns: ["NPDES_ID", "SIC_CODE", "PRIMARY_INDICATOR_FLAG"] },
  permits: {
    name: "ICIS_PERMITS.csv",
    columns: [
      "EXTERNAL_PERMIT_NMBR",
      "VERSION_NMBR",
      "FACILITY_TYPE_INDICATOR",
      "PERMIT_TYPE_CODE",
      "PERMIT_STATUS_CODE",
      "PERMIT_NAME",
    ],
  },
  facilities: {
    name: "ICIS_FACILITIES.csv",
    columns: [
      "NPDES_ID",
      "FACILITY_TYPE_CODE",
      "FACILITY_NAME",
      "COUNTY_CODE",
      "STATE_CODE",
      "ZIP",
    ],
  },
  history: {
    name: "NPDES_QNCR_HISTORY.csv",
    columns: ["NPDES_ID", "YEARQTR", "NUME90Q", "NUMD8090Q"],
  },
} as const;

/** Industry code: sewerage systems. */
export const SEWAGE_SIC = "4952";
/** What EPA counts as active: effective, continued, or expired and not yet renewed. */
const ACTIVE = new Set(["EFF", "ADC", "EXP"]);

/** Three years of quarters. */
export const WASTEWATER_QUARTERS = 12;
/** Reports for a quarter come in for weeks after it ends. */
const SETTLE_DAYS = 75;

/** The last day of a federal fiscal quarter: 20264 → 2026-09-30, 20261 → 2025-12-31. */
export function fiscalQuarterEnd(yearQuarter: string): string {
  const year = Number(yearQuarter.slice(0, 4));
  const end = {
    1: `${year - 1}-12-31`,
    2: `${year}-03-31`,
    3: `${year}-06-30`,
    4: `${year}-09-30`,
  }[Number(yearQuarter[4])];
  if (!/^\d{5}$/.test(yearQuarter) || !end) throw new Error(`not a quarter: ${yearQuarter}`);
  return end;
}

const previousQuarter = (q: string): string =>
  q[4] === "1" ? `${Number(q.slice(0, 4)) - 1}4` : `${q.slice(0, 4)}${Number(q[4]) - 1}`;

/** The newest 12 quarters, oldest first, that had ended 75 days before the file was made. */
export function wastewaterQuarters(fileDate: string): string[] {
  const settled = new Date(Date.parse(`${fileDate}T00:00:00Z`) - SETTLE_DAYS * 86_400_000)
    .toISOString()
    .slice(0, 10);
  let q = `${Number(fileDate.slice(0, 4)) + 1}4`;
  while (fiscalQuarterEnd(q) > settled) q = previousQuarter(q);
  const quarters = [q];
  while (quarters.length < WASTEWATER_QUARTERS) quarters.unshift(previousQuarter(quarters[0]!));
  return quarters;
}

export interface SewagePermit {
  id: string;
  /** The plant, as published. */
  name: string;
  /** Who holds the permit, as published. */
  holder: string;
  state: string;
  /** State + county FIPS, or "" when EPA lists none. */
  county: string;
  /** Holders named on the permit's past terms, newest first. */
  past?: readonly string[];
  /** The county most sites in the plant's ZIP code are in, when EPA lists the plant in another. */
  zip_county?: string;
  /** EPA's owner code: CTG city, CNG county, MWD public sewage plant, POF private, COR company ... */
  owner: string;
}

/** Industry codes EPA's sewage flag is wrong for: water supply, landfills, swimming pools. */
const NOT_SEWAGE_SIC = new Set(["4941", "4953", "7999"]);
/**
 * An individual discharge permit is two letters and seven digits. Other series share the type code:
 * sludge (UTL), reuse on land (GAU, MEU), industrial pretreatment (AZPT), storm water (KSR).
 */
const DISCHARGE_ID = /^[A-Z]{2}\d{7}$/;

export const WASTEWATER_MATCH_REASONS = {
  other_holder: "the holder's name is a district, authority, company, person or other body",
  not_found: "no government of that name in the plant's county",
  no_county: "EPA lists no county for the plant",
  not_a_plant:
    "storm water, sewer pipes, drinking water, a landfill or another site, not a sewage plant",
} as const;
export type WastewaterMatchReason = keyof typeof WASTEWATER_MATCH_REASONS;

/**
 * - `holder`: the permit holder's name is the government.
 * - `name`: the holder is only a plant's name, which is the government's.
 * - `utility`: the holder is a water board, utility or authority named for the government. Most are
 *   separate bodies; a few are its own department, and EPA's file does not say which.
 * - `earlier`: the current permit names only the plant, and an earlier one names the government.
 */
export type WastewaterMatch =
  | { government_id: string; how: "holder" | "name" | "utility" | "earlier" }
  | { government_id: null; reason: WastewaterMatchReason };

/** Words for the plant itself, taken off before a name is read. */
const PLANT_WORD =
  "(?:STP|STPS|ADVANCED|WATER RESOURCE|WASTEW\\w*|WW|WASTE|WWTP|WWTF|WWTFS|WWTPS|WWT|WPCP|WPCF|WPCC|WPCA|WPC|WWPCP|WTP|WTF|WRF|WRRF|WRP|WWRF|WWTC|WWTL|WWSL|SWTP|" +
  "POTW|SEWAGE|SEWERAGE|WASTE ?WATER|LAGOONS?|PONDS?|RECLAMATION|RECOVERY|POLLUTION|CONTROL|TREAT\\w*|TREA|" +
  "TRMT|TRTMT|FAC|FACIL\\w*|FA|PLT|PLAN)";
const PLANT = new RegExp(`\\b${PLANT_WORD}\\b`, "g");
/** HIBBING WWTP SOUTH PLANT; ROCKPORT NORTH: which of a city's plants it is. */
const WHICH_PLANT = new RegExp(`\\b${PLANT_WORD}\\b.*$`);
const DIRECTION =
  /[ ,-]+(?:NORTH|SOUTH|EAST|WEST|NORTHEAST|NORTHWEST|SOUTHEAST|SOUTHWEST|MAIN|#? ?\d)$/;
const NOT_A_PLANT = /\bMS4S?\b|\bSTORM ?WATER\b|\bSTORM SEW|\bSEPARATE STORM/;
/** The pipes only, unless the name lists the plant too: MOCCASIN BEND WWTP & COMBINED SEWERS. */
const PIPES =
  /\bCSOS?\b|\bCSS\b|\bCOMBINED (?:SEWER|COLLECTION)|\bCOLLECTION SYSTEM|\bOVERFLOWS?\b/;
const PLANT_NAMED = /\b(?:WWTPS?|WWTF|STP|WPCP|WPCF|WRF|WQCP|TREATMENT (?:PLANT|FACILITY))\b/;
/** Sites EPA files as sewage that are something else, by name or read one by one. */
const OTHER_SITE =
  /\bLANDFILL\b|\bPOTABLE\b|\bREMEDIATION\b|\bGENERATING STATION\b|\bFLEET SERVICES\b|\bRAW WATER\b|\bCOMPOST\b/;
const OTHER_SITES: ReadonlySet<string> = new Set([
  "TX0133531", // the Dallas zoo
  // Drinking water plants. The words alone cannot tell: New Jersey calls sewage plants WTP.
  "NC0089893",
  "PA0037923",
  "PA0086967",
  "PA0096172",
  "PA0097462",
  "OH0088102",
  "PA0051292",
  "PA0098787",
  "PA0216712",
  "TX0141763",
  "TX0146382",
  "VT0001147",
  "WY0056006",
]);
const isPlant = (p: SewagePermit): boolean => {
  const text = `${p.name} ${p.holder}`.toUpperCase();
  if (OTHER_SITES.has(p.id) || OTHER_SITE.test(p.name.toUpperCase())) return false;
  return !NOT_A_PLANT.test(text) && (!PIPES.test(text) || PLANT_NAMED.test(text));
};
/** EPA owner codes that can be a city or county: city, county, public sewage plant. */
const PUBLIC_OWNERS = new Set(["CTG", "CNG", "MWD"]);

const KIND = "(?:CITY|TOWN|VILLAGE|BOROUGH|TOWNSHIP|COUNTY|PARISH)";
const TYPED = new RegExp(`\\b(?:${KIND}|MUNICIPALITY|GOVERNMENT|PLANTATION|DEPT|DEPARTMENT)\\b`);
const withoutPlant = (name: string): string =>
  name
    .replace(PLANT, " ")
    .replace(/[-–,&\s]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
/** A utility board is a separate body; a county's board, or one of public works, is not. */
const UTILITY_BOARD =
  /\b(?:BOARD|BD)\b(?! OF(?:$| (?:PUBLIC WORKS|SUPERVISORS|COUNTY|SELECTMEN|TRUSTEES)))|\b(?:AUTH\w*|AU$|MUA|JMA|PWA|PUA|MIA|WWSB|PSA|MSA|UA|(?:UTILIT\w*|SEWER|(?:WASTE)?WATER|W AND S) COMM\w*|(?:COMMISSION\w*|COMM) OF PUBLIC WORKS|PUBLIC WORKS COMMISSION)\b/;
/** Bodies that share a county's or city's name and nothing else. */
const NO_KIN =
  /\bNO\.? ?\d|#|\b(?:EDUCATION|SCHOOLS?|REGIONAL|RGNL|REG|AREA|JOINT|JT|DISTRI\w*|DISTR?|DIS|MSD|MDC|CID|RESERVOIR|LIMITED|SCHL|HOUSING|PARK|AIRPORT|PORT AUTH\w*|COUNTY (?:PORT|VALLEY|LAKE))\b/;
/** Bodies too, after a county's name; in a city's they are the name: PORT ROYAL, FORT VALLEY. */
const NO_COUNTY_KIN = /\b(?:PORT|VALLEY|LAKE)\b/;
/** What is left of a board's name is the place: UTILITIES BOARD OF THE CITY OF OPP; BIG RUN MUNI AUTH. */
const UTILITY_WORDS =
  /\b(?:THE|BOARD|BD|(?:AUTH\w*|AU$|MUA|JMA|PWA|PUA|MIA|WWSB|PSA|MSA|UA|(?:UTILIT\w*|SEWER|(?:WASTE)?WATER|W AND S) COMM\w*|(?:COMMISSION\w*|COMM) OF PUBLIC WORKS|PUBLIC WORKS COMMISSION)|UTILIT\w*|MUNI|MUN|MUNICIPAL|PUBLIC|PUB|WATER|WATERWORKS|WORKS|IMPROVEMENT|SEWER|SEW|SEWAGE|SANITARY|SANI|SAN|GAS|LIGHT|ELECTRIC|POWER|CABLE|COMMISSION|COMMISSIONERS|SYSTEM|CITY CORPORATIO\w*|SERVICES?|AND|DEPT|DEPARTMENT)\b|&/g;
const utilityOf = (holder: string): string | null => {
  // SEWAGE DISPOSAL BOARD OF THE CITY OF RED BAY
  const of = new RegExp(`\\b(?:OF|FOR) (?:THE )?(${KIND} OF .+)$`).exec(holder)?.[1];
  if (of) return of.replace(/ [A-Z]+ CNTY$/, "");
  if (NO_KIN.test(holder)) return null;
  const left = withoutPlant(
    holder.replace(/(?<! OF) [A-Z]+ (?:CNTY|COUNTY)$/, "").replace(UTILITY_WORDS, " "),
  )
    .replace(/^[ ,]*OF /, "")
    .replace(/[ ,]+OF$/, "")
    .replace(/ ,/g, ",")
    .trim();
  return left || null;
};
/** New York City's plants are all listed under its department's initials. */
const NEW_YORK_CITY = /^(?:NYC ?DEP\b|NYC DEPT\b|NYC DEPARTMENT\b)/;

/** The holder's name as a government would write it. */
const readable = (name: string): string =>
  name
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(new RegExp(`^THE (?=${KIND} OF |[A-Z]+ COUNTY|MAYOR)`), "")
    .replace(/ C\/O .*$|\+$/, "")
    // ADAMSTOWN BORO BERKS & LANCASTER CNTY
    .replace(/ [A-Z]+ & ([A-Z]+ CNTY)$/, " $1")
    // MAYOR AND TOWN COUNCIL OF OAKLAND
    .replace(new RegExp(`^(?:MAYOR|BURGESS|TOWN COUNCIL)\\b(?!.*\\b${KIND} OF ).*? OF `), "")
    .replace(/^COMMISSIONERS OF /, "TOWN OF ")
    // SAVANNAH (CITY OF)
    .replace(/ \((CITY|TOWN|VILLAGE) OF\)/, ", $1 OF")
    // W P C F; P O T W
    .replace(/\b(?:[A-Z] ){2,}[A-Z]\b/g, (all) => all.replace(/ /g, ""))
    // PHELPS (V), PHELPS (T), PHELPS (C): New York's village, town and city
    .replace(
      / ?\((V|T|C)\)/g,
      (_, k: string) => `, ${{ V: "VILLAGE", T: "TOWN", C: "CITY" }[k]!} OF`,
    )
    .replace(/\((?!.*\bOF\b)[^)]*\)?/g, " ")
    .replace(/\bCO\.? (?=BRD|BD|BOARD|COMM|DEPT|DEP|PUBLIC|UTIL|OF$|SAN ENG)/g, "COUNTY ")
    // PUTNAM CO BRD COMM; GALLIA COUNTY BD COMMISSION
    .replace(/\b(?:BRD|BD|BOARD) (?:OF )?(?:CO\w* )?COMM\w*$/, "")
    .replace(/\bHTS\b/g, "HEIGHTS")
    .replace(/\bBORO\b/g, "BOROUGH")
    .replace(/\bTWP\b/g, "TOWNSHIP")
    // PENN HILLS MUNI ALLEGHENY CNTY: Pennsylvania's home-rule municipality
    .replace(/ MUNI [A-Z]+ CNTY$/, "")
    .replace(/ (?:SPVRS|SUPV|SUPERVISORS)$/, "")
    // UNION TWP WASHINGTON CNTY
    .replace(/\b(TOWNSHIP|BOROUGH|CITY) [A-Z]+ (?:CNTY|COUNTY)$/, "$1")
    .trim();

/** The government named first, when a site or department follows it: CITY OF MESA - WATER RESOURCES. */
const leading = (name: string): string | null => {
  const turned = new RegExp(`^(.+?),? (${KIND}) OF\\b(?! ?[A-Z])`).exec(name);
  if (turned) return `${turned[2]!} OF ${turned[1]!.replace(/ MUNICIPAL UTILITIES$/, "")}`;
  // CITY OF COLUMBUS, SEWERAGE & DRAINAGE
  const comma = new RegExp(`^(${KIND} OF [A-Z .]+),`).exec(name)?.[1];
  if (comma) return comma;
  const first = name.split(/ ?- | ?– |\//)[0]!.trim();
  if (first !== name && new RegExp(`^${KIND} OF .|. ${KIND}$`).test(first)) return first;
  // JANE DOE, CITY OF BAD AXE: a contact before the government
  // but not SEWERAGE DISTRICT #1 - PARISH OF BOSSIER
  const last = new RegExp(`^(.*)(?:,| -) (${KIND} OF [A-Z .]+)$`).exec(name);
  return last && !NO_KIN.test(last[1]!) ? last[2]! : null;
};

const place = (name: string): string =>
  name
    .replace(WHICH_PLANT, "")
    .trim()
    .replace(DIRECTION, "")
    .replace(/[-–,&\s]+$/, "");

/**
 * Holders whose name does not say whose they are, by state and the start of the name. Checked by
 * hand. No id: a joint plant or body whose name would match one of its members.
 */
export const WASTEWATER_HOLDERS: readonly {
  state: string;
  holder: RegExp;
  id: string | null;
  how?: "utility" | "name";
}[] = [
  { state: "AK", holder: /^HAINES, /, id: "122697" },
  { state: "AK", holder: /^PETERSBURG, /, id: "198494" },
  { state: "AK", holder: /^SKAGWAY, /, id: "219910" },
  { state: "AK", holder: /CITY & BOROUGH OF JUNEAU$/, id: "160762" },
  { state: "AK", holder: /\bAWWU$/, id: "194463", how: "utility" },
  { state: "CA", holder: /^VENTURA, CITY OF/, id: "161300" },
  { state: "GA", holder: /^AUGUSTA, CITY OF|^CITY OF AUGUSTA/, id: "194679" },
  { state: "KS", holder: /^UNIFIED GOV OF KC/, id: "164911" },
  { state: "LA", holder: /^E BATON ROUGE CITY-PAR/, id: "166054" },
  { state: "TN", holder: /^METRO WATER SERVICES/, id: "175728" },
  { state: "PA", holder: /^DUBOIS CITY\b/, id: "133524" },
  { state: "PA", holder: /^PHILA WATER DEPT/, id: "133602" },
  { state: "FL", holder: /^OCU DEPARTMENT/, id: "211987" }, // Orange County Utilities
  { state: "NY", holder: /^DES\b/, id: "186625" }, // its Department of Environmental Services
  // Their own utilities, though EPA files the plant as private or gives no owner.
  { state: "FL", holder: /^ST\.? LUCIE COUNTY UTILITIES/, id: "101904", how: "utility" },
  { state: "MI", holder: /^HILLSDALE BOARD OF PUBLIC UTILITIES/, id: "166674", how: "utility" },
  { state: "OH", holder: /^FAIRFIELD COUNTY UTILITIES/, id: "132369", how: "utility" },
  { state: "VA", holder: /^LOUISA COUNTY WATER AUTHORITY/, id: "187854", how: "utility" },
  { state: "WI", holder: /^CRANDON WATER & SEWER UTILITY/, id: "136538", how: "utility" },
  { state: "WV", holder: /^MORGANTOWN UTILITY B/, id: "225856", how: "utility" },
  { state: "WV", holder: /^SHEPHERDSTOWN,? CORP/, id: "191809" },
  { state: "KY", holder: /^MAYFIELD ELECTRIC & WATER/, id: "165837", how: "utility" },
  { state: "NC", holder: /^CHARLOTTE.MECKLENBURG UTILIT|^CHARLOTTE WATER/, id: "194726" }, // a City of Charlotte department
  { state: "UT", holder: /^SLC WATER RECLAMATION/, id: "176492" },
  { state: "OK", holder: /^OK CITY, CITY OF/, id: "209170" },
  { state: "LA", holder: /^LAFAYETTE CONSOLIDATED GOVERNMENT/, id: "166076" },
  { state: "LA", holder: /^TERREBONNE PH\b/, id: "127857" },
  { state: "MO", holder: /^CITY OF WAYNSEVILLE/, id: "169074" },
  { state: "FL", holder: /^MIAMI.DADE\b/, id: "207649" },
  { state: "AR", holder: /^CONWAY CORPORATION/, id: "122870", how: "utility" },
  // The Metropolitan District's plants, named for the towns they stand in.
  { state: "CT", holder: /^EAST HARTFORD\b|^ROCKY HILL\b/, id: null },
  // The town's plant, not that of the small borough of the same name inside it.
  { state: "CT", holder: /^LITCHFIELD\b/, id: "204162" },
  { state: "CT", holder: /^NEWTOWN\b/, id: "183944" },
  { state: "CT", holder: /^STONINGTON\b/, id: "161507" },
  { state: "PA", holder: /^COALDALE.LANSFORD/, id: null },
  { state: "WI", holder: /^DANE IOWA/, id: null },
  { state: "WI", holder: /^GENOA CITY VILLAGE/, id: "211484" }, // the Village of Genoa City
  { state: "WI", holder: /^RANDOLPH WASTEWATER/, id: "177128", how: "name" }, // the village's ZIP code
  { state: "DE", holder: /^CITY OF WILMINGTON REGIONAL/, id: "161529" },
  { state: "IN", holder: /^LACROSSE WASTEWATER/, id: "163595", how: "name" },
  { state: "OH", holder: /^QUINCY.DEGRAFF/, id: null },
  // Tawas City, East Tawas and Tawas Township could each be meant.
  { state: "MI", holder: /^TAWAS UTILIT/, id: null },
];

const CONNECTICUT = "09000";

/** What may not follow a city's name: COLUMBIA/ADAIR COUNTY; HENRY COMMUNITY HEALTH; CLINTON BRIARS. */
const NOT_ITS_PLANT =
  /\b(?:COUNTY|CNTY|CO|HEALTH|ISD|UNIVERSITY|COLLEGE|ESTATES?|ACRES|HILLS|BRIARS|MHP|MHC|MOBILE|PARC|SUBDIVISION|SUBDIV|HOMEOWNER\w*|ASSOCIATION|ASSN|LLC|INC|LP|CORP|COMPANY|RSD|RWSD|SD|SID|PSD|CSD|MUD|WCID|FWSD|PWSD|PSSD|UD|POTAWATOM\w*|SIOUX|TRIBE|BAND|NATION|INDIAN|CORRECTION\w*|NAVIGATION|METRO\w*|HOUSING|STATE|FEDERAL|VETERANS|ARMY|JNT|JSA|FOREST|MANOR|TERRACE|GARDENS?|SCHOOL|SCHOOLS|ELEMENTARY)\b/;

/** What may not follow the county's name when a department or plant of its own does: ONONDAGA CO; STARK CO COMM SANITARY ENGINEER. */
const NOT_ITS_DEPARTMENT =
  /\d|#|\b(?:EDUCATION|ED|ES|HS|MS|ELEM\w*|SCHOOLS?|SCHL|SCH|WATER SUPPLY|PSA|FWSD|WCID|JOINT|JT|JNT|JWSC|DISTRI\w*|DIST|DISTR|DIS|AGENT|ROAD|LINE|AGENCY|AREA|ENVIRONMENTAL COMMISSION|PSC|SERVICE COMMISSION|PARKS|METRO\w*|POTAWATOM\w*|TRIBE|COMMUNITY|PSSD|SD|MSD|CSD|PSD|PUD|MUD|UD|RID|CRD|MWD|RWD|RWSD|RSD|SID|CID|WSA|RWA|GRAND JUNCTION|INC|LLC|LP|LTD|IND|INDUSTRIAL|MFG|HOSPITAL|AIRPORT|HOUSING|COLLEGE|UNIVERSITY|AND|D\/?B\/?A)\b/;
/** A district, tribe, company or college whose name starts with its county's or town's. */
const OTHER_BODY =
  /\bNO\.? ?\d|\bWATER SUPPLY\b|\bPSSD\b|\bPOTAWATOM|\bCOUNTY METRO$|\bCOUNTY RSD\b|\bREORGANIZED CO|\bCOUNTY (?:COMMON )?SEWER$|\bGIRLS RANCH\b|\bMETROPOLITAN COUNCIL\b|\bROGUE VALLEY\b|\bSEWER DIS$|\bAMER(?:ICAN)? WATER\b|\bAQUA (?:PA|ILLINOIS|OHIO|TEXAS)\b|\bSUEZ\b|\bMONTEREY ONE\b|\bNWWSD\b|\bCAREER\b|\bCENTRAL ARKANSAS WATER\b|\bGREAT PARKS\b|\bWRD\b|\bPOID\b|\bRWSD\b|\bBCSD\b|\bSHERIFF|\bNM WATER\b/;
/** A plant's own name that says a district runs it, whatever its holder is called. */
const DISTRICT_PLANT = /\b(?:SD|BCSD|MSD|PSD|RSD|RWSD|WRD|MUD)\b/;
/** Bodies with a name of their own: a plant now held by one is not its last holder's. */
const OWN_NAME =
  /\b(?:AUTH\w*|AGENCY|REGIONAL|DISTRI\w*|DISTR?|DIS|SD|MSD|PSD|MUD|INC|LLC|LTD|CORP\w*|COMPANY|CO$|ASSOC\w*|ASSN|COOPERATIVE|COMMISSION|BOARD)\b/;
/** A county sewer district in these states is the county commissioners' own. */
const COUNTY_RUN = new Set(["KS", "OH"]);
/** BOARDMAN WWTP: the holder is only the plant. */
const namesOnlyPlant = (p: SewagePermit): boolean => {
  const holder = p.holder.toUpperCase();
  if (OTHER_BODY.test(holder.replace(/#|\bNO\.? ?\d+/g, ""))) return false;
  if (!COUNTY_RUN.has(p.state)) return PLANT_NAMED.test(holder) && !OWN_NAME.test(holder);
  const letters = (x: string) => x.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return (
    !/\bSCHOOL\b|\bCORRECTION|\bNORTHWESTERN\b/.test(holder) &&
    (PLANT_NAMED.test(holder) || letters(p.name).startsWith(letters(p.holder)))
  );
};
/**
 * HOLMES COUNTY SEWER DISTRICT, after the county's name. Ohio's county commissioners set these up and
 * may acquire and run their plants (Ohio Revised Code 6117.01). The law does not say whether one is a
 * legal body of its own, so it is matched as a utility, with that caution. Census lists none we found. A
 * regional or a water and sewer district can be a body of its own, and so can any in another state.
 * Numbered ones stay out, as everywhere (see the "earlier" match).
 */
const OHIO_COUNTY_SEWER = /^ COUNTY (?:SANITARY )?(?:SEWER DIST\w*|SD)\b(?!.*(?:#|\d))/;
/** SAN ANTONIO WATER SYSTEM; COLUMBUS WATER WORKS; GAFFNEY BOARD OF PUBLIC WORKS. */
const ITS_UTILITY =
  /\bUTILIT|\bWPCA\b|\bAUTHORITY\b|\bLIGHT AND WATER\b|\bWATER (?:SYSTEMS?|WORKS|SERVICES|DEP\w*)\b|\bWATERWORKS\b|\bBOARD OF PUBLIC WORKS\b/;
/** CITY OF SOUTH BURLINGTON, TOWN OF COLCHESTER: held together, so no one's. */
const SEVERAL = new RegExp(`${KIND} OF [A-Z ]+, ${KIND} OF [A-Z]`);
/** Departments whose own name has the word regional: PIMA COUNTY - REGIONAL WASTEWATER RECLAMATION DEPARTMENT. */
const REGIONAL_BODY = /^(?!.*\bDEP(?:T|ARTMENT)\b).*\bREG(?:IONAL|NL)?\b/;

export type WastewaterGovernment = GrantGovernment &
  MatchGovernment & {
    /** The city in the mailing address Census lists for it. */
    mail_city?: string;
  };

/**
 * `reaches` lists, per city id, the other counties (state + county FIPS) it extends into: Princeton,
 * Minnesota's plant is across the county line from its city hall.
 */
export function createWastewaterMatcher(
  census: readonly WastewaterGovernment[],
  reaches: ReadonlyMap<string, readonly string[]> = new Map(),
): (p: SewagePermit) => WastewaterMatch {
  const govs = census.map((g) => {
    // Census lists Connecticut's towns by planning region, EPA by the old counties. A town's name is
    // used once in the state, so the state stands in for both.
    if (g.state === "CT") return { ...g, fips_county: CONNECTICUT.slice(2) };
    // CITY OF PALMER TOWN is what Census calls the Massachusetts town of Palmer, which has a city charter.
    return g.state === "MA" ? { ...g, name: g.name.replace(/^(CITY OF .+) TOWN$/, "$1") } : g;
  });
  const counties = new Map(
    govs
      .filter((g) => g.gov_type === "county")
      .map((g) => [
        `${g.fips_state}${g.fips_county}`,
        { id: g.id, state: g.state, base: g.name.replace(/^.*? OF /, "") },
      ]),
  );
  /** The plant's own county, named first, then nothing or one of its departments or plants. */
  const byCounty = (p: SewagePermit): string | null => {
    const county = counties.get(p.county);
    const holder = p.holder.toUpperCase().replace(/\./g, "").replace(/\s+/g, " ").trim();
    if (!county || !holder.startsWith(`${county.base} `)) return null;
    const rest = /^ (?:COUNTY|CNTY|CO)\b(.*)$/.exec(holder.slice(county.base.length))?.[1];
    if (rest === undefined || NOT_ITS_DEPARTMENT.test(rest) || REGIONAL_BODY.test(rest))
      return null;
    return county.id;
  };
  const byId = new Map(govs.map((g) => [g.id, g]));
  const typed = createGrantMatcher(govs);
  const home = buildGovernmentIndex(govs);
  const visitors = new Map<string, MatchGovernment[]>();
  for (const g of govs)
    for (const county of reaches.get(g.id) ?? [])
      visitors.set(county, [
        ...(visitors.get(county) ?? []),
        { ...g, fips_county: county.slice(2) },
      ]);
  const visiting = new Map<string, GovernmentIndex>(
    [...visitors].map(([county, list]) => [county, buildGovernmentIndex(list)]),
  );
  const nyc = govs.find((g) => g.state === "NY" && g.name === "CITY OF NEW YORK")?.id;

  const cities = new Map<string, { base: string; id: string; mail: string }[]>();
  for (const g of govs) {
    if (g.gov_type !== "municipal") continue;
    const base = g.name.replace(/^.*? OF /, "").replace(/[^A-Z ]/g, " ");
    for (const county of [`${g.fips_state}${g.fips_county}`, ...(reaches.get(g.id) ?? [])])
      cities.set(county, [
        ...(cities.get(county) ?? []),
        { base, id: g.id, mail: g.mail_city ?? "" },
      ]);
  }
  /** OMAHA MISSOURI RIVER WWTF: a city, then which plant. A plant that names two cities is neither's. */
  const byStart = (holder: string, p: SewagePermit): string | null => {
    const words = holder
      .replace(/[^A-Z ]/g, " ")
      .replace(/\s+/g, " ")
      .replace(/^(?:CITY|TOWN|VILLAGE) OF /, "");
    const here = cities.get(p.county) ?? [];
    const start = here
      .filter((c) => words.startsWith(`${c.base} `))
      .sort((a, b) => b.base.length - a.base.length);
    const best = start[0];
    if (!best || start[1]?.base === best.base) return null;
    const rest = ` ${words.slice(best.base.length)} `;
    // POUGHKEEPSIE (T) is the town beside the city; MCKEAN TWP is not the borough.
    if (/^ *(?:TOWNSHIP|BOROUGH)\b/.test(rest)) return null;
    if (p.state === "NY" && /^ *(?:TOWN|VILLAGE)\b/.test(rest)) return null;
    if (NOT_ITS_PLANT.test(rest) || NO_KIN.test(rest) || NO_COUNTY_KIN.test(rest)) return null;
    return here.some((c) => c.id !== best.id && rest.includes(` ${c.base} `)) ? null : best.id;
  };

  /**
   * LINCOLN, CITY OF, which Census lists as Lincoln Center with its mail to Lincoln; NEW MATAMORAS,
   * listed as Matamoras; MONTGOMERY, listed as Montgomery City. The names must share words: a
   * neighbor can have the same post office.
   */
  const byOtherName = (holder: string, p: SewagePermit): string | null => {
    const kind = "(?:CITY|TOWN|VILLAGE) OF";
    const name =
      new RegExp(`^${kind} ([A-Z .]+)$`).exec(holder)?.[1] ??
      new RegExp(`^([A-Z .]+?),? ${kind}$`).exec(holder)?.[1];
    if (!name) return null;
    const found = (cities.get(p.county) ?? []).filter(
      (c) =>
        c.base === `${name} CITY` ||
        (c.mail.toUpperCase() === name &&
          (c.base.startsWith(`${name} `) ||
            name.endsWith(` ${c.base}`) ||
            c.base === `CITY OF ${name}`)),
    );
    return found.length === 1 ? found[0]!.id : null;
  };

  const byType = (name: string | null, p: SewagePermit): string | null => {
    if (!name || !TYPED.test(name)) return null;
    const { state, county } = p;
    const id = typed({ name, parent: "", state, county, business_types: "C" }).government_id;
    return id && longerNamesake(id, p) ? null : id;
  };
  /** FRANKLIN, CITY OF across the state, when the plant is CITY OF NEW FRANKLIN's and stands there. */
  const longerNamesake = (id: string, p: SewagePermit): boolean => {
    const far = byId.get(id)!;
    const county = `${far.fips_state}${far.fips_county}`;
    if (county === p.county || reaches.get(id)?.includes(p.county)) return false;
    const base = far.name.replace(/^.*? OF /, "");
    return (cities.get(p.county) ?? []).some(
      (c) => c.base.endsWith(` ${base}`) && ` ${readable(p.name)} `.includes(` ${c.base} `),
    );
  };
  const byPlace = (name: string, p: SewagePermit): string | null => {
    const system = { name, state: p.state, owner_type: "L", population_served: null };
    const county = new Set([p.county.slice(2)]);
    const here = matchWaterSystem(system, county, home);
    if (here.government_id || here.match_reason === "ambiguous") return here.government_id;
    const index = visiting.get(p.county);
    return index ? matchWaterSystem(system, county, index).government_id : null;
  };

  /** EPA lists no county for some plants; the holder or the plant can name it. */
  const countyNamed = (p: SewagePermit): string => {
    const names = [p.holder, p.name].map((n) => n.toUpperCase());
    const found = [...counties].find(
      ([, c]) =>
        c.state === p.state &&
        names.some(
          (n) =>
            n.startsWith(`${c.base} COUNTY`) ||
            n.startsWith(`${c.base} CO `) ||
            n.endsWith(` ${c.base} CNTY`),
        ),
    );
    return found?.[0] ?? "";
  };

  const matchHolder = (p: SewagePermit): WastewaterMatch => {
    const none = (reason: WastewaterMatchReason) => ({ government_id: null, reason });
    if (!isPlant(p)) return none("not_a_plant");
    const base = counties.get(p.county)?.base;
    const full = readable(p.holder);
    const holder =
      base && full.startsWith(`${base} CO `)
        ? full.replace(`${base} CO `, `${base} COUNTY `)
        : full;
    if (nyc && p.state === "NY" && NEW_YORK_CITY.test(holder))
      return { government_id: nyc, how: "holder" };
    const known = WASTEWATER_HOLDERS.find((h) => h.state === p.state && h.holder.test(holder));
    if (known)
      return known.id
        ? { government_id: known.id, how: known.how ?? "holder" }
        : none("other_holder");
    if (SEVERAL.test(holder)) return none("other_holder");
    const [head] = holder.split(/ ?- | - ?/) as [string];
    const before = leading(holder) ?? (head !== holder && !NO_KIN.test(head) ? head : null);
    const board = UTILITY_BOARD.test(holder);
    if (before && !UTILITY_BOARD.test(before)) {
      const id = byType(before, p);
      if (id) return { government_id: id, how: "holder" };
    }
    if (p.state === "OH" && base && holder.startsWith(`${base} COUNTY `))
      if (OHIO_COUNTY_SEWER.test(holder.slice(base.length)))
        return { government_id: counties.get(p.county)!.id, how: "utility" };
    if (OTHER_BODY.test(holder)) return none("other_holder");
    const county = board || !PUBLIC_OWNERS.has(p.owner) ? null : byCounty(p);
    if (county) return { government_id: county, how: "holder" };
    if (board) {
      const unhyphened = holder.split("-")[0]!.trim();
      const kin =
        p.county && PUBLIC_OWNERS.has(p.owner)
          ? // STROUD UTILITIES AUTHORITY-NORTH: which of its plants, after a hyphen with no spaces
            ((UTILITY_BOARD.test(unhyphened) ? utilityOf(unhyphened) : null) ??
            utilityOf(UTILITY_BOARD.test(head) ? head : holder))
          : null;
      const id = kin && (byType(kin, p) ?? byPlace(kin, p));
      return id ? { government_id: id, how: "utility" } : none("other_holder");
    }
    const named = byType(withoutPlant(holder), p);
    if (named) return { government_id: named, how: "holder" };
    const read = parseSystemName(holder);
    if (!read.ok && read.reason === "district_or_company_name") return none("other_holder");
    if (!PUBLIC_OWNERS.has(p.owner)) return none("other_holder");
    if (!p.county) return none("no_county");
    // The holder is only a plant or place name ("GRAYSON STP"), or the plant names a government.
    // WAUPUN CITY WWTF says which Waupun, so the plant's name is read first when it gives the kind.
    const bare =
      byType(withoutPlant(readable(p.name)), p) ??
      byPlace(withoutPlant(holder), p) ??
      byPlace(place(holder), p) ??
      byStart(holder, p);
    const other = bare ? null : byOtherName(withoutPlant(leading(holder) ?? holder), p);
    if (other) return { government_id: other, how: "holder" };
    if (!bare) return none("not_found");
    if (DISTRICT_PLANT.test(p.name.toUpperCase())) return none("other_holder");
    if (new RegExp(`\\b${KIND} OF `).test(holder)) return { government_id: bare, how: "holder" };
    return { government_id: bare, how: ITS_UTILITY.test(holder) ? "utility" : "name" };
  };

  return (permit) => {
    const county = permit.state === "CT" ? CONNECTICUT : permit.county || countyNamed(permit);
    const p = { ...permit, county };
    let now = matchHolder(p);
    // A plant named only WILSON WWTP belongs to the Wilson in its county, so the county must be right.
    if (
      p.zip_county &&
      (now.government_id !== null ? now.how === "name" : now.reason === "not_found")
    ) {
      const there = matchHolder({ ...p, county: p.zip_county });
      if (there.government_id) now = there;
    }
    if (now.government_id === null ? now.reason === "not_a_plant" : now.how !== "name") return now;
    if (!namesOnlyPlant(p)) return now;
    for (const holder of p.past ?? []) {
      // WINFIELD TOWNSHIP WWTP is where a plant stood, not who held it.
      if (now.government_id && PLANT_NAMED.test(holder.toUpperCase())) continue;
      const then = matchHolder({ ...p, holder });
      if (then.government_id !== null && then.how !== "name")
        return then.how === "holder" ? { ...then, how: "earlier" } : then;
      if (
        then.government_id === null &&
        then.reason === "other_holder" &&
        !namesOnlyPlant({ ...p, holder })
      )
        return then;
    }
    return now;
  };
}

/**
 * BUCKS CNTY WATER & SEW AUTH also holds plants outside Bucks County. A utility matched to one
 * government keeps it for every permit in the state under exactly the same holder's name.
 */
function withTheirOther<T extends SewagePermit & { match: WastewaterMatch }>(joins: T[]): T[] {
  const key = (p: T): string => `${p.state} ${p.holder.toUpperCase()}`;
  const owners = new Map<string, Set<string>>();
  for (const p of joins)
    if (p.match.government_id !== null && p.match.how === "utility")
      owners.set(key(p), (owners.get(key(p)) ?? new Set()).add(p.match.government_id));
  return joins.map((p) => {
    const ids = [...(owners.get(key(p)) ?? [])];
    return p.match.government_id === null && p.match.reason !== "not_a_plant" && ids.length === 1
      ? { ...p, match: { government_id: ids[0]!, how: "utility" } }
      : p;
  });
}

/** How a government's plant was matched, as stored: held by it, named for it, or a utility named for it. */
const HOW = ["holder", "name", "utility", "earlier"] as const;
export type WastewaterHow = (typeof HOW)[number];

/** A permit: id, plant name, holder's name ("" when the same), quarters over a limit, quarters with a late or missing report. */
export type PermitRecord = readonly [
  id: string,
  plant: string,
  holder: string,
  over: number,
  late: number,
];
export type PlantRecord = readonly [...PermitRecord, how: number];

export interface WastewaterBundle {
  source: typeof WASTEWATER_SOURCE;
  source_url: string;
  /** Date of the newest file inside the zip. */
  file_date: string;
  fetched_at: string;
  sha256: string;
  /** WASTEWATER_BUILD of the code that built it. */
  build: number;
  /** The federal fiscal quarters counted, oldest first. */
  quarters: readonly string[];
  /** Plants per government, worst first. */
  governments: Readonly<Record<string, readonly PlantRecord[]>>;
  /** Per county government: sewage permits in the county not matched to a government, worst first. */
  others: Readonly<Record<string, readonly PermitRecord[]>>;
}

type Get<F extends keyof typeof WASTEWATER_FILES> = (
  column: (typeof WASTEWATER_FILES)[F]["columns"][number],
) => string;

const clean = (s: string): string => s.replace(/\s+/g, " ").trim();
type Ranked = readonly [string, string, string, number, number, ...unknown[]];
const worstFirst = (a: Ranked, b: Ranked): number =>
  b[3] - a[3] || b[4] - a[4] || (a[0] < b[0] ? -1 : 1);

/** Feed the four files in any order, then `build`. */
export class WastewaterRecords {
  private readonly quarters: Set<string>;
  private readonly sics = new Map<string, { sewage: boolean; main: string }>();
  private readonly permits = new Map<string, { holder: string; potw: boolean }>();
  private readonly past = new Map<string, string[]>();
  private readonly places = new Map<
    string,
    Pick<SewagePermit, "name" | "state" | "county" | "owner"> & { zip: string }
  >();
  /** Sites per county in each ZIP code, over every permit EPA lists. */
  private readonly zips = new Map<string, Map<string, number>>();
  private readonly record = new Map<string, { over: number; late: number }>();

  constructor(quarters: readonly string[]) {
    this.quarters = new Set(quarters);
  }

  sic(get: Get<"sics">): void {
    const id = get("NPDES_ID");
    const s = this.sics.get(id) ?? { sewage: false, main: "" };
    if (get("PRIMARY_INDICATOR_FLAG") === "Y") s.main = get("SIC_CODE");
    if (get("SIC_CODE") === SEWAGE_SIC) s.sewage = true;
    this.sics.set(id, s);
  }

  permit(get: Get<"permits">): void {
    const id = get("EXTERNAL_PERMIT_NMBR");
    const kind = get("FACILITY_TYPE_INDICATOR");
    if (get("PERMIT_TYPE_CODE") !== "NPD") return;
    // Version 0 is the current one. Versions 1 and up are its past terms, oldest first, and keep the
    // status they had: a permit ended in 2013 still has an "effective" version 2.
    const version = Number(get("VERSION_NMBR"));
    if (version > 0) {
      const past = this.past.get(id) ?? [];
      past[version] = clean(get("PERMIT_NAME"));
      this.past.set(id, past);
      return;
    }
    if (!ACTIVE.has(get("PERMIT_STATUS_CODE"))) return;
    if (!DISCHARGE_ID.test(id) || (kind !== "POTW" && kind !== "NON-POTW")) return;
    this.permits.set(id, { holder: clean(get("PERMIT_NAME")), potw: kind === "POTW" });
  }

  facility(get: Get<"facilities">, stateFips: ReadonlyMap<string, string>): void {
    const id = get("NPDES_ID");
    if (this.places.has(id)) return;
    const county = /^([A-Z]{2})(\d{3})$/.exec(get("COUNTY_CODE"));
    const fips = county && stateFips.get(county[1]!);
    const zip = /^\d{5}/.exec(get("ZIP"))?.[0] ?? "";
    if (fips && zip) {
      const of = this.zips.get(zip) ?? new Map<string, number>();
      const c = `${fips}${county[2]!}`;
      of.set(c, (of.get(c) ?? 0) + 1);
      this.zips.set(zip, of);
    }
    this.places.set(id, {
      name: clean(get("FACILITY_NAME")),
      state: get("STATE_CODE") || id.slice(0, 2),
      county: fips ? `${fips}${county[2]!}` : "",
      zip,
      owner: get("FACILITY_TYPE_CODE"),
    });
  }

  history(get: Get<"history">): void {
    if (!this.quarters.has(get("YEARQTR"))) return;
    const over = Number(get("NUME90Q")) > 0;
    const late = Number(get("NUMD8090Q")) > 0;
    if (!over && !late) return;
    const id = get("NPDES_ID");
    const r = this.record.get(id) ?? { over: 0, late: 0 };
    r.over += Number(over);
    r.late += Number(late);
    this.record.set(id, r);
  }

  /** The ZIP code's usual county, when hardly any other site there is in the plant's county. */
  private zipCounty(zip: string, county: string): string | undefined {
    const of = this.zips.get(zip);
    if (!of || !county) return undefined;
    const [most, n] = [...of].sort((a, b) => b[1] - a[1])[0]!;
    const all = [...of.values()].reduce((a, b) => a + b, 0) - 1;
    const same = of.get(county)! - 1;
    return n >= 2 && n / all > 0.5 && same / all < 0.05 && most.slice(0, 2) === county.slice(0, 2)
      ? most
      : undefined;
  }

  /** Active sewage permits: public plants, and others whose main business is sewage. */
  sewagePermits(): SewagePermit[] {
    const out: SewagePermit[] = [];
    for (const [id, { holder, potw }] of this.permits) {
      const main = this.sics.get(id)?.main ?? "";
      if (potw ? NOT_SEWAGE_SIC.has(main) : main !== SEWAGE_SIC) continue;
      const place = this.places.get(id);
      if (!place) continue;
      const name = place.name || holder;
      // No industry code, and named as a drinking water plant.
      if (!main && /\bWTP\b|(?<!WASTE ?)WATER TREATMENT PLANT/i.test(name)) continue;
      const past = (this.past.get(id) ?? []).filter(Boolean).reverse();
      const { zip, ...at } = place;
      const zip_county = this.zipCounty(zip, at.county);
      out.push({
        ...at,
        id,
        name,
        holder: holder || name,
        past,
        ...(zip_county ? { zip_county } : {}),
      });
    }
    return out.sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  build(govs: readonly WastewaterGovernment[], reaches: ReadonlyMap<string, readonly string[]>) {
    const match = createWastewaterMatcher(govs, reaches);
    const countyGov = new Map(
      govs
        .filter((g) => g.gov_type === "county")
        .map((g) => [`${g.fips_state}${g.fips_county}`, g.id]),
    );
    const governments = new Map<string, PlantRecord[]>();
    const others = new Map<string, PermitRecord[]>();
    const joins = withTheirOther(this.sewagePermits().map((p) => ({ ...p, match: match(p) })));
    const push = <T>(m: Map<string, T[]>, k: string, v: T) => m.set(k, [...(m.get(k) ?? []), v]);
    for (const p of joins) {
      const m = p.match;
      if (m.government_id === null && m.reason === "not_a_plant") continue;
      const { over, late } = this.record.get(p.id) ?? { over: 0, late: 0 };
      const row = [p.id, p.name, p.holder === p.name ? "" : p.holder, over, late] as const;
      const county = countyGov.get(p.county);
      if (m.government_id !== null)
        push(governments, m.government_id, [...row, HOW.indexOf(m.how)] as const);
      else if (county) push(others, county, row);
    }
    const sorted = <T extends Ranked>(m: Map<string, T[]>) =>
      Object.fromEntries(
        [...m].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, v.sort(worstFirst)]),
      );
    // An alias that matches nothing is a typing mistake or an ended permit.
    const unusedHolders = WASTEWATER_HOLDERS.filter(
      (h) =>
        !joins.some(
          (p) =>
            p.state === h.state &&
            [p.holder, ...(p.past ?? [])].some((x) => h.holder.test(readable(x))),
        ),
    ).map((h) => `${h.state} ${h.holder.source}`);
    return { governments: sorted(governments), others: sorted(others), joins, unusedHolders };
  }
}

export interface PlantFacts {
  id: string;
  name: string;
  holder: string;
  over: number;
  late: number;
  /** Null: not matched to a government, listed under its county. */
  how: WastewaterHow | null;
}

const own = <T>(o: Readonly<Record<string, T>>, id: string): T | undefined =>
  Object.prototype.hasOwnProperty.call(o, id) ? o[id] : undefined;
const facts = (r: PermitRecord | PlantRecord): PlantFacts => ({
  id: r[0],
  name: r[1],
  holder: r[2] || r[1],
  over: r[3],
  late: r[4],
  how: r.length === 6 ? HOW[r[5]]! : null,
});

export const wastewaterFacts = (
  bundle: WastewaterBundle,
  id: string,
): { plants: PlantFacts[]; others: PlantFacts[] } => ({
  plants: (own(bundle.governments, id) ?? []).map(facts),
  others: (own(bundle.others, id) ?? []).map(facts),
});

/** The file with the plant's and holder's names of these permits replaced. All else stays. */
export function maskPermits(
  bundle: WastewaterBundle,
  permits: ReadonlySet<string>,
): WastewaterBundle {
  if (permits.size === 0) return bundle;
  // An empty holder reads as "the same as the plant's name".
  const mask = <R extends PermitRecord | PlantRecord>(r: R): R =>
    permits.has(r[0]) ? ([r[0], TAKEDOWN_MASK, "", ...r.slice(3)] as unknown as R) : r;
  const all = <R extends PermitRecord | PlantRecord>(m: Readonly<Record<string, readonly R[]>>) =>
    Object.fromEntries(
      Object.entries(m).map(([id, rows]) => [
        id,
        rows.some((r) => permits.has(r[0])) ? rows.map(mask) : rows,
      ]),
    );
  return { ...bundle, governments: all(bundle.governments), others: all(bundle.others) };
}

/**
 * Whether the file has the permit, and the other permits its holder's name is on: each needs its
 * own request. A permit without a holder's name is held under the plant's.
 */
export function permitInFile(
  bundle: WastewaterBundle,
  permit: string,
): { found: boolean; other_permits: string[] } {
  const rows = [bundle.governments, bundle.others].flatMap((m) =>
    Object.values(m as Record<string, readonly PermitRecord[]>).flat(),
  );
  const holder = (r: PermitRecord) => (r[2] || r[1]).toUpperCase();
  const asked = rows.find((r) => r[0] === permit);
  if (!asked) return { found: false, other_permits: [] };
  const same = rows.filter((r) => r[0] !== permit && holder(r) === holder(asked));
  return { found: true, other_permits: same.map((r) => r[0]) };
}
