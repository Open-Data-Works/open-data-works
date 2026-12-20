// Governing-body names (meetings): which body names in `meetings.body` are the government's own
// elected governing body (its council, commission, board of supervisors, trustees, selectmen,
// aldermen ...), read from the name alone. Used to tell when a government's governing body has
// stopped appearing in the meetings we read (meetings-stale.ts): the sign that it moved its
// meetings to another platform (Rockport TX: AgendaCenter to CivicClerk in 2024).
//
// One registry, two readers: `isGoverningBodyName` (TypeScript) and `governingBodySql` (the same
// rules as a SQL predicate, for D1 and the ops query 70-meetings-governing-stale.sql). Both read
// the same normalized name (`normalizedBodyName` / `normalizedNameSql`: the same replacements, in
// the same order) with the same LIKE shapes, so they agree by construction: a name is governing
// when it matches an INCLUDE shape and no EXCLUDE shape (an exclude may name the includes it lets
// through). Tests run the generated SQL on SQLite against the TypeScript reading.
//
// The normalized name is padded with a space at each end and its punctuation is spaces, so a
// shape names whole words with spaces: "% sewer %" excludes "Sewer Commissioners" but not a
// "Sewerville" council; "% park district %" excludes the park district but not "Park City
// Council". A word that often starts a place name (Port, Park, Water, Tree) is excluded only in a
// phrase, or at the start of the name (" park board %": not "Orland Park Board of Trustees").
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

/** Leading shapes that let a joint name ("City Council/Housing Authority") through an exclude. */
const LEAD_COUNCIL: readonly string[] = [
  " city council %",
  " town council %",
  " village council %",
  " council %",
  " board of trustees %",
  " trustees %",
];

