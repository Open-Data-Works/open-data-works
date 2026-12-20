// Governing-body names (meetings): which body names in `meetings.body` are the government's own
// elected governing body (its council, commission, board of supervisors, trustees, selectmen,
// aldermen ...), read from the name alone. Used to tell when a government's governing body has
// stopped appearing in the meetings we read (meetings-stale.ts): the sign that it moved its
// meetings to another platform (Rockport TX: AgendaCenter to CivicClerk in 2024).
//
// One registry, two readers: `isGoverningBodyName` (TypeScript) and `governingBodySql` (the same
// rules as a SQL predicate, for D1 and the ops query 70-meetings-governing-stale.sql). Both are
// LIKE shapes, so they agree by construction: a name is governing when it matches an INCLUDE
// shape and no EXCLUDE shape (an exclude may name the includes it lets through). Tests run the
// generated SQL on SQLite against the TypeScript reading and check the ops query carries it.
//
// A body named for the governing body's work (a council committee, a youth council, a library
// board of trustees, a board of police commissioners) is not the governing body. Town meeting is
// left out: it meets once or twice a year, so its age says nothing about a platform move.
// Not for verifying officials: that uses the client's own body type (official-terms.ts) and the
// reviewed list (governing-bodies.ts).

/** One LIKE shape: SQLite LIKE (ASCII case-insensitive, `%` any run, `_` one character). */
export interface GoverningNameShape {
  like: string;
  /** Why it is here, with an example name from the meetings we read. */
  note: string;
}

export interface GoverningNameExclude extends GoverningNameShape {
  /** Names matching one of these are let through this exclude (still subject to the others). */
  unless?: readonly string[];
}

/** Names that are a governing body, unless an exclude says otherwise. */
export const GOVERNING_NAME_INCLUDES: readonly GoverningNameShape[] = [
  { like: "council", note: "Council" },
  { like: "council %", note: "Council Meeting, Council Work Session, Council Agendas" },
  { like: "%city council%", note: "City Council" },
  { like: "%town council%", note: "Town Council" },
  { like: "%village council%", note: "Village Council" },
  { like: "%borough council%", note: "Borough Council" },
  { like: "%township council%", note: "Township Council" },
  { like: "%county council%", note: "County Council" },
  { like: "%common council%", note: "Common Council (Wisconsin, New York cities)" },
  { like: "%municipal council%", note: "Municipal Council" },
  { like: "%metro council%", note: "Metro Council" },
  { like: "%metropolitan council%", note: "Metropolitan Council (Nashville)" },
  { like: "%parish council%", note: "Louisiana Parish Council" },
  { like: "%mayor and council%", note: "Mayor and Council" },
  { like: "%mayor & council%", note: "Mayor & Council" },
  { like: "%mayor/council%", note: "Mayor/Council" },
  { like: "%mayor-council%", note: "Mayor-Council" },
  { like: "%council meeting%", note: "Regular/Special Council Meeting(s), Pre-Council Meeting" },
  { like: "%council work%", note: "Council Work Session, Council Worksessions" },
  { like: "%council of the county%", note: "Council of the County of Maui" },
  { like: "%council of the city%", note: "Council of the City of X" },
  { like: "%council of the town%", note: "Council of the Town of X" },
  { like: "%council of the village%", note: "Council of the Village of X" },
  { like: "%council of the borough%", note: "Council of the Borough of X" },
  { like: "%council of the municipality%", note: "Council of the Municipality of Murrysville" },
  { like: "%council of the whole%", note: "Council of the Whole" },
  { like: "%board of supervisors%", note: "county and township boards of supervisors" },
  { like: "%board of commissioners%", note: "NC/GA counties, PA townships" },
  { like: "%county commission%", note: "County Commission, Board of County Commissioners" },
  { like: "%city commission%", note: "Florida and Kansas city commissions" },
  { like: "%town commission%", note: "Florida town commissions" },
  { like: "%village commission%", note: "Florida village commissions" },
  { like: "%borough commission%", note: "Borough Commission" },
  { like: "commission", note: "a body named just Commission" },
  { like: "commission meeting%", note: "Commission Meeting(s)" },
  { like: "commissioners", note: "Commissioners" },
  { like: "%county commissioners%", note: "Board of County Commissioners, County Commissioners" },
  { like: "%commissioners court%", note: "Texas county Commissioners Court" },
  { like: "%commissioners' court%", note: "Commissioners' Court" },
  { like: "%commissioner's court%", note: "Commissioner's Court" },
  { like: "%board of trustee%", note: "village and township Board of Trustees (or Trustee)" },
  { like: "%village trustees%", note: "Village Trustees" },
  { like: "trustees", note: "Trustees" },
  { like: "%township trustees%", note: "Ohio Township Trustees" },
  { like: "%village board%", note: "Village Board (of Trustees)" },
  { like: "%town board%", note: "New York and Wisconsin Town Board" },
  { like: "%township board%", note: "Michigan Township Board" },
  { like: "%county board%", note: "Wisconsin/Illinois County Board" },
  { like: "%board of selectmen%", note: "New England Board of Selectmen" },
  { like: "%selectboard%", note: "Selectboard" },
  { like: "%select board%", note: "Select Board" },
  { like: "%selectmen%", note: "Selectmen's Meeting" },
  { like: "%board of selectman%", note: "Board of Selectman" },
  { like: "%aldermen%", note: "Board of (Mayor and) Aldermen" },
  { like: "%alderman%", note: "Board of Alderman, Mayor & Board of Alderman" },
  { like: "%alderpersons%", note: "Board of Alderpersons" },
  { like: "%fiscal court%", note: "Kentucky Fiscal Court" },
  { like: "%quorum court%", note: "Arkansas Quorum Court" },
  { like: "%police jury%", note: "Louisiana parish Police Jury" },
  { like: "%legislature%", note: "County Legislature" },
  { like: "%board of legislators%", note: "Westchester-style Board of Legislators" },
  { like: "%freeholders%", note: "New Jersey Board of Chosen Freeholders" },
  { like: "%township committee%", note: "New Jersey Township Committee" },
  { like: "%committee of the whole%", note: "the council sitting as a committee of the whole" },
  { like: "%committee of whole%", note: "City Council Committee of Whole Meeting" },
  { like: "%borough assembly%", note: "Alaska borough assembly" },
  { like: "assembly", note: "Assembly (Alaska boroughs)" },
  { like: "%mayor and board%", note: "Mayor and Board of Trustees/Aldermen" },
  { like: "%mayor & board%", note: "Mayor & Board" },
  { like: "%mayor and commissioners%", note: "Board of Mayor and Commissioners" },
  { like: "%mayor & commissioners%", note: "Board of Mayor & Commissioners" },
  { like: "%board of directors of the city%", note: "Arkansas Board of Directors of the City" },
  { like: "city board of directors%", note: "Arkansas City Board of Directors" },
];

