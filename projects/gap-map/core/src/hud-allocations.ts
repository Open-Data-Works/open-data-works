/**
 * HUD's community grants set aside by formula for one fiscal year: Community Planning and
 * Development (CPD) formula allocations, per grantee. A line on the Federal grants card (numbers.ts).
 *
 * It is another year and another kind of number than the card's total, so the two are never added.
 * Only larger cities and counties are on HUD's list. Smaller places apply through their state, or
 * share their county's money, so a place that is not listed is never said to get nothing.
 *
 * scripts/load-hud.mjs builds `workers/api/src/data/hud-allocations.json` (no D1 table).
 */
import { nameTokens, parseGovernmentName } from "./epa-water.js";

export const HUD_SOURCE = "hud_cpd_formula";
export const HUD_LABEL = "U.S. Department of Housing and Urban Development";
export const HUD_YEAR = 2026;
export const HUD_PAGE_URL = "https://www.hud.gov/hud-partners/community-budget-26";
export const HUD_FILE_URL =
  "https://www.hud.gov/sites/default/files/CPD/documents/FY2026-Formula-Allocations-All-Grantees.xlsx";
export const HUD_MAX_BYTES = 5 * 1024 * 1024;

export const HUD_COLUMNS = [
  "NAME",
  "STA",
  "TYPE",
  "CDBG",
  "RHP",
  "HOME",
  "ESG",
  "HOPWA",
  "HTF",
  "KEY",
  "CNSRT",
] as const;

/** The programs, in the order they are stored, and what HUD calls them. */
export const HUD_PROGRAMS = [
  ["CDBG", "Community Development Block Grant"],
  ["HOME", "HOME, for affordable housing"],
  ["ESG", "Emergency Solutions Grants, for homelessness"],
  ["HOPWA", "Housing for people with AIDS"],
  ["HTF", "Housing Trust Fund"],
  ["RHP", "Recovery Housing Program"],
] as const;
export type HudProgram = (typeof HUD_PROGRAMS)[number][0];

export interface HudRow {
  name: string;
  state: string;
  type: string;
  key: string;
  /** HOME money for a group of governments ("consortium") this grantee leads. */
  consortium: boolean;
  /** Whole dollars, in the order of HUD_PROGRAMS. */
  dollars: number[];
}

export interface HudGovernment {
  id: string;
  name: string;
  gov_type: string;
  state: string;
  population: number | null;
}

/** [dollars per program, 1 when its HOME money is a group's]. */
export type StoredHud = [number[], 0 | 1];

export interface HudBundle {
  source: string;
  source_url: string;
  fiscal_year: number;
  fetched_at: string;
  sha256: string;
  governments: Record<string, StoredHud>;
}

/** Reads the sheet's rows. A changed header or a value that is not a number stops the build. */
export function parseHudRows(rows: readonly (readonly (string | number | null)[])[]): HudRow[] {
  const head = rows.findIndex((r) => r[0] === "NAME");
  if (head < 0 || HUD_COLUMNS.some((c, i) => rows[head]![i] !== c))
    throw new Error("the HUD file's columns have changed");
  const col = (c: (typeof HUD_COLUMNS)[number]): number => HUD_COLUMNS.indexOf(c);
  return rows
    .slice(head + 1)
    .filter((r) => r[col("STA")])
    .map((r) => {
      const text = (c: (typeof HUD_COLUMNS)[number]): string => String(r[col(c)] ?? "").trim();
      return {
        name: text("NAME"),
        state: text("STA"),
        type: text("TYPE"),
        key: text("KEY"),
        consortium: text("CNSRT") !== "" && text("STA") !== "DC",
        dollars: HUD_PROGRAMS.map(([c]) => {
          const n = Number(r[col(c)] ?? NaN);
          if (!Number.isFinite(n) || n < 0)
            throw new Error(`${text("NAME")}, ${text("STA")}: ${c} is not an amount`);
          return Math.round(n);
        }),
      };
    });
}

/** HUD keys whose name does not lead to its government: merged governments and other spellings. */
export const HUD_KEYS: Readonly<Record<string, string>> = {
  "110006": "124214", // District of Columbia
  "080180": "196483", // Broomfield City/County
  "129031": "101942", // Jacksonville-Duval County
  "130168": "161834", // Athens-Clarke County
  "130192": "194679", // Augusta-Richmond County
  "130750": "161944", // Columbus, Georgia
  "201776": "164911", // Kansas City, Kansas
  "211314": "165831", // Lexington-Fayette
  "211374": "165866", // Louisville-Jefferson
  "219111": "165866", // Jefferson County, Kentucky: merged with Louisville
  "131968": "102163", // Macon-Bibb County: Census lists it as a city
  "220126": "166054", // Baton Rouge
  "220828": "127857", // Houma-Terrebonne
  "220954": "166076", // Lafayette, Louisiana
  "471368": "175728", // Nashville-Davidson
  "181602": "126049", // La Porte, Indiana
  "362480": "208860", // "Glen Falls"
  "264302": "166754", // "Muskegon Hts"
  "342448": "193751", // "Parsippany-Troyhills Twp"
  "491346": "176495", // West Valley City
};

const COUNTY_TYPES = new Set(["Urban County", "Hawaii County", "Consortia"]);
const STATE_TYPES = new Set(["Non-entitlement", "Insular Area"]);
/**
 * New Jersey has five townships called Washington. HUD makes a place a "Metro City" at 50,000 people, so
 * the one it means is the only one near that size.
 */
const LARGE_TOWNSHIP = 45_000;

export type HudMatch =
  | { government_id: string }
  | { government_id: null; reason: "state" | "puerto rico" | "no government" | "unclear" };

