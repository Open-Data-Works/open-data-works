/**
 * Direct federal grants per local government, from USAspending (one federal fiscal year). The file
 * names each recipient in free text, so a recipient is matched by its name, its state and its
 * county. scripts/load-grants.mjs builds the totals; the page shows them as a card (numbers.ts).
 *
 * What a total is: the net of every award action of the year (new money, additions, cuts) given
 * directly to the government or a department of it. Money passed on by a state is not in the file.
 * A name that does not clearly mean one government is left out and counted, never guessed.
 */
import { nameTokens, type GovernmentKind } from "./epa-water.js";
import { buildSameNameIndex, pickSameName, type GuardGovernment } from "./same-name-guard.js";
import { STATE_NAMES } from "./website-assess.js";

export const GRANTS_SOURCE = "usaspending_grants";
export const GRANTS_LABEL = "USAspending.gov";
export const GRANTS_API = "https://api.usaspending.gov/api/v2/download/transactions/";
export const GRANTS_PAGE_URL = "https://www.usaspending.gov/";

/** One half-year file is ~120 MB; growth must be looked at, not absorbed. */
export const GRANTS_MAX_BYTES = 400 * 1024 * 1024;

/** Block, formula and project grants, and cooperative agreements. */
export const GRANT_AWARD_TYPES = ["02", "03", "04", "05"] as const;
/**
 * The recipient's own description of itself: B county, C city or township. It is often blank (HUD
 * block grants) or another letter, so the download is never filtered by it.
 */
const LOCAL_TYPES = /[BC]/;
/** Not a government of its own place: a university, tribe, housing authority, nonprofit, company. */
const OTHER_BODY_TYPES = /[FHIJKLMNOPQRSTUVW]/;
const TITLED = /\b(?:CITY|TOWN|VILLAGE|BOROUGH|TOWNSHIP|COUNTY|PARISH|MUNICIPALITY) OF\b/;

export const GRANT_COLUMNS = [
  "assistance_transaction_unique_key",
  "assistance_award_unique_key",
  "action_date",
  "federal_action_obligation",
  "recipient_uei",
  "recipient_name",
  "recipient_parent_name",
  "prime_award_transaction_recipient_county_fips_code",
  "recipient_state_code",
  "cfda_number",
  "cfda_title",
  "awarding_agency_name",
  "assistance_type_code",
  "business_types_code",
] as const;
export type GrantColumn = (typeof GRANT_COLUMNS)[number];

export interface GrantGovernment extends GuardGovernment {
  /**
   * Two-letter code of the state the government is in. Not the STATE column of the Census file: that
   * is the mailing address, and some lie across a state line.
   */
  state: string;
}

export const GRANT_UNMATCHED_REASONS = {
  not_a_local_government: "The recipient is recorded as a school, tribe, company or other body.",
  separate_body: "The name is a school, district, authority, company or other separate body.",
  no_such_government: "The name does not clearly mean one government in that state.",
} as const;
export type GrantUnmatchedReason = keyof typeof GRANT_UNMATCHED_REASONS;

export type GrantMatch =
  | { government_id: string; how: "name" | "department" | "parent" | "id" }
  | { government_id: null; reason: GrantUnmatchedReason };

/**
 * Beside a government's name, these mark a body of its own. Inside the place name they mean nothing:
 * College Station, Indian River County.
 */
const SEPARATE = new Set(
  (
    "AUTHORITY AUTH DISTRICT DIST SCHOOL SCHOOLS EDUCATION EDUCATIONAL COLLEGE UNIVERSITY AGENCY " +
    "CORPORATION CORP COMPANY CO LLC FOUNDATION ASSOCIATION ASSN COALITION ALLIANCE PARTNERSHIP " +
    "VOLUNTEER HOSPITAL MEDICAL REGIONAL GOVERNMENTS CONSORTIUM COOPERATIVE SOCIETY CHARITIES " +
    "LIBRARY MUSEUM TRIBE TRIBAL NATION INDIAN CONSERVATION SOIL FUND TRUST LEAGUE CLUB " +
    "UTILITIES UTILITY EXTENSION JOINT ACTION HEADSTART COURT COURTS ATTORNEY ATTORNEYS PROSECUTOR ESD " +
    "SWCD ED AU MHMR RETARDATION INCORPORATED INC HEADSTART VFD COMMUNITIES"
  ).split(" "),
);
/** Words that mark a department of the government named beside them. */
const DEPARTMENT = new Set(
  (
    "DEPARTMENT DEPARTMENTS DEPT DIVISION DIV OFFICE OFC BUREAU POLICE PD FIRE AVIATION AIRPORT " +
    "AIRPORTS TRANSIT HEALTH SERVICES SVC SERVICE FINANCE MAYOR MAYORS WORKS PLANNING DEVELOPMENT " +
    "TREASURER CLERK AUDITOR MANAGER MANAGERS SHERIFF SHERIFFS"
  ).split(" "),
);
/** Department words a charity also uses: they count only after the government's name. */
const WEAK_DEPARTMENT = new Set(
  "HEALTH SERVICES SERVICE SVC DEVELOPMENT PLANNING TRANSIT".split(" "),
);
/**
 * Words that may stand between a place and its department: HINTON MUNICIPAL AIRPORT. Not
 * INTERNATIONAL: Spokane's airport belongs to the city and the county together.
 */
