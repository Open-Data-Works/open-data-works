// Which body on a meeting list is the government's own elected council or board, told by its name
// and the type of government alone ("City Council", "Board of Supervisors", "Commissioners Court").
// A name we do not know is not guessed: the caller then has no governing body. (The officials data
// has its own, reviewed list: governing-bodies.ts.)

const BOARD_MEMBERS =
  "(?:alderm[ae]n|alderpersons|alders|selectmen|selectpersons|trustees|commissioners|supervisors)";
/** The whole name, once the place's name and the kind of meeting are off (`bareBodyName`). */
const NAMES: Record<string, RegExp> = {
  municipal: new RegExp(
    "^(?:(?:(?:city|town|village|borough|common|municipal|metro|metropolitan|city county) )?council|(?:city |borough )?assembly|" +
      "(?:(?:city|town|village) )?commission|(?:city|town|village) board|" +
      `(?:(?:city|town|village|borough) )?(?:president and |mayor and )?board of (?:mayor and |city )?${BOARD_MEMBERS}(?: and mayor)?|` +
      "mayor(?: and)? (?:(?:city|town|common) )?council|mayor and (?:alderm[ae]n|commissioners)|select ?board)$",
  ),
  county: new RegExp(
    "^(?:(?:county )?board of (?:county )?(?:commissioners|supervisors|commission|legislators)|" +
      "(?:metropolitan )?(?:county |parish |borough )?(?:council|commissioners|commission|legislature|assembly)|county board|" +
      "(?:county )?commissioners? court|county court|fiscal court|quorum court|police jury)$",
  ),
  township: new RegExp(
    "^(?:(?:(?:town|township|charter township) )?(?:board|council)|legislative council|(?:town|township) commission|(?:mayor and )?township committee|" +
      "mayor and (?:township )?council|(?:board of )?selectmens?|" +
      `(?:(?:town|township) )?board of ${BOARD_MEMBERS}|select ?board)$`,
  ),
};
/** Words for the kind of meeting or its date, not for who met. */
const MEETING_KIND = new Set(
  (
    "the honorable special regular regularly called scheduled rescheduled emergency organizational reorganizational annual " +
    "joint concurrent meeting meetings session sessions pre retreat briefing packet work worksession workshop workshops formal " +
    "stated closed open agenda minutes hearing hearings hybrid virtual with am pm " +
    "january february march april may june july august september october november december " +
    "monday tuesday wednesday thursday friday saturday sunday"
  ).split(" "),
);
/** Kinds of meeting only after the body ("Board budget hearing"): a "Budget Board" is another body. */
const KIND_AFTER = new Set(["budget", "business", "executive", "legislative", "public", "study"]);
const HEAD_WORD = /^(?:council|board|commission|commissioners|court|assembly|legislature)$/;
/**
 * What may follow the council's name after a dash or a slash: the kind of meeting, or a body that sits
 * with it. Anything else is another body or a committee of it ("City Council - Finance").
 */
const JOINED =
  /\b(?:meeting|session|workshop|hearing|retreat|briefing|quorum|regular|special|rescheduled|virtual|agenda|rm|wss|housing|successor|redevelopment|financing|(?:planning|public|utility|improvement) (?:agency|authority)|planning commission|school board)/;
const OTHER_BODY =
  /committee|\bcmte\b|advisory|youth|task ?force|caucus|appointments|liaison|library|pension|retirement|appeals|police|health/;
const words = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f'’`.]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** "SPECIAL Limestone County Commissioners' Court Meeting 6-1-26" of Limestone -> "county commissioners court". */
function bareBodyName(body: string, place: string): string {
  const own = words(place).replace(
    /^(?:(?:city|town|village|borough|county|parish|township|municipality|charter)(?: and (?:borough|county))? )+of /,
    "",
  );
  let s = ` ${words(body).replace(/\bbocc\b/, "board of county commissioners")} `;
  if (own) s = s.replace(` ${own} `, " ");
  const all = s.split(" ").filter((w) => w && !MEETING_KIND.has(w) && !/^\d+$/.test(w));
  const head = all.findIndex((w) => HEAD_WORD.test(w));
  s = ` ${all.filter((w, i) => !(head >= 0 && i > head && KIND_AFTER.has(w))).join(" ")} `;
  return s
    .replace(/^ of /, " ")
    .replace(/^ (?:city|town|village|borough|county|township)(?: and borough)? of (?!the )/, " ")
    .replace(/^ city and borough (?=assembly )/, " ")
    .replace(/ of(?: the)?(?: (?:city|town|village|borough|county|township))?(?: of)? $/, " ")
    .trim();
}

/**
 * Whether a body is the government's own council or board, by its name and `gov_type`. A meeting it
 * holds with another body ("City Council/Housing Authority") is still its own; a committee is not,
 * except New Jersey's "Township Committee", which is the governing body itself.
 */
export function isGoverningBody(body: string, govType: string, place: string): boolean {
  const re = NAMES[govType];
  if (!re) return false;
  const name = body.slice(0, 200);
  if (re.test(bareBodyName(name, place))) return true;
  const [first, ...rest] = name
    .split(
      /\s*[/(:;*,]\s*|\s+[-–—]+\s+|-\s+|\s+(?:and|&)\s+(?=housing|authorit|successor|redevelop)/i,
    )
    .filter(Boolean);
  if (first === undefined || rest.length === 0) return false;
  // Its own meeting, or it sits with others: "City Council/Housing Authority", never "Board of
  // Trustees - Library". A body that has a second name of the same kind keeps it (Westlake TX).
  const joined = (part: string) =>
    /^\W*\d/.test(part) || JOINED.test(part.toLowerCase()) || re.test(bareBodyName(part, place));
  return (
    !/^(?:commission|board)$/.test(bareBodyName(first, place)) &&
    !OTHER_BODY.test(rest.join(" ").toLowerCase()) &&
    rest.some(joined) &&
    re.test(bareBodyName(first, place))
  );
}
