// The board and the link text of an own-website meeting, as shown to the public: the one reading of
// page_meeting_extractions.body and .title every public surface uses. The board is what the page's
// heading names, so it can differ from the document's (PAGE_BODY_CHECK).
import { screenMeetingName, screenPublicText } from "./name-screen.js";

/**
 * The check behind showing the board: 80 rows with a board drawn from all page-v18 rows with an
 * agenda or minutes link, read against the document, before the rules below removed any name
 * (docs/audits/own-website-board-names-2026-12-23.md).
 */
export const PAGE_BODY_CHECK = {
  checkedOn: "2026-12-23",
  correct: 55,
  judged: 58,
  unsettled: 5,
  notOpened: 17,
} as const;

const MONTH =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const YEAR = "(?:19|20)\\d{2}(?:\\s*[-–/]\\s*(?:(?:19|20)\\d{2}|\\d{2}))?";
/**
 * Page words before a board's name: "Archived", "Links to", "View the 2026", "April 2026 –".
 * "View" goes only before "the" or a year, "Draft" and "Archive" not before a name they belong to
 * ("Draft Review Board").
 */
const PAGE_LEAD_RE = new RegExp(
  `^(?:(?:archived|archives|approved)(?=[\\s:–—-])|links?\\s+to(?:\\s+the)?(?=[\\s:])|view(?=\\s+(?:the\\s|(?:19|20)\\d{2}))(?:\\s+the)?|${MONTH}\\s+${YEAR}|${YEAR}|[-–—:|,])\\s*`,
  "i",
);
/** Words of a page's list of documents: a "board" holding one is a heading, not a name. */
const DOCUMENT_WORD_RE = /\b(?:agendas?|minutes|packets?)\b/i;

const NOUN =
  "council|board|commission|commissioners|committee|trustees|authority|district|assembly|selectmen|aldermen|supervisors";
const NOUN_RE = new RegExp(`^(?:${NOUN})$`);
/** A room or a topic holding a board's noun: "Council Chambers", "Board Room", "Board Appointments". */
const NOT_A_BOARD_RE = new RegExp(
  `\\b(?:${NOUN}) (?:chambers?|rooms?|appointments?|members?|vacanc(?:y|ies)|elections?|goals|retreat)\\b`,
  "g",
);
/** What a special board is about. Governing boards have none of these before or after their noun. */
const KIND_RE =
  /^(?:librar(?:y|ies)|tourism|parks?|recreation|cemetery|airport|housing|beer|historic(?:al)?|preservation|utilit(?:y|ies)|police|pension|harbor|sewer|wastewater|tree|arts|ethics|personnel|museum|planning|plan|zoning|finance|budget|water|streets?|roads?|propert(?:y|ies)|revitalization|development|economic|health|education|school|appeals|adjustment|elections?|audit|insurance|safety|fire|rules|technology|legislative|transportation|traffic|buildings?|grounds|environmental|conservation|events|services|works|ordinance|review|advisory|redevelopment|increment|tif|downtown|senior|youth|aging|salary|retirement|assessors?|assessment|land|use|steering|charter|equalization|social|liquor|human|relations|civil|tax|animal)$/;
/** The only kinds read before "council": "Orchard Park Council" is a place's council. */
const COUNCIL_KIND_RE = /^(?:youth|arts|library|senior|planning)$/;
/** A place word before the noun: the governing board ("Park City Council", "Town Board"). */
const PLACE_RE = /^(?:city|town|village|county|township|borough|common|parish)$/;
/** Names of one governing board: a "Village Board" is its "Trustees", "Aldermen" are a "Council". */
const BOARD_NOUNS = "board trustees commissioners commission selectmen aldermen supervisors".split(
  " ",
);
const COUNCIL_NOUNS = ["council", "aldermen"];
const sameNoun = (a: string, b: string) =>
  a === b || [BOARD_NOUNS, COUNCIL_NOUNS].some((s) => s.includes(a) && s.includes(b));

interface NamedBoard {
  noun: string;
  kinds: Set<string>;
  /** Named as the government's own: "Town Board", "Board of Selectmen", "Council". */
  governing: boolean;
  /** Governing as "Board of Trustees", which is also what a library calls its board. */
  trustees: boolean;
}
const stem = (w: string) => w.replace(/(?:ies|y|s)$/, "");