const BARE_FILLER = new Set("OF THE MUNICIPAL PUBLIC SAFETY AND HUMAN".split(" "));
/** A county's own agency or attorney, though the last word usually marks a separate body. */
const COUNTY_AGENCY =
  /\b(?:(?:HUMAN|SOCIAL) SERVICES|HEALTH CARE|RESOURCE MANAGEMENT) AGENCY$|\bCOUNTY ATTORNEYS?(?: OFFICE)?$/;
/** Bodies a city or county can be the recorded parent of and still not be. */
const OWN_BOOKS =
  /\b(?:HOUSING|COMMISSION|BOARD|NETWORK|SYSTEM|HEALTHCARE|PARTNERS|BOAC|LLC|FAMILY|CENTER)\b|\bAUTH|\bPARISH SHERIFF/;
/** Words that add nothing to the government's name. */
const FILLER = new Set(
  (
    "THE OF AND GOVERNMENT INC INCORPORATED HALL OFFICES TOWN CITY COUNTY PARISH TOWNSHIP VILLAGE BOARD " +
    "COMMISSIONERS COMMISSIONER SUPERVISORS TRUSTEES COMMISSION COUNCIL FISCAL SELECTMEN MUNICIPAL " +
    "COMMONWEALTH STATE COURT COURTHOUSE BLDG BUILDING ADMINISTRATION"
  ).split(" "),
);

/**
 * Merged and renamed governments whose federal name shares no wording with the Census one. The key
 * is the state and the name as `nameTokens` writes it.
 */