/** Names that are a governing body, unless an exclude says otherwise (normalized: see above). */
export const GOVERNING_NAME_INCLUDES: readonly GoverningNameShape[] = [
  { like: " council ", note: "Council" },
  { like: " council %", note: "Council Meeting, Council Work Session, Council Agendas" },
  { like: "% city council %", note: "City Council, Rockport City Council" },
  { like: "% town council %", note: "Town Council" },
  { like: "% village council %", note: "Village Council" },
  { like: "% borough council %", note: "Borough Council" },
  { like: "% township council %", note: "Township Council" },
  { like: "% county council %", note: "County Council" },
  { like: "% common council %", note: "Common Council (Wisconsin, New York cities)" },
  { like: "% municipal council %", note: "Municipal Council" },
  { like: "% metro council %", note: "Metro Council" },
  { like: "% metropolitan council %", note: "Metropolitan Council (Nashville)" },
  { like: "% parish council %", note: "Louisiana Parish Council" },
  { like: "% mayor council %", note: "Mayor & Council, Mayor/Council, Mayor-Council" },
  { like: "% mayor and council %", note: "Mayor and Council" },
  { like: "% council meeting%", note: "Regular/Special Council Meeting(s), Pre-Council Meeting" },
  { like: "% council work%", note: "Council Work Session, Council Worksessions" },
  { like: "% council of the county %", note: "Council of the County of Maui" },
  { like: "% council of the city %", note: "Council of the City of X" },
  { like: "% council of the town %", note: "Council of the Town of X" },
  { like: "% council of the village %", note: "Council of the Village of X" },
  { like: "% council of the borough %", note: "Council of the Borough of X" },
  { like: "% council of the municipality %", note: "Council of the Municipality of Murrysville" },
  { like: "% council of the whole %", note: "Council of the Whole" },
  { like: "% board of supervisors %", note: "county and township boards of supervisors" },
  { like: "% board of commissioners %", note: "NC/GA counties, PA townships" },
  { like: "% county commission %", note: "County Commission, Board of County Commission" },
  { like: "% county commissioners %", note: "Board of County Commissioners" },
  { like: "% city commission %", note: "Florida and Kansas city commissions" },
  { like: "% town commission %", note: "Florida town commissions" },
  { like: "% village commission %", note: "Florida village commissions" },
  { like: "% borough commission %", note: "Borough Commission" },
  { like: " commission ", note: "a body named just Commission" },
  { like: " commissioners ", note: "Commissioners" },
  {
    like: "% commissioners court %",
    note: "Texas county Commissioners Court, Commissioners' Court",
  },
  { like: "% commissioner s court %", note: "Commissioner's Court" },
  { like: "% board of trustee %", note: "Board of Trustee" },
  { like: "% board of trustees %", note: "village and township Board of Trustees" },
  { like: "% village trustees %", note: "Village Trustees" },
  { like: "% township trustees %", note: "Ohio Township Trustees" },
  { like: " trustees ", note: "Trustees" },
  { like: "% village board %", note: "Village Board (of Trustees)" },
  { like: "% town board %", note: "New York and Wisconsin Town Board" },
  { like: "% township board %", note: "Michigan Township Board" },
  { like: "% county board %", note: "Wisconsin/Illinois County Board" },
  { like: "% board of selectmen %", note: "New England Board of Selectmen" },
  { like: "% board of selectman %", note: "Board of Selectman" },
  { like: "% selectmen%", note: "Selectmen, Selectmen's Meeting" },
  { like: "% selectboard %", note: "Selectboard" },
  { like: "% select board %", note: "Select Board" },
  { like: "% aldermen %", note: "Board of (Mayor and) Aldermen" },
  { like: "% alderman %", note: "Board of Alderman, Mayor & Board of Alderman" },
  { like: "% alderpersons %", note: "Board of Alderpersons" },
  { like: "% fiscal court %", note: "Kentucky Fiscal Court" },
  { like: "% quorum court %", note: "Arkansas Quorum Court" },
  { like: "% police jury %", note: "Louisiana parish Police Jury" },
  { like: "% legislature %", note: "County Legislature, Full Legislature" },
  { like: "% board of legislators %", note: "Westchester-style Board of Legislators" },
  { like: "% freeholders %", note: "New Jersey Board of Chosen Freeholders" },
  { like: "% township committee %", note: "New Jersey Township Committee" },
  { like: "% committee of the whole %", note: "the council sitting as a committee of the whole" },
  { like: "% committee of whole %", note: "City Council Committee of Whole Meeting" },
  { like: "% borough assembly %", note: "Alaska borough assembly" },
  { like: " assembly ", note: "Assembly (Alaska boroughs)" },
  { like: "% mayor and board %", note: "Mayor and Board of Trustees/Aldermen" },
  { like: "% mayor board %", note: "Mayor & Board" },
  { like: "% mayor and commissioners %", note: "Board of Mayor and Commissioners" },
  { like: "% mayor commissioners %", note: "Board of Mayor & Commissioners" },
  { like: "% board of directors of the city %", note: "Arkansas Board of Directors of the City" },
  { like: " city board of directors %", note: "Arkansas City Board of Directors" },
  // Variants found by the 2026-12-20 review of governments with no recognized governing body.
  { like: " assembly meeting%", note: "Assembly Meeting" },
  { like: " assembly regular%", note: "ASSEMBLY REGULAR MEETING (Matanuska-Susitna)" },
  { like: " assembly special%", note: "ASSEMBLY SPECIAL MEETING" },
  { like: " assembly work%", note: "ASSEMBLY WORK SESSION" },
  { like: "% burgess commissioners %", note: "Burgess & Commissioners (Walkersville MD)" },
  { like: "% burgess and commissioners %", note: "Burgess and Commissioners" },
  { like: "% warden and burgesses %", note: "Board of Warden and Burgesses (Fenwick CT)" },
  { like: "% wardens and burgesses %", note: "Wardens and Burgesses" },
  { like: "% board of town commissioners %", note: "Board of Town Commissioners (Bel Air MD)" },
  { like: "% legislative council %", note: "Legislative Council (Hamden CT)" },
  { like: "% commissioner court %", note: "Commissioner Court (Erath TX)" },
  {
    like: "% county commissioner %",
    note: "County Commissioner, County Commissioner & Board of X",
  },
  { like: " commissioners regular%", note: "Commissioners Regular Meeting (Hancock OH)" },
  { like: " commissioners special%", note: "Commissioners Special Meeting" },
  { like: " commissioners meeting%", note: "Commissioners Meeting(s)" },
  { like: " commissioner meeting%", note: "Commissioner Meetings (Osage KS)" },
  { like: " commissioner board %", note: "Commissioner Board (Juniata PA)" },
  { like: " bcc %", note: "BCC Tuesday Hearing, BCC Work Session (Colorado counties)" },
  { like: " bocc %", note: "BOCC Packets (Clear Creek CO)" },
  { like: " board ", note: "a body named just Board (Muskegon MI)" },
  { like: " full board ", note: "Full Board" },
  { like: " regular board%", note: "Regular Board (Hillside IL), Regular Board Meeting" },
  { like: " special board%", note: "Special Board Meeting" },
  { like: " regular session board%", note: "Regular Session Board Meetings (Four Seasons MO)" },
  { like: " special session board%", note: "Special Session Board Meetings" },
  { like: " board meeting%", note: "Board Meeting(s) (Park Forest IL)" },
  { like: " board of a whole ", note: "Board of a Whole (Hillside IL, sic)" },
  { like: " board of the whole ", note: "Board of the Whole" },
  { like: " board of directors ", note: "Arkansas city Board of Directors (Hot Springs, Barling)" },
  { like: " governing board ", note: "Governing Board (Ayden NC)" },
  { like: " governing body ", note: "Governing Body" },
  { like: "% board of managers %", note: "Board of Managers (Chevy Chase Village MD)" },
  { like: "% commission meeting%", note: "City of Canyon Commission Meetings" },
  { like: "% commission agenda%", note: "COMMISSION AGENDAS & MINUTES (Cactus TX)" },
  { like: "% town of % commission %", note: "Town of Marineland Commission" },
  { like: "% city of % commission %", note: "City of X Commission" },
  { like: "% county court %", note: "Grant County Court (Oregon county court)" },
  { like: " trustees %", note: "Trustees/Planning (Sagaponack NY)" },
  { like: " voting session%", note: "Voting Session (Ephrata PA borough council)" },
  { like: " business meeting%", note: "Business Meetings (Lansdale PA borough council)" },
  // Leading shapes the joint-name `unless` lists below point at.
  {
    like: " city council %",
    note: "City Council/Housing Authority, City Council - Successor Agency",
  },
  { like: " town council %", note: "Town Council and X" },
  { like: " village council %", note: "Village Council and X" },
  { like: " board of trustees %", note: "Board of Trustees and Fraser Housing Authority" },
  { like: " selectboard %", note: "Selectboard / Board of Health (Deerfield MA)" },
  {
    like: " county commissioner %",
    note: "County Commissioner & Board of Adjustment (Lawrence SD)",
  },
];