/** The boards a heading or a link text names. */
function boardsIn(text: string): NamedBoard[] {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9&]+/g, " ")
    .replace(/\bp ?(?:&|and) ?z\b/g, "planning zoning commission")
    .replace(/\b(?:z ?b ?a|b ?z ?a)\b/g, "zoning board of appeals")
    .replace(/\bh ?p ?c\b/g, "historic preservation commission")
    .replace(/\bplan(?:ning)? comm?(?:ission)?\b/g, "planning commission")
    .replace(/\bselect ?board\b/g, "board of selectmen")
    // The council itself, sitting as a committee.
    .replace(/\bcommittee of the whole\b/g, " ")
    .replace(/\bdistrict (?:no )?\d+\b/g, " ")
    // "Planning & Zoning Agenda", "Planning Minutes": the board without its noun.
    .replace(
      /\b((?:planning|zoning)(?: (?:& |and )?(?:planning|zoning))?)(?= (?:agendas?|minutes|packets?|meetings?)\b)/g,
      "$1 board",
    )
    .replace(NOT_A_BOARD_RE, " ")
    .split(/[\s&]+/)
    .filter((w) => w !== "");
  const out: NamedBoard[] = [];
  for (const [i, noun] of words.entries()) {
    if (!NOUN_RE.test(noun)) continue;
    const kinds = new Set<string>();
    const kindRe = noun === "council" ? COUNCIL_KIND_RE : KIND_RE;
    let k = i - 1;
    for (; k >= 0 && (kindRe.test(words[k]!) || (words[k] === "and" && kinds.size > 0)); k--)
      if (words[k] !== "and") kinds.add(stem(words[k]!));
    const place = kinds.size === 0 && PLACE_RE.test(words[k] ?? "");
    // "Board of Zoning Appeals", "Council on Aging", "Trustees of the Public Library".
    let member = false;
    let trustees = false;
    if (/^(?:of|on|for)$/.test(words[i + 1] ?? "")) {
      for (const w of words.slice(i + 2, i + 6)) {
        if (NOUN_RE.test(w)) {
          member = /^(?:commissioners|selectmen|aldermen|supervisors|trustees)$/.test(w);
          trustees = w === "trustees";
          // "Orland Park Board of Trustees": the place, unless it is a "Park Board".
          if (
            member &&
            kinds.size === 1 &&
            kinds.has("park") &&
            k >= 0 &&
            !PLACE_RE.test(words[k]!)
          )
            kinds.clear();
          member &&= kinds.size === 0;
          break;
        }
        if (KIND_RE.test(w)) kinds.add(stem(w));
        else if (!/^(?:the|and|public)$/.test(w)) break;
      }
    }
    const governing = kinds.size === 0 && (place || member || /^(?:council|selectmen)$/.test(noun));
    out.push({ noun, kinds, governing, trustees });
  }
  return out;
}

/** A joint meeting's text: "Joint Council and Planning Commission", "City Council/Housing Authority". */
const JOINT_RE = new RegExp(`\\bjoint\\b|\\b(?:${NOUN})\\s*(?:/|&|\\band\\b)`, "i");
/** Kinds many boards share: they tell two boards apart only when nothing else does. */
const SHARED_KINDS = [stem("advisory"), stem("review")];

/** Whether a link text names a board that is not the heading's. */
function namesAnother(heading: string, linkText: string): boolean {
  const own = boardsIn(heading);
  const ownKinds = new Set(own.flatMap((b) => [...b.kinds]));
  const linked = boardsIn(linkText);
  const same = (b: NamedBoard) =>
    own.some(
      (o) =>
        sameNoun(o.noun, b.noun) &&
        o.kinds.size === b.kinds.size &&
        [...b.kinds].every((k) => o.kinds.has(k)),
    );
  if (JOINT_RE.test(linkText) && linked.some(same)) return false;
  const telling = (kinds: Set<string>) => {
    const own = [...kinds].filter((k) => !SHARED_KINDS.includes(k));
    return own.length > 0 ? own : [...kinds];
  };
  return linked.some((b) => {
    // A zoning board of appeals is no zoning and planning board, though both are about zoning.
    if (b.kinds.has("appeal") && !ownKinds.has("appeal") && !ownKinds.has("adjustment"))
      return true;
    if (b.kinds.size > 0) return !telling(b.kinds).some((k) => telling(ownKinds).includes(k));
    // A library's or a cemetery's own board is often a "Board of Trustees".
    if (ownKinds.size > 0)
      return b.governing && !(b.trustees && ["librar", "cemeter"].some((k) => ownKinds.has(k)));
    return own.length > 0 && !own.some((o) => sameNoun(o.noun, b.noun));
  });
}

/**
 * The board to show for a row, or null: the heading's name without page words, and none when the
 * heading lists documents or the row's own link text names another board ("Water and Sewer
 * Committee Meeting" under "City Council").
 */
export function publicPageBody(body: string | null, title: string | null): string | null {
  let name = (body ?? "").replace(/\s+/g, " ").trim();
  for (let next = name.replace(PAGE_LEAD_RE, ""); next !== name; ) {
    name = next;
    next = name.replace(PAGE_LEAD_RE, "");
  }
  if (name === "" || /^(?:archived|archives|approved)$/i.test(name) || DOCUMENT_WORD_RE.test(name))
    return null;
  return namesAnother(name, title ?? "") ? null : screenMeetingName(name);
}

/** The text of the row's link as the page shows it, on one line (screen-mode.ts decides on names). */
export function publicPageTitle(title: string | null): string | null {
  return screenPublicText((title ?? "").replace(/\s+/g, " ").trim()) || null;
}