export const GRANT_NAME_ALIASES: Readonly<Record<string, string>> = {
  "KY|LOUISVILLE JEFFERSON COUNTY METRO GOVERNMENT": "165866",
  "KY|LEXINGTON FAYETTE URBAN COUNTY GOVERNMENT": "165831",
  "TN|NASHVILLE AND DAVIDSON COUNTY METROPOLITAN GOVERNMENT OF": "175728",
  "TN|METROPOLITAN GOVERNMENT OF NASHVILLE AND DAVIDSON COUNTY": "175728",
  "GA|AUGUSTA RICHMOND COUNTY GOVERNMENT": "194679",
  "GA|AUGUSTA RICHMOND COUNTY": "194679",
  "GA|ATHENS CLARKE COUNTY UNIFIED GOVERNMENT": "161834",
  "GA|UNIFIED GOVERNMENT OF ATHENS CLARKE COUNTY": "161834",
  "GA|COUNTY OF AUGUSTA RICHMOND": "194679",
  "GA|COLUMBUS CONSOLIDATED GOVERNMENT": "161944",
  "GA|COLUMBUS GEORGIA CONSOLIDATED GOVERNMENT": "161944",
  "GA|MACON BIBB COUNTY": "102163",
  "KS|UNIFIED GOVERNMENT OF WYANDOTTE COUNTY KANSAS CITY KANSAS": "164911",
  "LA|CITY OF BATON ROUGE": "166054",
  "LA|EAST BATON ROUGE PARISH": "166054",
  "LA|LAFAYETTE CONSOLIDATED GOVERNMENT": "166076",
  "LA|TERREBONNE PARISH CONSOLIDATED GOVERNMENT": "127857",
  "KS|UNIFIED GOVERNMENT OF WYANDOTTE COUNTY K": "164911",
  "LA|LAFAYETTE CITY PARISH CONSOLIDATED GOVERNMENT": "166076",
  "CO|CITY OF PUEBLO COLORADO MUNICIPAL BUILDING CORPORATION": "194654",
  "CA|CITY AND COUNTY SAN FRAN": "161258",
  "MD|BOARD OF COUNTY COMM WASH COUNTY": "208244",
  "MD|PRINCE GEORGE COUNTY OF": "166367",
  "TN|JOHNSON COUNTY OF COUNTY EXECUTIVE": "175682",
  "AZ|YAVAPAI COUNTY GOVERNMENT PRESCOTT": "193072",
  "MA|TOWN OF NORTH ATTLEBORO": "166480",
  "AK|MUNICIPALITY OF SKAGWAY": "219910",
  "WI|VILLAGE OF RIB MOUNTAIN": "209897",
  // Cut short, misspelled or carrying a building name; each checked against its county.
  "MA|TOWN OF MANCHESTER": "183914",
  "IL|WINNEBAGO COUNTY HEALTH": "162169",
  "LA|DESOTO PARISH POLICE JURY": "127794",
  "LA|CITY OF WALKER NEW CITY HALL": "166084",
  "OH|WAYNE COUNTY COMMISIONER": "110691",
  "NJ|BOROUGH OF CLF PK": "170112",
  "OR|DALLES CITY OF THE": "173704",
  "RI|TOWN OF CHARLESTON": "194034",
  "CA|CITY OF DUNSMUIR CITY MGR": "207605",
  "PA|MUNICIPALITY OF PENN HILLS": "174200",
  "IA|CITY OF MONTICELLO ROUTINE BUSINESS": "164458",
  "GA|MILLEN CITY OFCITY HALL": "184821",
  "NM|EDDY COUNTY ADMINISTRATION COMPLEX": "170366",
  "ME|VALLEY CARRABASSET OF TOWN": "166212",
  "ND|LAMOURE COUNTY COURTHOUSE": "110188",
  "NY|ESSEX COUNTY GOVERNMENT CENTER": "109463",
  "OR|CLATSOP COUNTY GOVERNMENT MAIN INFO": "209185",
  "OH|MARYANN TOWNSHIP TRUSTEES": "110933",
  "UT|CITY OF SPANISH FORK": "135843",
  "IL|TOWN OF NORMAL MCLEAN COUNTY ILLINOIS": "162491",
  "IN|LAKE COUNTY GOVERNMENT CENTER": "163440",
  "TN|HARDIN COUNTY FIRE DEPARTMENT": "175677",
  "VA|TOWN OF CHRISTIANBURG": "176743",
  "FL|HENDRY COUNTY BOCC": "211986",
  "KS|COUNTY OF GREELEY": "164742",
  "OH|PUTNAM COUNTY BD COMM": "172271",
  "LA|SAINT BERNARD PARISH GOVERMENT": "166012",
  "TN|CITY TOWN OF OLIVER SPRINGS TENN": "202593",
  "LA|HAUGHTON TOWNSHIP OF": "193419",
  "MN|CITY OF CLOQUET MINN": "167413",
  "SC|TOWN OF HILTON HEAD": "174887",
  "TN|DEKALB COUNTY": "175669",
  "TN|COUNTY OF MOORE METROPOLITAN": "175805",
  "OH|WILLSHIRE VILLAGE TREASURER": "172653",
  "VA|PRINCE WM COUNTY GOVERNMENT": "176693",
  "MN|CITY OF PARKERS PRAIRE": "167582",
  "ND|CITY OF WATFORD": "191079",
  "MT|MC CONE COUNTY TREASURER": "129994",
  // Departments whose name says neither "department" nor the parent government.
  "MO|KCMO HEALTH DEPT": "186236",
  "KY|CITY HOPKINSVILLE FINANCE DEPARTMENT": "193400",
  "CA|KERN COUNTY DIST ATTORNEY OFFICE": "189634",
  "CA|DISTRICT ATTORNEY BUTTE CO": "161096",
  "FL|DADE COUNTY AVIATION": "207649",
  "WA|KING COUNTY DCHS": "209716",
  "WA|KING COUNTY OIRM": "209716",
  "CA|COUNTY RIVERSIDE TLMA": "161108",
  "NY|ONONDAGA COUNTY SOCIAL SERVICES": "202191",
  "NJ|MIDDLESEX COUNTY COMPTROLLER": "170104",
  "MI|KALAMAZOO COUNTY BOARD COMMS": "128253",
  "MO|KANSAS CITY DOWNTOWN AIRPORT WHEELER FIELD": "186236",
  "AK|NORTH WEST ARCTIC BOROUGH": "137157",
  "MA|COUNTYOFDUKESCOUNTY": "212030",
  "MO|CITY OF JEFFERSON": "168861",
  "MT|CITY COUNTY OF BUTTE SILVER BOW": "108124",
};