/**
 * Words that make a matching name another body: a committee, an advisory body, a board for one
 * subject. Each covers a name seen among the meetings we read, or an obvious sibling. A shape
 * without spaces round its word (`%library%`) is safe inside place names; one that is not is
 * written as whole words (`% water %`) or as a phrase (`% park district %`).
 */
export const GOVERNING_NAME_EXCLUDES: readonly GoverningNameExclude[] = [
  {
    like: "%committee%",
    note: "Finance Committee of the Council",
    unless: ["% township committee %", "% committee of the whole %", "% committee of whole %"],
  },
  { like: "%subcommittee%", note: "a subcommittee (even of the township committee)" },
  { like: "%youth%", note: "Youth Council" },
  { like: "% student%", note: "Student Council" },
  { like: "% aging %", note: "Council on Aging" },
  { like: "% senior%", note: "Senior Citizens Council" },
  { like: "%advisory%", note: "Environmental Advisory Council" },
  { like: "%cultural%", note: "Cultural Council" },
  { like: "% arts %", note: "Arts Council, Council for the Arts" },
  { like: "%library%", note: "Library Board of Trustees" },
  { like: "%cemetery%", note: "Cemetery Board of Trustees" },
  { like: "%pension%", note: "Police Pension Board of Trustees" },
  { like: "%retirement%", note: "Retirement Board of Trustees" },
  { like: "% relief %", note: "Firemen's Relief Board of Trustees" },
  { like: "% trust fund%", note: "Trustees of the Trust Funds" },
  { like: "% police %", note: "Board of Police Commissioners", unless: ["% police jury %"] },
  { like: "% fire %", note: "Board of Fire Commissioners" },
  { like: "% firemen%", note: "Firemen's Board" },
  { like: "%housing%", note: "Housing Authority Board of Commissioners", unless: LEAD_COUNCIL },
  { like: "%redevelopment%", note: "Redevelopment Commission", unless: LEAD_COUNCIL },
  { like: "%development%", note: "Workforce Development Council", unless: LEAD_COUNCIL },
  { like: "%economic%", note: "Economic Council" },
  { like: "% port commission%", note: "Port Commission" },
  { like: "% of the port %", note: "Board of Commissioners of the Port" },
  { like: "% park district %", note: "Park District Board of Commissioners" },
  { like: " park board %", note: "Park Board (not Orland Park Board of Trustees)" },
  { like: " park commission%", note: "Park Commission(ers) (not Winter Park Commission)" },
  { like: "% of park commissioners %", note: "Board of Park Commissioners" },
  { like: "% parks %", note: "Parks Council" },
  { like: "%recreation%", note: "Recreation Council" },
  { like: "%airport%", note: "Airport Board of Commissioners" },
  { like: "% water board %", note: "Water Board (not Water Valley Board of Aldermen)" },
  { like: "% of water %", note: "Board of Water Commissioners" },
  { like: "% water commission%", note: "City Water Commission" },
  { like: "%waterworks%", note: "Waterworks Board of Trustees" },
  { like: "%wastewater%", note: "Wastewater Board of Trustees" },
  { like: "% sewer %", note: "Sewer Commissioners" },
  { like: "%drainage%", note: "Drainage Board of Commissioners" },
  { like: "%utilit%", note: "Utilities Board of Trustees" },
  { like: "% health %", note: "County Board of Health", unless: [" selectboard %"] },
  { like: "%hospital%", note: "Hospital Board of Trustees" },
  { like: "% school %", note: "School Board of Trustees" },
  { like: "% schools %", note: "Board of Trustees of the Schools" },
  { like: "%education%", note: "County Board of Education" },
  { like: "%election%", note: "County Board of Elections" },
  { like: "%canvass%", note: "Board of Canvassers" },
  { like: "% review %", note: "County Board of Review" },
  { like: "%equalization%", note: "County Board of Equalization" },
  { like: "% assess%", note: "Town Board of Assessment Review" },
  { like: "%disabilit%", note: "County Board of Developmental Disabilities" },
  { like: "%conservation%", note: "Conservation District Board of Supervisors" },
  { like: "%historic%", note: "Historic Council" },
  { like: "%planning%", note: "Planning Council", unless: LEAD_COUNCIL },
  { like: "%zoning%", note: "Village Board of Zoning Appeals" },
  { like: "% appeals %", note: "Town Board of Appeals" },
  { like: "%adjustment%", note: "Board of Adjustment", unless: [" county commissioner %"] },
  { like: "% ethics %", note: "Town Board of Ethics" },
  { like: "% civil service %", note: "Civil Service Commission" },
  { like: "%personnel%", note: "Personnel Council" },
  { like: "%tourism%", note: "Tourism Council" },
  { like: "% visitor%", note: "Convention and Visitors Council" },
  { like: "% council of governments %", note: "Council of Governments (regional)" },
  { like: "% council of government %", note: "Council of Government (NMCOG)" },
  { like: "% council on %", note: "Council on Domestic Violence" },
  { like: "% council for %", note: "Council for Children" },
  { like: "% commission on %", note: "City Commission on the Status of Women" },
  { like: "%authority%", note: "an authority's board", unless: LEAD_COUNCIL },
  { like: "% district %", note: "a district's board (business, library, park)" },
  { like: "%neighborhood%", note: "Neighborhood Council" },
  { like: "% business council %", note: "Business Council" },
  { like: "% business improvement %", note: "Business Improvement District Board of Trustees" },
  { like: "%sustainab%", note: "Sustainability Council" },
  { like: "%environment%", note: "Environmental Council" },
  { like: "% human %", note: "Human Relations/Rights/Services Council" },
  { like: "% veteran%", note: "Veterans Council" },
  { like: "% safety %", note: "Public Safety Council" },
  { like: "% transit %", note: "Transit Board of Directors" },
  { like: "%workforce%", note: "Workforce Council" },
  { like: "% parish council of %", note: "a church's parish council" },
  { like: " tree %", note: "Tree Board (not Lone Tree City Council)" },
  {
    like: "% council chamber%",
    note: "a meeting held in the Council Chambers (a place, not a body)",
  },
  { like: "% finance %", note: "County Board of Finance" },
  { like: "% fair board %", note: "County Fair Board (a plain Board is governing)" },
  { like: "%calendar%", note: "City Court Calendar (a court, not a county court)" },
  { like: "%docket%", note: "Court Docket" },
];