/**
 * Words that make a matching name another body: a committee, an advisory body, a board for one
 * subject. Each covers a name seen among the meetings we read, or an obvious sibling.
 */
export const GOVERNING_NAME_EXCLUDES: readonly GoverningNameExclude[] = [
  {
    like: "%committee%",
    note: "Finance Committee of the Council",
    unless: ["%township committee%", "%committee of the whole%", "%committee of whole%"],
  },
  { like: "%subcommittee%", note: "a subcommittee (even of the township committee)" },
  { like: "%youth%", note: "Youth Council" },
  { like: "%student%", note: "Student Council" },
  { like: "%aging%", note: "Council on Aging" },
  { like: "%senior%", note: "Senior Citizens Council" },
  { like: "%advisory%", note: "Environmental Advisory Council" },
  { like: "%cultural%", note: "Cultural Council" },
  { like: "%arts %", note: "Arts Council" },
  { like: "% arts", note: "Council for the Arts" },
  { like: "%library%", note: "Library Board of Trustees" },
  { like: "%cemetery%", note: "Cemetery Board of Trustees" },
  { like: "%pension%", note: "Police Pension Board of Trustees" },
  { like: "%retirement%", note: "Retirement Board of Trustees" },
  { like: "%relief%", note: "Firemen's Relief Board of Trustees" },
  { like: "%trust fund%", note: "Trustees of the Trust Funds" },
  { like: "%police%", note: "Board of Police Commissioners", unless: ["%police jury%"] },
  { like: "%fire%", note: "Board of Fire Commissioners" },
  { like: "%housing%", note: "Housing Authority Board of Commissioners" },
  { like: "%redevelopment%", note: "Redevelopment Commission" },
  { like: "%development%", note: "Workforce Development Council" },
  { like: "%economic%", note: "Economic Council" },
  { like: "%port %", note: "Port Commission" },
  { like: "%park%", note: "Park District Board of Commissioners" },
  { like: "%recreation%", note: "Recreation Council" },
  { like: "%airport%", note: "Airport Board of Commissioners" },
  { like: "%water%", note: "Soil and Water Conservation District Board of Supervisors" },
  { like: "%sewer%", note: "Sewer Commissioners" },
  { like: "%drainage%", note: "Drainage Board of Commissioners" },
  { like: "%utilit%", note: "Utilities Board of Trustees" },
  { like: "%health%", note: "County Board of Health" },
  { like: "%hospital%", note: "Hospital Board of Trustees" },
  { like: "%school%", note: "School Board of Trustees" },
  { like: "%education%", note: "County Board of Education" },
  { like: "%election%", note: "County Board of Elections" },
  { like: "%canvass%", note: "Board of Canvassers" },
  { like: "%review%", note: "County Board of Review" },
  { like: "%equalization%", note: "County Board of Equalization" },
  { like: "%assess%", note: "Town Board of Assessment Review" },
  { like: "%disabilit%", note: "County Board of Developmental Disabilities" },
  { like: "%conservation%", note: "Conservation District Board of Supervisors" },
  { like: "%historic%", note: "Historic Council" },
  { like: "%planning%", note: "Planning Council" },
  { like: "%zoning%", note: "Village Board of Zoning Appeals" },
  { like: "%appeals%", note: "Town Board of Appeals" },
  { like: "%adjustment%", note: "Board of Adjustment" },
  { like: "%ethics%", note: "Town Board of Ethics" },
  { like: "%civil service%", note: "Civil Service Commission" },
  { like: "%personnel%", note: "Personnel Council" },
  { like: "%tourism%", note: "Tourism Council" },
  { like: "%visitor%", note: "Convention and Visitors Council" },
  { like: "%council of governments%", note: "Council of Governments (regional)" },
  { like: "%council on %", note: "Council on Domestic Violence" },
  { like: "%council for %", note: "Council for Children" },
  { like: "%commission on %", note: "City Commission on the Status of Women" },
  { like: "%authority%", note: "an authority's board" },
  { like: "%district%", note: "a district's board (business, library, park)" },
  { like: "%neighborhood%", note: "Neighborhood Council" },
  { like: "%business council%", note: "Business Council" },
  { like: "%business improvement%", note: "Business Improvement District Board of Trustees" },
  { like: "%sustainab%", note: "Sustainability Council" },
  { like: "%environment%", note: "Environmental Council" },
  { like: "%human %", note: "Human Relations/Rights/Services Council" },
  { like: "%veteran%", note: "Veterans Council" },
  { like: "%safety%", note: "Public Safety Council" },
  { like: "%transit%", note: "Transit Board of Directors" },
  { like: "%workforce%", note: "Workforce Council" },
  { like: "%parish council of%", note: "a church's parish council" },
  { like: "%tree %", note: "Tree Board" },
  {
    like: "%council chamber%",
    note: "a meeting held in the Council Chambers (a place, not a body)",
  },
  { like: "%finance%", note: "County Board of Finance" },
];