/** Census lists the District as the City of Washington. */
export const DC_ID = "124214";

const KINDS: ReadonlySet<string> = new Set([
  "CITY",
  "TOWN",
  "VILLAGE",
  "BOROUGH",
  "TOWNSHIP",
  "COUNTY",
  "PARISH",
]);

interface Reading {
  kind: GovernmentKind;
  base: string;
  /** The words left over on each side of the government's name. */
  before: string[];
  after: string[];
}

/** Every way to split a name into a type word, a place name and the words left over. */
function readings(tokens: readonly string[]): Reading[] {
  const out: Reading[] = [];
  const add = (kind: GovernmentKind, base: string[], before: string[], after: string[]) =>
    out.push({ kind, base: base.join(" "), before, after });
  tokens.forEach((word, i) => {
    if (!KINDS.has(word)) return;
    const kind = word as GovernmentKind;
    if (tokens[i + 1] === "OF") {
      // CITY OF AUSTIN AVIATION DEPARTMENT; PORT DEPARTMENT OF THE CITY OF OAKLAND
      for (let end = tokens.length; end > i + 2; end--)
        add(kind, tokens.slice(i + 2, end), tokens.slice(0, i), tokens.slice(end));
    }
    if (i === 0) return;
    // KING COUNTY METRO TRANSIT; OZARK CITY OF
    add(kind, tokens.slice(0, i), [], tokens.slice(i + 1));
    // LAKE HAVASU CITY, which is the City of Lake Havasu City
    if (kind === "CITY") add(kind, tokens.slice(0, i + 1), [], tokens.slice(i + 1));
    // BOARD OF SUPERVISORS OF PONTOTOC COUNTY
    const of = tokens.slice(0, i).lastIndexOf("OF");
    if (of > 0 && of < i - 1)
      add(kind, tokens.slice(of + 1, i), tokens.slice(0, of), tokens.slice(i + 1));
  });
  // MAYOR AND CITY COUNCIL OF OCEAN CITY: the title names no type.
  const council = /^MAYOR AND (?:CITY |TOWN )?COUNCIL OF (.+)$/.exec(tokens.join(" "))?.[1];
  if (council)
    for (const base of [council, council.replace(/ CITY$/, "")])
      out.push({ kind: "OTHER", base, before: [], after: [] });
  return out;
}

/** The name's words without the legal wording around them. */
const plainTokens = (name: string, stateName = ""): string[] =>
  nameTokens(name.replace(/\(.*?\)/g, " "))
    .join(" ")
    // OGDEN CITY CORPORATION; CITY OF KISSIMMEE A MUNICIPAL CORPORATION
    .replace(/\bCITY CORP(?:ORATION)?$/, "CITY")
    .replace(/ (?:A )?MUNICIPAL CORP(?:ORATION)?$/, "")
    .replace(/(?:,? INC(?:ORPORATED)?)$/, "")
    // BATH CHARTER TOWNSHIP
    .replace(/^(\w.*) CHARTER TOWNSHIP$/, "CHARTER TOWNSHIP OF $1")
    // BOARD OF COUNTY COMMISSIONERS, BUTLER COUNTY; HARDEE COUNTY BOARD OF COMMISS (cut short)
    // Nothing but the state may follow COUNTY: an airport's board is not the county.
    .replace(/^BOARD OF .* COUNTY [A-Z ]+$/, (all) =>
      stateName && all.endsWith(` COUNTY ${stateName}`) ? all.slice(0, -stateName.length - 1) : all,
    )
    .replace(/^BOARD OF (?:COUNTY )?(?:COMM?IS\w*|SUPERVISORS) (?:OF )?(?=.* COUNTY$)/, "")
    .replace(/(?<= COUNTY) BOARD OF (?:COUNTY )?COMM?IS\w*$/, "")
    .split(" ");

/** SUPERIOR for CHARTER TOWNSHIP OF SUPERIOR. */
const placeTokens = (name: string): string[] => {
  const tokens = nameTokens(name);
  return tokens.slice(tokens.indexOf("OF") + 1);
};

const stateTokens = (state: string): Set<string> =>
  new Set([state, ...nameTokens(STATE_NAMES[state] ?? "")]);

export interface GrantRecipient {
  name: string;
  parent: string;
  state: string;
  county: string;
  business_types: string;
}