/** D1 caps a LIKE pattern at 50 bytes (core/src/__tests__/sqlite-d1.ts). */
export const MAX_LIKE_PATTERN_BYTES = 50;

/**
 * Characters read as a space, in this order: whitespace D1 stores in body names (tab, newline,
 * carriage return, the no-break space an `&nbsp;` decodes to) and punctuation between words.
 */
export const NAME_SPACE_CHARS: readonly string[] = [
  "\t",
  "\n",
  "\r",
  "\u00a0",
  "-",
  "/",
  ",",
  ".",
  ":",
  ";",
  "(",
  ")",
  "&",
  "'",
  '"',
  "|",
  "_",
];
/** Passes of `"  " → " "`: each halves a run of spaces, so 5 passes fold runs of up to 32. */
const SPACE_FOLD_PASSES = 5;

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

/**
 * A body name as both readers see it: NAME_SPACE_CHARS made spaces, runs of spaces folded (the
 * same passes as the SQL), trimmed, and one space put at each end. "" for an empty name.
 */
export function normalizedBodyName(name: string): string {
  let s = name;
  for (const c of NAME_SPACE_CHARS) s = s.split(c).join(" ");
  for (let i = 0; i < SPACE_FOLD_PASSES; i++) s = s.split("  ").join(" ");
  s = s.replace(/^ +| +$/g, "");
  return s === "" ? "" : ` ${s} `;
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
const sqlChar = (c: string) => `char(${c.codePointAt(0)})`;

/**
 * `normalizedBodyName` as a SQL expression over `column` (NULL stays NULL). Compute it once in a
 * CTE and hand the alias to governingBodySql.
 */
export function normalizedNameSql(column: string): string {
  let e = column;
  for (const c of NAME_SPACE_CHARS) e = `replace(${e}, ${sqlChar(c)}, ' ')`;
  for (let i = 0; i < SPACE_FOLD_PASSES; i++) e = `replace(${e}, '  ', ' ')`;
  return `CASE WHEN trim(${e}, ' ') = '' THEN '' ELSE ' ' || trim(${e}, ' ') || ' ' END`;
}

/** Most terms one OR chain holds before orAll splits it: SQLite reads `a OR b OR c` left-deep. */
const OR_CHAIN_MAX = 8;

/**
 * Terms joined by OR as a balanced tree. D1 refuses an expression tree deeper than 100
 * ("Expression tree is too large (maximum depth 100)"), and SQLite parses a flat chain of n terms
 * n deep, so a flat chain stops working at about 100 shapes; halving keeps the depth ~log n.
 */
export function orAll(terms: readonly string[]): string {
  if (terms.length <= OR_CHAIN_MAX) return terms.join(" OR ");
  const mid = Math.ceil(terms.length / 2);
  return `(${orAll(terms.slice(0, mid))}) OR (${orAll(terms.slice(mid))})`;
}

/**
 * `isGoverningBodyName` as a SQL boolean expression over `name`, a column or alias that already
 * holds `normalizedNameSql` of the body (the predicate names it ~150 times). True for a governing
 * name; false or NULL otherwise. Pure LIKE, no parameters.
 */
export function governingBodySql(name: string): string {
  const any = (likes: readonly string[]) => orAll(likes.map((l) => `${name} LIKE ${quote(l)}`));
  const excludes = GOVERNING_NAME_EXCLUDES.map((x) =>
    x.unless && x.unless.length > 0
      ? `(${name} LIKE ${quote(x.like)} AND NOT (${any(x.unless)}))`
      : `${name} LIKE ${quote(x.like)}`,
  );
  return (
    `(${name} <> '' AND (${any(GOVERNING_NAME_INCLUDES.map((s) => s.like))})` +
    ` AND NOT (${orAll(excludes)}))`
  );
}