/** D1 caps a LIKE pattern at 50 bytes (core/src/__tests__/sqlite-d1.ts). */
export const MAX_LIKE_PATTERN_BYTES = 50;

const fold = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** SQLite LIKE without ESCAPE: ASCII case folding, `%` and `_`, the whole value. */
export function likeMatches(pattern: string, value: string): boolean {
  let re = "";
  for (const c of fold(pattern)) {
    if (c === "%") re += "[\\s\\S]*";
    else if (c === "_") re += "[\\s\\S]";
    else re += c.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "u").test(fold(value));
}

/** A body name as both readers see it: spaces folded and trimmed (`normalizedNameSql`). */
export function normalizedBodyName(name: string): string {
  return name.replace(/\s+/g, " ").trim();
}

/** Whether a meetings body name is the government's elected governing body (by name). */
export function isGoverningBodyName(name: string | null | undefined): boolean {
  if (name === null || name === undefined) return false;
  const n = normalizedBodyName(name);
  if (n === "") return false;
  if (!GOVERNING_NAME_INCLUDES.some((s) => likeMatches(s.like, n))) return false;
  return !GOVERNING_NAME_EXCLUDES.some(
    (x) => likeMatches(x.like, n) && !(x.unless ?? []).some((u) => likeMatches(u, n)),
  );
}

const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;

/**
 * The SQL expression `normalizedBodyName` computes, for a column. Only the whitespace SQLite's
 * trim() and a run of spaces leave: tabs and newlines become spaces first, then doubled spaces are
 * folded (three passes cover runs up to 8 spaces; body names here have at most 3).
 */
export function normalizedNameSql(column: string): string {
  let e = `replace(replace(replace(${column}, char(9), ' '), char(10), ' '), char(13), ' ')`;
  for (let i = 0; i < 3; i++) e = `replace(${e}, '  ', ' ')`;
  return `trim(${e})`;
}

/**
 * `isGoverningBodyName` as a SQL boolean expression over `name`, a column or alias that already
 * holds `normalizedNameSql` of the body (compute it once in a CTE: the predicate names it ~120
 * times). True for a governing name; false or NULL otherwise. Pure LIKE, no parameters.
 */
export function governingBodySql(name: string): string {
  const any = (likes: readonly string[]) =>
    likes.map((l) => `${name} LIKE ${quote(l)}`).join(" OR ");
  const excludes = GOVERNING_NAME_EXCLUDES.map((x) =>
    x.unless && x.unless.length > 0
      ? `(${name} LIKE ${quote(x.like)} AND NOT (${any(x.unless)}))`
      : `${name} LIKE ${quote(x.like)}`,
  );
  return (
    `(${name} <> '' AND (${any(GOVERNING_NAME_INCLUDES.map((s) => s.like))})` +
    ` AND NOT (${excludes.join(" OR ")}))`
  );
}