export function createGrantMatcher(
  govs: readonly GrantGovernment[],
): (r: GrantRecipient) => GrantMatch {
  const index = buildSameNameIndex(govs);
  const fipsOf = new Map(govs.map((g) => [g.state, g.fips_state]));
  const counties = new Map<string, Set<string>>();
  const fullNames = new Map<string, string[]>();
  for (const g of govs) {
    let c = counties.get(g.fips_state);
    if (!c) counties.set(g.fips_state, (c = new Set()));
    c.add(g.fips_county);
    const key = `${g.state}|${nameTokens(g.name).join(" ")}`;
    fullNames.set(key, [...(fullNames.get(key) ?? []), g.id]);
    // Census's City of Southbridge Town calls itself the Town of Southbridge.
    const town = g.state === "MA" && /^CITY OF (.+) TOWN$/.exec(nameTokens(g.name).join(" "))?.[1];
    if (town)
      for (const name of [`TOWN OF ${town}`, `CITY OF ${town}`, `${town} TOWN`]) {
        const own = `MA|${name}`;
        fullNames.set(own, [...(fullNames.get(own) ?? []), g.id]);
      }
  }
  const byId = new Map(govs.map((g) => [g.id, g]));
  const inCounty = new Map<string, GrantGovernment[]>();
  for (const g of govs) {
    const key = `${g.fips_state}|${g.fips_county}`;
    inCounty.set(key, [...(inCounty.get(key) ?? []), g]);
  }
  // CITY OF LAVERNE for City of La Verne: the same letters, spaced another way.
  const letters = new Map<string, string[]>();
  for (const [key, of] of fullNames) {
    const k = key.replaceAll(" ", "");
    letters.set(k, [...(letters.get(k) ?? []), ...of]);
  }

  /** Leftover words: none that matter, a department, or something else. */
  const extraIs = (
    before: readonly string[],
    after: readonly string[],
    state: ReadonlySet<string>,
    kind: GovernmentKind,
  ): "name" | "department" | null => {
    const extra = [...before, ...after];
    const words = extra.filter((w) => !FILLER.has(w) && !state.has(w));
    if (!words.length) return "name";
    if (kind === "COUNTY" && COUNTY_AGENCY.test(`COUNTY ${after.join(" ")}`)) return "department";
    if (words.some((w) => SEPARATE.has(w))) return null;
    if (
      !after.some((w) => DEPARTMENT.has(w)) &&
      !before.some((w) => DEPARTMENT.has(w) && !WEAK_DEPARTMENT.has(w))
    )
      return null;
    // An airport board or planning commission is often its own body, shared with a neighbor; so is
    // a fire company named after its township. Only a parent record can place those.
    if (extra.some((w) => w === "BOARD" || w === "COMMISSION")) return null;
    if (extra.includes("FIRE") && (kind === "TOWNSHIP" || kind === "COUNTY")) return null;
    // OKLAHOMA CITY COUNTY HEALTH DEPARTMENT belongs to both.
    if (kind !== "COUNTY" && extra.includes("COUNTY")) return null;
    // Louisiana's sheriffs are elected offices with their own books.
    if (kind === "PARISH" && extra.some((w) => w.startsWith("SHERIFF"))) return null;
    return "department";
  };

  /** The address county has another government of that kind and name: Superior Charter Township. */
  const namesakeIn = (id: string, state: string, county: string): boolean => {
    const gov = byId.get(id)!;
    if (gov.fips_county === county) return false;
    const base = placeTokens(gov.name).join(" ");
    return (inCounty.get(`${state}|${county}`) ?? []).some(
      (g) =>
        g.gov_type === gov.gov_type && `${placeTokens(g.name).join(" ")} `.startsWith(`${base} `),
    );
  };

  /** One government for a kind and place name: in the recipient's county, else alone in the state. */
  const pick = (state: string, county: string, kind: GovernmentKind, base: string) => {
    const here = pickSameName(index, { fips_state: state, fips_county: county, kind, base });
    if (here.ok) return here.gov.id;
    if (here.reason === "unclear") return null;
    const found = new Set<string>();
    for (const c of counties.get(state) ?? []) {
      const r = pickSameName(index, { fips_state: state, fips_county: c, kind, base });
      if (r.ok) found.add(r.gov.id);
      else if (r.reason === "unclear") return null;
    }
    const [only] = found;
    return found.size === 1 && !namesakeIn(only!, state, county) ? only! : null;
  };

  const read = (
    name: string,
    stateCode: string,
    county: string,
  ): { id: string; how: "name" | "department" | "no_of" } | null => {
    let tokens = plainTokens(name, nameTokens(STATE_NAMES[stateCode] ?? "").join(" "));
    if (tokens[0] === "THE") tokens = tokens.slice(1);
    if (tokens.at(-1) === "THE") tokens = tokens.slice(0, -1);
    const raw = nameTokens(name).join(" ");
    const alias =
      GRANT_NAME_ALIASES[`${stateCode}|${tokens.join(" ")}`] ??
      GRANT_NAME_ALIASES[`${stateCode}|${raw}`];
    if (alias && byId.has(alias)) return { id: alias, how: "name" as const };
    if (stateCode === "DC") {
      const place = tokens.filter((w) => w !== "GOVERNMENT" && w !== "OF" && w !== "THE").join(" ");
      return place === "DISTRICT COLUMBIA" && byId.has(DC_ID) ? { id: DC_ID, how: "name" } : null;
    }
    const fips = fipsOf.get(stateCode);
    if (!fips) return null;
    const state = stateTokens(stateCode);
    // HONOLULU CITY AND COUNTY OF -> CITY AND COUNTY OF HONOLULU
    const of = tokens.lastIndexOf("OF");
    const turned: string[][] = [tokens];
    if (of > 0 && (of === tokens.length - 1 || tokens[of + 1] === "INC"))
      for (let i = 1; i < of; i++) turned.push([...tokens.slice(i, of + 1), ...tokens.slice(0, i)]);
    for (const t of turned)
      for (let end = t.length; end > 1; end--) {
        const hit = fullNames.get(`${stateCode}|${t.slice(0, end).join(" ")}`);
        const how = hit?.length === 1 ? extraIs([], t.slice(end), state, "OTHER") : null;
        if (how && !namesakeIn(hit![0]!, fips, county.slice(2))) return { id: hit![0]!, how };
      }
    const best = { name: new Set<string>(), department: new Set<string>() };
    for (const r of readings(tokens)) {
      const how = extraIs(r.before, r.after, state, r.kind);
      const id = how && pick(fips, county.slice(2), r.kind, r.base);
      if (how && id) best[how].add(id);
    }
    for (const how of ["name", "department"] as const)
      if (best[how].size) return best[how].size === 1 ? { id: [...best[how]][0]!, how } : null;
    // COUNTY HOUSTON; CHARTER TOWNSHIP OXFORD. Last, and never with INC: TOWN CREEK is a place, and
    // City Green Inc is a charity, not the City of Green.
    const noOf =
      /^((?:CHARTER )?(?:CITY|COUNTY|TOWN|TOWNSHIP|VILLAGE|BOROUGH)) (?!.*\bOF\b)(.+)/.exec(raw);
    const whole = noOf && !/\bINC(?:ORPORATED)?$/.test(raw) && `${noOf[1]!} OF ${noOf[2]!}`;
    const named = whole ? fullNames.get(`${stateCode}|${whole}`) : undefined;
    if (named?.length === 1 && !namesakeIn(named[0]!, fips, county.slice(2)))
      return { id: named[0]!, how: "no_of" };
    const same = letters.get(`${stateCode}|${tokens.join("")}`);
    return same?.length === 1 && !namesakeIn(same[0]!, fips, county.slice(2))
      ? { id: same[0]!, how: "name" }
      : null;
  };

  /** The one municipality or township of the county named before nothing but department words. */
  const bareDepartment = (words: readonly string[], state: string, county: string) => {
    const fips = fipsOf.get(state);
    if (!fips) return null;
    const isPart = (w: string) => DEPARTMENT.has(w) || BARE_FILLER.has(w);
    let end = words.length;
    while (end > 0 && isPart(words[end - 1]!)) end--;
    if (end === 0 || !words.slice(end).some((w) => DEPARTMENT.has(w))) return null;
    const base = words.slice(0, end).join(" ");
    const named = (inCounty.get(`${fips}|${county.slice(2)}`) ?? []).filter(
      (g) => g.gov_type !== "county" && placeTokens(g.name).join(" ") === base,
    );
    // Volunteer fire companies are named after their town.
    if (named.length !== 1 || words.includes("FIRE")) return null;
    return named[0]!.id;
  };

  return ({ name, parent, state, county, business_types }) => {
    const words = nameTokens(name);
    const text = words.join(" ");
    // "EGEGIK VILLAGE" is the tribe; the city beside it is CITY OF EGEGIK.
    if (state === "AK" && words.includes("VILLAGE"))
      return { government_id: null, reason: "separate_body" };
    const reading = read(name, state, county);
    // "CITY OF OGDEN, INC" is the city; "KING COUNTY HEALTH SERVICES INC" is a company.
    const company = /\bINC(?:ORPORATED)?$/.test(text);
    const own = company && reading?.how === "department" ? null : reading;
    // Many governments are recorded as "other", a state, a nonprofit or a district, so the type
    // never overrules a government's full name. It does decide two unclear cases: a bare "BALDWIN
    // COUNTY" that calls itself a school system, and a "department" that may be a charity.
    const local = LOCAL_TYPES.test(business_types);
    const other = !local && OTHER_BODY_TYPES.test(business_types);
    if (own?.how === "no_of")
      return local
        ? { government_id: own.id, how: "name" }
        : { government_id: null, reason: "no_such_government" };
    if (own?.how === "name") {
      if (!local && business_types.includes("G") && !TITLED.test(text))
        return { government_id: null, reason: "not_a_local_government" };
      return { government_id: own.id, how: "name" };
    }
    if (words.some((w) => SEPARATE.has(w)) && !own)
      return { government_id: null, reason: "separate_body" };
    if (other) return { government_id: null, reason: "not_a_local_government" };
    if (own) {
      if (local || /\b(?:DEPARTMENT|DEPT|DIVISION|AGENCY|OFFICE|SHERIFFS?|POLICE)\b/.test(text))
        return { government_id: own.id, how: "department" };
      // COUNTY OF MENDOCINO SOCIAL SERVICES, whose recorded parent is the county
      const books =
        OWN_BOOKS.test(text) && !/^(?:CITY|COUNTY) OF |\bHOUSING\b.* DEVELOPMENT$/.test(text);
      const above = parent && !books ? read(parent, state, county) : null;
      if (above?.how === "name" && above.id === own.id)
        return { government_id: own.id, how: "department" };
      return { government_id: null, reason: "no_such_government" };
    }
    // LONG BEACH AIRPORT, which records itself as a city government.
    if (business_types.includes("C") && !company) {
      const id = bareDepartment(words, state, county);
      if (id) return { government_id: id, how: "department" };
    }
    // A housing commission or water system keeps its own books, whoever its parent is; "CITY OF
    // AUSTIN HOUSING" says it is the city.
    if (OWN_BOOKS.test(text) && !/^(?:CITY|COUNTY) OF /.test(text))
      return { government_id: null, reason: "separate_body" };
    // CHICAGO DEPARTMENT OF TRANSPORTATION, whose parent is CITY OF CHICAGO
    const up = parent ? read(parent, state, county) : null;
    if (up?.how === "name") return { government_id: up.id, how: "parent" };
    return { government_id: null, reason: "no_such_government" };
  };
}