const squash = (tokens: readonly string[]): string => tokens.join("");
const TYPE_WORDS = /^(?:COUNTY|PARISH|TOWN|TOWNSHIP|CITY|BOROUGH|VILLAGE|CHARTER)$/;

export function hudMatcher(governments: readonly HudGovernment[]): (row: HudRow) => HudMatch {
  const ids = new Set(governments.map((g) => g.id));
  const byName = new Map<string, { gov: HudGovernment; kind: string }[]>();
  for (const gov of governments) {
    const { base, kind } = parseGovernmentName(gov.name);
    const key = `${gov.state}|${base.replaceAll(" ", "")}`;
    byName.set(key, [...(byName.get(key) ?? []), { gov, kind }]);
  }
  const miss = (reason: "state" | "puerto rico" | "no government" | "unclear"): HudMatch => ({
    government_id: null,
    reason,
  });
  return (row) => {
    const known = HUD_KEYS[row.key];
    if (known) {
      if (!ids.has(known)) throw new Error(`HUD key ${row.key}: no government ${known}`);
      return { government_id: known };
    }
    if (STATE_TYPES.has(row.type)) return miss("state");
    if (row.state === "PR") return miss("puerto rico");
    let tokens = nameTokens(row.name);
    const county =
      tokens.at(-1) === "COUNTY" ||
      tokens.at(-1) === "PARISH" ||
      (COUNTY_TYPES.has(row.type) && tokens[0] === "COUNTY");
    if (tokens[1] === "OF" && TYPE_WORDS.test(tokens[0]!)) tokens = tokens.slice(2);
    const find = (t: readonly string[]) =>
      (byName.get(`${row.state}|${squash(t)}`) ?? []).filter(
        (e) => (e.gov.gov_type === "county") === county,
      );
    const named = tokens.at(-1)!;
    let stripped = tokens;
    while (stripped.length > 1 && TYPE_WORDS.test(stripped.at(-1)!))
      stripped = stripped.slice(0, -1);
    const township = named === "TOWNSHIP";
    // "Ocean City" is a city of that name, "Glendora City" the city of Glendora.
    const whole = find(tokens).filter((e) => e.gov.gov_type !== "township");
    const found = whole.length ? whole : find(stripped);
    if (county) {
      if (found.length === 1) return { government_id: found[0]!.gov.id };
      return miss(found.length ? "unclear" : "no government");
    }
    const pick = (list: typeof found): HudMatch | null =>
      list.length === 1 ? { government_id: list[0]!.gov.id } : null;
    // "Babylon Town" is the town, not the village of Babylon inside it. In Massachusetts it can be a
    // city that kept the word ("Amesbury Town"), so the city is still taken when there is no town.
    const isTown = named === "TOWN" && found.some((e) => e.gov.gov_type === "township");
    const municipal = township || isTown ? [] : found.filter((e) => e.gov.gov_type === "municipal");
    if (municipal.length)
      return pick(municipal) ?? pick(municipal.filter((e) => e.kind === "CITY")) ?? miss("unclear");
    const towns = found.filter((e) => e.gov.gov_type === "township");
    if (!towns.length) return miss("no government");
    return (
      pick(towns) ??
      pick(towns.filter((e) => (e.gov.population ?? 0) >= LARGE_TOWNSHIP)) ??
      miss("unclear")
    );
  };
}

export interface HudBuild {
  governments: Record<string, StoredHud>;
  joins: { key: string; name: string; state: string; type: string; match: HudMatch }[];
}

export function buildHud(rows: readonly HudRow[], governments: readonly HudGovernment[]): HudBuild {
  const match = hudMatcher(governments);
  const from = new Map<string, HudRow[]>();
  const joins = rows.map((row) => {
    const m = match(row);
    if (m.government_id !== null && row.dollars.some((d) => d > 0))
      from.set(m.government_id, [...(from.get(m.government_id) ?? []), row]);
    return { key: row.key, name: row.name, state: row.state, type: row.type, match: m };
  });
  const built: Record<string, StoredHud> = {};
  for (const [id, list] of [...from].sort(([a], [b]) => (a < b ? -1 : 1))) {
    // A city's own grants and its group's HOME money can stand in two rows (Burlington, North
    // Carolina). Anything else would be two grantees taken for one government.
    const programs = HUD_PROGRAMS.map((_, i) => list.filter((r) => r.dollars[i]! > 0));
    if (list.length > 1 && (programs.some((r) => r.length > 1) || !list.some((r) => r.consortium)))
      throw new Error(`${id} has several HUD rows: ${list.map((r) => r.name).join(", ")}`);
    built[id] = [
      programs.map((r, i) => r[0]?.dollars[i] ?? 0),
      list.some((r) => r.consortium) ? 1 : 0,
    ];
  }
  return { governments: built, joins };
}

export interface HudFacts {
  total: number;
  programs: { id: HudProgram; title: string; dollars: number }[];
  /** Its HOME money is for a group of governments. */
  consortium: boolean;
}

export function hudFacts(file: HudBundle | undefined, id: string): HudFacts | null {
  const stored =
    file && Object.prototype.hasOwnProperty.call(file.governments, id)
      ? file.governments[id]
      : null;
  if (!stored) return null;
  const [dollars, joint] = stored;
  return {
    total: dollars.reduce((a, b) => a + b, 0),
    programs: HUD_PROGRAMS.flatMap(([p, title], i) =>
      dollars[i]! > 0 ? [{ id: p, title, dollars: dollars[i]! }] : [],
    ),
    consortium: joint === 1,
  };
}