export interface GrantRow {
  key: string;
  award: string;
  /** The recipient's federal id (UEI): one body, however its name is written. */
  uei: string;
  /** Net change of the award in cents: a cut is negative. */
  cents: number;
  name: string;
  parent: string;
  state: string;
  county: string;
  program: string;
  program_title: string;
  agency: string;
  business_types: string;
}

/** One line of the file. Throws on anything a total could be silently wrong from. */
export function parseGrantRecord(get: (c: GrantColumn) => string, fiscalYear: number): GrantRow {
  const key = get("assistance_transaction_unique_key");
  const date = get("action_date");
  if (!(date >= `${fiscalYear - 1}-10-01` && date <= `${fiscalYear}-09-30`))
    throw new Error(`${key}: action date ${date} is not in fiscal year ${fiscalYear}`);
  const type = get("assistance_type_code");
  if (!(GRANT_AWARD_TYPES as readonly string[]).includes(type))
    throw new Error(`${key}: award type ${type} is not a grant`);
  const amount = get("federal_action_obligation");
  if (!/^-?\d+(\.\d+)?$/.test(amount)) throw new Error(`${key}: amount "${amount}"`);
  return {
    key,
    award: get("assistance_award_unique_key"),
    uei: get("recipient_uei"),
    cents: Math.round(Number(amount) * 100),
    name: get("recipient_name"),
    parent: get("recipient_parent_name"),
    state: get("recipient_state_code"),
    county: get("prime_award_transaction_recipient_county_fips_code"),
    program: get("cfda_number"),
    program_title: get("cfda_title"),
    agency: get("awarding_agency_name"),
    business_types: get("business_types_code"),
  };
}

/** How many of a government's largest programs the page names. */
const TOP_PROGRAMS = 3;

/** Net whole dollars, number of awards, then its largest programs: [program number, dollars]. */
export type GrantTotals = readonly [
  dollars: number,
  awards: number,
  top: readonly (readonly [program: string, dollars: number])[],
];

export interface GrantBundle {
  source: typeof GRANTS_SOURCE;
  source_url: string;
  fiscal_year: number;
  fetched_at: string;
  /** The raw files, in date order. */
  files: readonly { filename: string; sha256: string }[];
  /** Award actions matched to a government. */
  matched: number;
  /** Program number to its title and agency, for the programs named below. */
  programs: Readonly<Record<string, readonly [title: string, agency: string]>>;
  governments: Readonly<Record<string, GrantTotals>>;
  /** Governments whose total adds up more than one recipient id, such as a department's own. */
  in_parts: readonly string[];
}

/**
 * Two passes over the same rows: `learn` ties each recipient id to the government its names mean,
 * then `add` counts. So a row whose name or type is unclear follows its recipient id.
 */
export class GrantAggregator {
  private readonly match: ReturnType<typeof createGrantMatcher>;
  private readonly read = new Map<string, GrantMatch>();
  private readonly byUei = new Map<string, string | null>();
  private readonly keys = new Set<string>();
  private readonly byGov = new Map<
    string,
    { cents: number; ueis: Set<string>; awards: Set<string>; programs: Map<string, number> }
  >();
  private readonly titles = new Map<string, readonly [string, string]>();
  private readonly counts = { actions: 0, matched: 0, matched_cents: 0 };

  constructor(govs: readonly GrantGovernment[]) {
    this.match = createGrantMatcher(govs);
  }

  private byName(row: GrantRow): GrantMatch {
    const key = [row.name, row.parent, row.state, row.county, row.business_types].join("\t");
    let m = this.read.get(key);
    if (!m) this.read.set(key, (m = this.match(row)));
    return m;
  }

  learn(row: GrantRow): void {
    const id = this.byName(row).government_id;
    if (!row.uei || id === null) return;
    const known = this.byUei.get(row.uei);
    // Two governments under one id: neither may claim the id's other rows.
    this.byUei.set(row.uei, known === undefined || known === id ? id : null);
  }

  add(row: GrantRow): GrantMatch {
    if (this.keys.has(row.key)) throw new Error(`${row.key} is in the files twice`);
    this.keys.add(row.key);
    this.counts.actions++;
    let m = this.byName(row);
    const known = row.uei ? this.byUei.get(row.uei) : undefined;
    if (m.government_id === null && m.reason !== "separate_body" && known)
      m = { government_id: known, how: "id" };
    if (m.government_id === null) return m;
    this.counts.matched++;
    this.counts.matched_cents += row.cents;
    let g = this.byGov.get(m.government_id);
    if (!g)
      this.byGov.set(
        m.government_id,
        (g = { cents: 0, ueis: new Set(), awards: new Set(), programs: new Map() }),
      );
    g.cents += row.cents;
    g.ueis.add(row.uei);
    g.awards.add(row.award);
    g.programs.set(row.program, (g.programs.get(row.program) ?? 0) + row.cents);
    if (!this.titles.has(row.program))
      this.titles.set(row.program, [row.program_title, row.agency]);
    return m;
  }

  inParts(): string[] {
    return [...this.byGov].flatMap(([id, g]) => (g.ueis.size > 1 ? [id] : [])).sort();
  }

  governments(): Record<string, GrantTotals> {
    const out: Record<string, GrantTotals> = {};
    for (const [id, g] of [...this.byGov].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      const top = [...g.programs]
        .filter(([, cents]) => cents >= 50)
        .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
        .slice(0, TOP_PROGRAMS)
        .map(([program, cents]) => [program, Math.round(cents / 100)] as const);
      out[id] = [Math.round(g.cents / 100), g.awards.size, top];
    }
    return out;
  }

  /** Titles of the programs `governments()` names. */
  programs(): Record<string, readonly [string, string]> {
    const named = Object.values(this.governments()).flatMap((g) => g[2].map(([p]) => p));
    return Object.fromEntries([...new Set(named)].sort().map((p) => [p, this.titles.get(p)!]));
  }

  report() {
    return { ...this.counts, governments: this.byGov.size };
  }
}

export type GrantFacts =
  | { status: "total"; dollars: number; awards: number; top: { title: string; dollars: number }[] }
  | { status: "none" };

export function grantFacts(bundle: GrantBundle, id: string): GrantFacts {
  if (!Object.prototype.hasOwnProperty.call(bundle.governments, id)) return { status: "none" };
  const [dollars, awards, top] = bundle.governments[id]!;
  return {
    status: "total",
    dollars,
    awards,
    top: top.map(([p, d]) => ({ title: bundle.programs[p]?.[0] ?? p, dollars: d })),
  };
}
