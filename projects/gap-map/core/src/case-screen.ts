// The class rule for agenda items that are cases about private people (Desk: privacy fix,
// 2026-12-23). The name rules (name-screen.ts) find a name by evidence that it is one, so they miss
// people with less common names. On a code enforcement, magistrate or tax appeal docket that is the
// wrong way round: every item is a case against or by someone, usually with a home address. So:
//
//   case      a case-hearing body, a section that is a case docket, or a title written as a case:
//             the title is withheld whole, whatever the name rules say. Only an exact procedural
//             title ("Approval of minutes", PROCEDURAL_TITLES) shows.
//   private   a resident's own comment ("Hear from a citizen ..."), or a seat on an opioid, addiction,
//             mental health or disability body: the seat itself tells something about the person's
//             health, so masking one name is not enough. Withheld whole.
//   applicant a body, section or title about one applicant, licensee, claimant, employee or animal
//             owner: withheld whole when the name rules mask anything in it, or when any
//             capitalized word is left that is not an ordinary word, place, street or business.
//
// When in doubt the title is withheld. The original stays in agenda_items.title, never published.
// The body half of the case rule is also written as SQL (caseBodySql) and applied on every read
// (publicTitleSql), so it holds for a row whose screen is old and for a meeting whose body changed.
import { ORDINARY_WORDS } from "./case-screen-words.js";

/** What a public surface shows in place of the title of a case about a private person. */
export const CASE_TITLE_WITHHELD = "[case title withheld]";
/** The same for a resident's comment and for a seat on a treatment or disability body. */
export const PRIVATE_TITLE_WITHHELD = "[title withheld: may name a private person]";

/** Meeting bodies (lower case, matched anywhere in the name) whose docket is cases. */
export const CASE_BODY_PATTERNS = [
  "code enforce",
  "codes enforce",
  "code complian",
  "enforcement hearing",
  "enforcement board",
  "enforcement appeal",
  "building enforcement",
  "magistrate",
  "special master",
  "hearing officer",
  "hearings officer",
  "hearing examiner",
  "hearings examiner",
  "hearing master",
  "hearing authority",
  "hearing board",
  "hearing panel",
  "hearings board",
  "hearings bureau",
  "administrative hearing",
  "administrative appeal",
  "administrative review",
  "administrative violation",
  "legislative hearing",
  "nuisance",
  "unsafe",
  "dangerous",
  "vicious",
  "substandard",
  "condemnation",
  "dog hearing",
  "building standards",
  "building and standards",
  "building & standards",
  "building board of",
  "building appeal",
  "building code",
  "construction board of",
  "construction code",
  "code board",
  "code appeal",
  "code of appeals",
  "code hearing",
  "code violation",
  "code review board",
  "demolition",
  "minimum housing",
  "housing court",
  "municipal court",
  "adjudicat",
  "show cause",
  "towing",
  "tow hearing",
  "blight",
  "property standards",
  "quasi-judicial",
  "hearing official",
  "board of revision",
  "tax review",
  "vacant property",
  "truancy",
  "civil infraction",
  "building hearing",
  "housing standards",
  "board of assessment",
  "parole board",
  "property maintenance",
  "housing appeal",
  "housing board of",
  "housing code",
  "ticket",
  "citation",
  "violation hearing",
  "equaliz",
  "board of review",
  "assessment appeal",
  "assessment review",
  "assessment board",
  "value adjust",
  "valuation protest",
  "property appeal",
  "tax appeal",
  "property tax board",
  "tax assessor",
  "board of assessors",
  "abatement of taxes",
  "abatement board",
  "abatement hearing",
  "grievance hearing",
  "rent stabilization appeal",
  "fair rent",
  "investigatory board",
] as const;

/**
 * Titles that show even on a case docket: exact, after procedural() folds case and trailing
 * punctuation. A closed list on purpose, "minutes of May 3" is withheld rather than guessed at.
 */
export const PROCEDURAL_TITLES: readonly string[] = [
  "additions or corrections to the agenda",
  "additions or deletions to agenda",
  "additions or deletions to the agenda",
  "adjourn",
  "adjourned",
  "adjournment",
  "administering the oath",
  "administration of oath",
  "adopt agenda",
  "adopt minutes",
  "adoption of agenda",
  "adoption of minutes",
  "adoption of the agenda",
  "agenda",
  "agenda approval",
  "agenda changes",
  "announcements",
  "approval of agenda",
  "approval of agenda & minutes",
  "approval of agenda and minutes",
  "approval of meeting minutes",
  "approval of minutes",
  "approval of minutes from previous meeting",
  "approval of previous minutes",
  "approval of the agenda",
  "approval of the minutes",
  "approve agenda",
  "approve minutes",
  "attorney comments",
  "board comments",
  "board member comments",
  "business meeting",
  "call meeting to order",
  "call the meeting to order",
  "call to order",
  "call to order and roll call",
  "chair comments",
  "citizen comments",
  "closing remarks",
  "comments from the public",
  "communications",
  "consent agenda",
  "consent calendar",
  "consideration of minutes",
  "continued matters",
  "correspondence",
  "declaration of quorum",
  "deletions to agenda",
  "determination of quorum",
  "disclosure of ex parte communications",
  "election of chair",
  "election of chair and vice chair",
  "election of officers",
  "election of vice chair",
  "establish quorum",
  "future agenda items",
  "future meeting dates",
  "general public comment",
  "introduction",
  "introductions",
  "invocation",
  "meeting called to order",
  "minutes",
  "minutes approval",
  "moment of silence",
  "motion to adjourn",
  "new business",
  "new cases",
  "new matters",
  "next meeting",
  "next meeting date",
  "none",
  "old business",
  "old cases",
  "opening comments",
  "opening remarks",
  "opening statement",
  "other business",
  "pledge",
  "pledge of allegiance",
  "pledge to the flag",
  "procedures",
  "public comment",
  "public comment period",
  "public comments",
  "public hearing",
  "public hearings",
  "public participation",
  "reading of the minutes",
  "regular agenda",
  "report by secretary",
  "reports",
  "reports by board members",
  "request approval of the agenda",
  "review of minutes",
  "roll call",
  "roll call and determination of quorum",
  "roll call and introductions",
  "scheduled oral communications",
  "special magistrate statement",
  "staff comments",
  "staff report",
  "staff reports",
  "staff updates",
  "swear in officers",
  "swearing in",
  "swearing in of officers",
  "swearing in of officers and witnesses",
  "swearing in of speakers",
  "swearing in of witnesses",
  "swearing in witnesses",
  "unfinished business",
  "unscheduled oral communications",
  "welcome",
  "welcome and introductions",
];
const PROCEDURAL = new Set(PROCEDURAL_TITLES);

/** The characters trimmed off a title's ends before PROCEDURAL_TITLES is matched (also in SQL). */
const TRIMMED = " .:;\t\r\n";

/** The same folding as proceduralSql: ends trimmed, ASCII lower case. */
function procedural(title: string): boolean {
  let a = 0;
  let b = title.length;
  while (a < b && TRIMMED.includes(title.charAt(a))) a++;
  while (b > a && TRIMMED.includes(title.charAt(b - 1))) b--;
  return PROCEDURAL.has(title.slice(a, b).replace(/[A-Z]/g, (c) => c.toLowerCase()));
}

export function isCaseBody(...names: (string | null | undefined)[]): boolean {
  return names.some((n) => {
    const s = (n ?? "").toLowerCase();
    return CASE_BODY_PATTERNS.some((p) => s.includes(p));
  });
}

const sqlText = (s: string): string => `'${s.replace(/'/g, "''")}'`;

/**
 * True for an agenda_items row (alias) of a case-hearing body: one primary-key read of meetings.
 * The terms are grouped because D1 refuses an expression tree deeper than 100, and one long OR
 * chain is as deep as it is long.
 */
export function caseBodySql(alias: string): string {
  const terms = CASE_BODY_PATTERNS.map((p) => `cb.body LIKE '%${p}%' OR cb.title LIKE '%${p}%'`);
  const groups: string[] = [];
  for (let i = 0; i < terms.length; i += 8) groups.push(`(${terms.slice(i, i + 8).join(" OR ")})`);
  return `EXISTS (SELECT 1 FROM meetings cb WHERE cb.id = ${alias}.meeting_id AND (${groups.join("\n         OR ")}))`;
}

/** True for a row whose title is on the procedural list, folded exactly as procedural(). */
export function proceduralSql(alias: string): string {
  return `lower(trim(${alias}.title, ' .:;' || char(9, 13, 10))) IN (${PROCEDURAL_TITLES.map(sqlText).join(", ")})`;
}

// ---------------------------------------------------------------- sections and title forms

/** A section heading that is a docket of cases against or by private people, on any board. */
const CASE_SECTION_RE = new RegExp(
  [
    String.raw`\b(?:code|parking|zoning|ordinance)\s+(?:enforcement|compliance|violations?)\b`,
    String.raw`\b(?:nuisances?|unsafe|dangerous|substandard|dilapidated|condemn\w*|weeds?|tall grass|high grass|junk\w*|blight\w*|vacant (?:buildings?|structures?|propert\w+))\b`,
    String.raw`\bproperty maintenance\b|\bshow cause\b|\b(?:tickets?|citations?)\b|\bmagistrate\b|\bexpunge\w*|\btruan\w+|\badjudicat\w+|\btowing\b`,
    String.raw`\b(?:abatements?|abatement orders?)\b`,
    String.raw`\blegislative hearing`,
    String.raw`\bcompliance (?:cases?|hearings?)|\b(?:non-?)?compliant cases?\b`,
    String.raw`\b(?:contested|repeat|code) cases\b`,
    String.raw`\blien (?:hearing|reduction|release|search)|\bintent to lien\b|\bfines? (?:hearing|reduction)`,
    String.raw`\b(?:claims? against|notices? of claims?|liability claims?|denial of claims?|tort claims?|claims - refer)\b`,
    String.raw`\b(?:tax|assessment|valuation) (?:appeals?|objections?|protests?)\b|\bvaluation objection|\bobjections? to (?:the )?(?:assess|valuation)`,
    String.raw`\b(?:dog|animal) (?:hearings?|appeals?|cases?)\b|\beuthan`,
    String.raw`\b(?:employee|personnel) (?:hearings?|appeals?|discipline|grievances?)\b`,
    String.raw`\b(?:operator'?s?|bartender'?s?|taxi\w*|chauffeur'?s?) licen[sc]es?\b`,
    String.raw`\bremove names?\b|\bdisability (?:retirement|pension)`,
  ].join("|"),
  "i",
);

/** Wording or a layout that makes a title a case about a private person, on any board. */
const CASE_TITLE_RES: readonly RegExp[] = [
  // "Respondent: ...", "Violator: ...", "Owner's Name: ..."
  /\b(?:respondents?|violators?|defendants?|claimants?|complainants?|owner['’]s name|taxpayers?|decedent)(?:\(s\))?\s*(?:name\s*)?[:#]/i,
  // A code case: a case number with a violation, a fine, a lien or an inspector.
  /\bcase\s*(?:no\.?|number|#|:)?\s*[A-Z]*-?\d[^]{0,160}\b(?:violations?|fines?|liens?|inspector|code officer|nuisance|non-?compliance|grass|weeds?|junk|blight|debris|trash|overgrown)\b/i,
  /\b(?:code|zoning) (?:enforcement )?(?:case|violation)s?\s*(?:no\.?|number|#|:|\d)/i,
  // "CE26-00192: Roe, 12 Elm St", "26-104 CX 526 E Elm Ave (7-0488) Roe": a case number, then an
  // address and a name in either order.
  /^\W*(?:case\W*)?(?:no\.?\W*|#\W*)?(?:\d{2,4}[-# ])?(?:CE|CEB|COD|CODE|ENV|NUI|VIO|HI|CX|NW|VH|BI|SM)[-# ]?\d{2,}[-\d]*\b/i,
  // "OBJ: 1176 ~ PARCEL ... ~ OWNER", "BOE No. 12", "A2024-00449 Roe / APN 189-..."
  /\b(?:OBJ|BOE No\.?)\s*:?\s*\d|\bA\d{4}-\d{4,}\b[^]{0,80}\bAPN\b|\btax key\b|\bpetition no\.? \d+-\d+[^]{0,60}\bowner/i,
  // Animals.
  /\b(?:nuisance|dangerous|vicious|aggressive|potentially dangerous)\s+(?:dog|animal)s?\b[^]{0,40}\b(?:hearing|appeal|case|declar|determin|owned|named)/i,
  /\b(?:hearing|appeal)\b[^]{0,80}\b(?:dog|animal)s?\s+(?:named|owned|known as)\b|\border of euthan|\bdog bite/i,
  // Vehicle plates.
  /\b(?:licen[sc]e (?:plate|tag)|plate|tag)\s*(?:no\.?|number|#|:)+\s*[A-Z0-9-]*\d/i,
];

/** Bodies whose items are mostly about one applicant, licensee, employee or member. */
const APPLICANT_BODY_RE =
  /\bzoning (?:board|hearing|appeals|adjust\w*|administrator|commission)|\bboard of (?:zoning|adjust\w*|appeals?|variance)|\badjustments?\b|\bappeals?\b|\bvariances?\b|licens|civil service|\bpersonnel\b|\bmerit\b|\bclaims\b|\banimal (?:control|services|matters)|\bdog\b|\bretirement\b|\bpension\b|\bdisability board\b|\bveterans service|\brent\b|\badministrative permit|\bfire and police\b|\bethics\b|\bsite plan\b|\b(?:design|architectural|landmarks?|historic\w*)\b/i;

/** Sections about one applicant, licensee, claimant, employee or debtor. */
const APPLICANT_SECTION_RE =
  /\b(?:cases?|variances?|appeals?|licen[sc]es?|licensing|permits?|applications?|petitions?|claims?|personnel|hir(?:e|es|ing)|resignations?|retirements?|terminations?|promotions?|settlements?|litigation|foreclosures?|liens?|tax (?:deeds?|refunds?|sales?)|refunds?|hardships?|exemptions?|quasi-?judicial|conditional uses?|special uses?|special exceptions?|animal control|encroachments?|demolitions?)\b/i;

/** Titles about one applicant, licensee, claimant, employee or debtor. */
const APPLICANT_TITLE_RES: readonly RegExp[] = [
  /\b(?:variances?|setbacks?|special (?:use|exception|permit)|conditional use|home occupation|short[- ]term rental|accessory dwelling|encroach(?:ments?|ing)?|fence|driveway|certificate of appropriateness|residence)\b/i,
  /\b(?:appeals?\s+(?:of|by|from|filed)|appealing|(?:applicants?|petitioners?|owners?|agent|appellants?)(?:\(s\))?\s*(?:name)?\s*:|appellants?|filed by|on behalf of)/i,
  /\b(?:operator|bartender|liquor|alcohol|beer|wine|tavern|taxi\w*|vendor|peddler|solicitor|massage|kennel|contractor|chauffeur|home daycare)['’]?s?\s+(?:licen[sc]es?|permits?)\b/i,
  /\b(?:claims?\s+(?:of|by|from|against|for|filed|submitted|no)|claimants?|settlements?\s+(?:of|with|agreement with|for|in|between)|workers?['’]?\s+comp\w*|lawsuit|vs?\.|versus|notice of claim)(?=\W|$)/i,
  /\b(?:hir(?:e|ing)|resignations?|resign|retirements? of|promot(?:e|ions?)\b(?! of (?:the|tourism))|leaves? of absence|suspension of|suspend|payroll|step increase|probationary|reclassify|rate of pay|per hour|disability retirement|terminat\w+ (?:of )?(?:employ\w*|the employment))\b/i,
  /\b(?:tax refunds?|tax deeds?|tax sales?|tax appeals?|foreclos\w*|quit\s*-?claim|(?:release|satisfaction|reduction|waiver|forgiveness) of (?:\w+ ){0,3}(?:liens?|fines?|assessments?)|lien (?:release|agreement|reduction)|erroneous assessment|indigent|burial|cemetery (?:lot|deed|plot)s?)\b/i,
  // A numbered case of any kind: "Case No. 26-12 - Roe, 12 Elm St".
  /\bcase\s*(?:no\.?|number|#|:)*\s*[A-Z]{0,5}-?\d/i,
  // One property's upkeep.
  /\b(?:abate(?:ment)?|demolish|demolition|raze|condemn\w*|blight\w*|weeds?|(?:tall|high|overgrown) grass|junk(?:ed)? (?:vehicles?|cars?)|unsafe|dangerous|dilapidated|nuisance|show cause|citation)\b/i,
  // People who only applied for a board seat, and an appointee's home address.
  /\bapplicants? (?:to|for) (?:fill|the|service|serve|appointment)\b|\b(?:applications?|interviews?) for (?:service|appointment|(?:the )?(?:\w+ ){0,4}(?:board|commission|committee|council))\b/i,
  /^(?=[^]*\b(?:applicants?|candidates?|interview(?:s|ing)?)\b)(?=[^]*\b(?:appoint\w*|vacan\w+|seats?|to serve|slate)\b)(?=[^]*\b(?:board|commission|committee|council|authority)s?\b)/i,
  /\bappoint[^;]{0,120},\s*\d{2,6} [A-Z][^;]{0,80}\b\d{5}\b/i,
  // Liens and land-use files: "a municipal lien on ... owned by Roe Jane", "File Number: Roe Jane".
  /\bowned by\b|\bliens?\b|\bassessor['’]?s parcel n|\bproject planner\s*:/i,
  /\b(?:dogs?|cats?|animals?|chickens?|hens|horses?|livestock|kennels?|beekeep\w*)\b[^]{0,120}\b(?:permits?|licen[sc]es?|requests?|owners?|hearing|variance|residence|exemption)\b/i,
];

// ---------------------------------------------------------------- residents and health seats

/** What a body is about when a seat on it can tell of one's health, housing or justice history. */
const HEALTH_TOPIC = String.raw`(?:opioid|alcoholism|drug (?:use|abuse|misuse)|substance (?:use|abuse|misuse)|addiction|overdose|harm reduction|(?:mental|behaviou?ral|brain) (?:health|illness|wellness|healthcare|organization)|mental hygiene|disabilit(?:y|ies)|disabled|accessibility|accessible community|special needs|autis\w+|drug[- ]free|homeless\w*|unhoused|continuum of care|re-?entry|incarcerat\w+|justice[- ]involved|returning citizens|hiv|aids\b|suicide|drug (?:and|&) alcohol|alcohol (?:and|&|or) (?:other )?drug|(?:drug|alcohol|treatment|recovery) (?:advisory|court|board|committee|council|task))`;
const SEAT_BODY = String.raw`(?:board|committee|commission|council|task force|coalition|alliance|communities|consortium|authority|panel|group|collaborative|advisory|seats?)`;
const SEAT_ACT = String.raw`(?:(?:re-?)?appoint(?!ing authority)\w*|(?:re-?)?nominat\w*|applicants?|candidates?|interview\w*|resign\w*|remov(?:e|al|ing)|vacanc\w+|vacant|seats?|members?|(?:re-?)?elect(?:ion)?)`;
const LIVED_RE =
  /\blived[- ]experience\b|\bprimary consumer\b|\bformerly (?:homeless|unhoused|incarcerated)\b|\bin recovery\b|\b(?:consumer|peer|patient|family member) (?:seat|member|representative|position)\b|\bcmh board\b|\bconsumer(?: #| \d|-(?:primary|secondary))/i;
const HEALTH_BODY_RE = new RegExp(
  `${HEALTH_TOPIC}[^.;]{0,60}\\b${SEAT_BODY}\\b|\\b${SEAT_BODY}\\b[^.;]{0,30}\\b(?:on|for|of|with)\\b[^.;]{0,30}${HEALTH_TOPIC}`,
  "i",
);
const SEAT_ACT_RE = new RegExp(`\\b${SEAT_ACT}\\b`, "i");
/** Acts on a seat that name its holder; "members" alone is any mention of a board. */
const APPOINT_RE =
  /\b(?:(?:re-?)?appoint(?:s|ed|ing|ments?|ees?)?|(?:re-?)?nominat\w*|confirm(?:s|ed|ing|ation)?|ratif\w+|swear\w*|sworn|to serve|designat\w+|applicants?|candidates?|interviews?|resign\w*|remov(?:e|al|ing)\b[^.;]{0,60}\b(?:from|as|member)|vacanc\w+|vacant|(?:un)?expired term|terms? (?:expiring|ending|to expire|of)|\d[- ]years? terms?|members? of the|seats?)\b(?! authority)/i;
/** A health board of any kind: its members are officials, so only a possible name withholds. */
const ANY_HEALTH_BOARD_RE =
  /\bhealth\b[^.;]{0,40}\b(?:board|committee|commission|council)\b|\b(?:board|commission|council) (?:of|on)\b[^.;]{0,20}\bhealth\b/i;

/** Business such a body brings, not a seat on it: "funding recommended by the opioid committee". */
const MONEY_RE =
  /\$|\b(?:grants?|funding|funds?|contracts?|agreements?|budgets?|appropriat\w*|reports?|proclamation|recommendations?)\b/i;

const RESIDENT = String.raw`(?:citizens?|residents?|members? of the public|(?:group )?representatives?|constituents?|taxpayers?)`;
/** An item that is one resident speaking or writing. */
const RESIDENT_TITLE_RE = new RegExp(
  [
    String.raw`\bhear from (?:an? |the )?(?:\w+ ){0,2}${RESIDENT}\b`,
    String.raw`^\W*(?:\w{1,4}[.)]\s*)?(?:letters?|e-?mails?|comments?|statements?|correspondence|requests? to (?:speak|address)[^.;]{0,30}|remarks) (?:received )?(?:from|by) (?:an? |the )?(?:area |local )?${RESIDENT}\b(?!\W*$)`,
  ].join("|"),
  "i",
);
const COMMENT_HEAD = String.raw`(?:public|citizens?|audience|visitors?|residents?|community|open)['’]?s?['’]? (?:comments?|forum|input|participation|presentations?|speakers?|speaking|communications?|concerns?|remarks|requests?|appearances?|to be heard)`;
/** A section whose items are residents speaking, and not "New business (public comment taken)". */
const COMMENT_SECTION_RE = new RegExp(
  String.raw`^\W*(?:\w{1,5}[.)]\s+)*(?:\d{1,2}[:.]\d\d\s*(?:[ap]\.?m\.?)?\W*)?(?:(?:scheduled|unscheduled|registered|general|non-?agenda|comments? (?:from|by)(?: the)?)\s+)*(?:${COMMENT_HEAD}|(?:public|citizens|audience|visitors|guests?)\W*$|oral communications?|(?:requests?|sign(?:ed)? up) to (?:speak|address)|delegations?\b|(?:guest )?speakers?\b|privilege of the floor|(?:persons?|people|anyone|those) (?:wishing|requesting|desiring|registered) to|(?:petitions|communications)\b[^.;]{0,60}\bpublic (?:comment|input))|\b(?:welcome|correspondence|announcements)\W+(?:(?:and|&)\W+)?public comments?\b|\bhear(?:ing)? (?:of|from) (?:the )?(?:citizens|visitors|audience)|\b(?:citizens|visitors|persons) to be heard`,
  "i",
);
/** "Public comment - Roe, 12 Elm St": a name may follow the heading, or a letter's "from". */
const COMMENT_TITLE_RE = new RegExp(
  String.raw`^\W*(?:\w{1,4}[.)]\s*)?(?:${COMMENT_HEAD}\b|(?:letters?|e-?mails?|comments?|correspondence|requests? to (?:speak|address)[^.;]{0,30}|remarks|statements?) (?:received )?(?:from|by)\b|requests? to (?:speak|address)\b|resident\b)|\bhear from\b|\bto (?:address|speak (?:to|before)) (?:the )?(?:\w+ )?(?:council|board|commission|committee)\b`,
  "i",
);

/** Marks a title that names someone already: a mask the name rules left. */
const NAMED_RE = /\[(?:name|contact) withheld\]/;

/** A resident's own comment, or a seat whose holder's health it may tell. */
function isPrivateItem(title: string, ctx: TitleContext): boolean {
  if (RESIDENT_TITLE_RE.test(title)) return true;
  // "Advertise one vacancy on the opioid committee" names nobody and may show.
  if (
    /\b(?:vacan\w+|advertis\w+|re-?post\w*|openings?)\b/i.test(title) &&
    !NAMED_RE.test(title) &&
    !possiblePerson(title, ctx)
  )
    return false;
  if (LIVED_RE.test(title) && SEAT_ACT_RE.test(title)) return true;
  if (!APPOINT_RE.test(`${title} ; ${ctx.section ?? ""}`)) return false;
  return HEALTH_BODY_RE.test(
    `${title} ; ${ctx.section ?? ""} ; ${ctx.body ?? ""} ; ${ctx.meetingTitle ?? ""}`,
  );
}

export type TitleClass = "case" | "private" | "applicant" | "other";

export interface TitleContext {
  /** meetings.body and meetings.title of the item's meeting. */
  body?: string | null | undefined;
  meetingTitle?: string | null | undefined;
  section?: string | null | undefined;
  /** The government's own name: its words are places, not people. */
  government?: string | null | undefined;
}

export function titleClass(title: string, ctx: TitleContext): TitleClass {
  if (isCaseBody(ctx.body, ctx.meetingTitle)) return "case";
  const section = ctx.section ?? "";
  if (CASE_SECTION_RE.test(section) || CASE_TITLE_RES.some((re) => re.test(title))) return "case";
  if (isPrivateItem(title, ctx)) return "private";
  if (
    COMMENT_SECTION_RE.test(section) ||
    COMMENT_TITLE_RE.test(title) ||
    (ANY_HEALTH_BOARD_RE.test(title) && APPOINT_RE.test(`${title} ; ${section}`)) ||
    HEALTH_BODY_RE.test(`${section} ; ${ctx.body ?? ""} ; ${ctx.meetingTitle ?? ""}`) ||
    (HEALTH_BODY_RE.test(title) && !MONEY_RE.test(title)) ||
    APPLICANT_BODY_RE.test(`${ctx.body ?? ""} ; ${ctx.meetingTitle ?? ""}`) ||
    APPLICANT_SECTION_RE.test(section) ||
    APPLICANT_TITLE_RES.some((re) => re.test(title))
  )
    return "applicant";
  return "other";
}

// ---------------------------------------------------------------- the strict name check

/** Civic, place and time words our titles rarely write in lower case. */
const CIVIC_WORDS = new Set(
  `ave avenue blvd boulevard hwy pkwy ln dr rd ct pl cir ter sq st nw ne sw se us usa llc inc corp ltd
  january february march april may june july august september october november december jan feb mar apr
  jun jul aug sep sept oct nov dec monday tuesday wednesday thursday friday saturday sunday
  north south east west northeast northwest southeast southwest northern southern eastern western
  alabama alaska arizona arkansas california colorado connecticut delaware florida georgia hawaii idaho
  illinois indiana iowa kansas kentucky louisiana maine maryland massachusetts michigan minnesota
  mississippi missouri montana nebraska nevada hampshire jersey mexico york carolina dakota ohio
  oklahoma oregon pennsylvania rhode tennessee texas utah vermont virginia washington wisconsin wyoming
  american america united states federal bureau senate congress governor constable alderman aldermen
  aldermanic selectmen councilmember councilmembers councilor commissioner sheriff's treasurer coroner
  comptroller chairman chairperson vice tem pro resolution ordinance variance rezoning rezone annexation
  subdivision plat preliminary certificate appropriateness bza zba cup sup var pud ada adu ceqa cdbg fema
  hud epa dot doj aia hvac gis it hr rfp rfq moa mou cip tif capex fy phase ward precinct dept lot blk
  block unit apt suite ste parcel apn pin folio section sec chapter article exhibit item no nos page
  agenda minutes quorum adjourn adjournment invocation pledge allegiance flag oath consent calendar
  fema dhhs arpa njdep ncdot txdot ada swppp usda fdot mdot odot noaa epcra lihtc sfha ldc
  non lived steering homelessness exempt nonexempt sergeant lieutenant captain corporal firefighter firefighters paramedic paramedics
  patrol deputy detective inspector technician coordinator specialist supervisor engineer planner
  clerk clerical accountant analyst custodian mechanic operator foreman superintendent librarian
  homestead cemetery christmas thanksgiving easter memorial veterans juneteenth independence halloween`
    .split(/\s+/)
    .filter(Boolean),
);

/** Words that end a street's name and hardly anything else. */
const STREET_SURE =
  "(?:street|st|avenue|ave|av|road|rd|drive|dr|lane|ln|boulevard|blvd|highway|hwy|parkway|pkwy|turnpike)";
/** Words that end a street's name after a house number. */
const STREET_SUFFIX = `(?:${STREET_SURE}|way|court|ct|place|pl|circle|cir|terrace|ter|trail|trl|square|sq|loop|row|run|path|pike|crossing|cove|cv|point|alley|plaza|bend|pass|ridge)`;
/** Words that end a place's name, read as one only after "at", "near", ... */
const PLACE_SUFFIX = `(?:${STREET_SUFFIX}|creek|river|lake|park|bridge|subdivision|addition|estates|heights|hills|acres|village|township|county|city|town|school|elementary|airport)`;
/** A word of a street's name: letters, or an ordinal ("29th"). A bare number is a house number. */
const WORD = String.raw`(?:\p{L}[\p{L}\d'’.-]*|\d+(?:st|nd|rd|th))`;
/**
 * "102 N. Elm Hollow Road", "at Elm Hollow Park", "Hollow Road": a place's own words are not a
 * person's. With neither a number nor "at", one word only, so a name before it is still seen.
 */
const STREET_RE = new RegExp(
  String.raw`(?:\b\d[\d-]*\s*[A-Z]?\s+(?:[NSEW]{1,2}\.?\s+)?(?:${WORD}\s+){1,3}?${STREET_SUFFIX}|\b(?:at|on|along|near|off)\s+(?:the\s+)?(?:${WORD}\s+){1,2}?${PLACE_SUFFIX}|\b${WORD}\s+${STREET_SURE})\b\.?`,
  "giu",
);
/** A run of capitalized words that ends in a business or institution word. */
const ORG_WORD =
  "(?:L\\.?L\\.?C|Inc|Incorporated|Corp|Corporation|Company|Co|Ltd|L\\.?P|LLP|PLLC|P\\.?C|Church|Ministries|Foundation|Association|University|College|Hospital|Bank|Properties|Holdings|Partners|Associates|Group|Enterprises|Investments|Builders|Homes|Developers|Construction|Contractors|Contracting|Engineering|Consulting|Consultants|Solutions|Systems|Industries|Restaurant|Grill|Pub|Tavern|Cafe|Pizza|Hotel|Inn|Club|Legion|Museum|Society|League|Trucking|Electric|Plumbing|Roofing|Landscaping|Realty|Apartments|Condominiums?|Airlines|Energy|Technologies|Software)";
const ORG_RE = new RegExp(
  String.raw`(?:(?:\p{Lu}|\d)[\p{L}\d'’.&-]*(?:\s+|\s*&\s*|,\s+(?=(?:L\.?L\.?C|Inc|Ltd|Corp)\b))(?:(?:and|of|the|for)\s+)?){1,4}${ORG_WORD}\b\.?`,
  "gu",
);
/** A trade name, up to the word that introduces its owner. */
const DBA_RE =
  /\b(?:d\/?b\/?a|doing business as)\b(?:(?!\b(?:owners?|agents?|managers?|members?|applicants?|licensees?|by|c\/o)\b)[^,;•|()])*/gi;

/** Capitalized words of a government's name, lower case ("Town of Elm Hollow" -> elm, hollow). */
function placeWords(name: string | null | undefined): Set<string> {
  return new Set((name ?? "").toLowerCase().match(/\p{L}{2,}/gu) ?? []);
}

/**
 * Whether anything in the title could be a person's name: a capitalized word that is not an
 * ordinary word, street, business or the government's own place. Fails closed: an unknown place
 * or product counts too, which costs a withheld title, never a name.
 */
export function possiblePerson(title: string, ctx: Pick<TitleContext, "government"> = {}): boolean {
  const places = placeWords(ctx.government);
  const text = title.replace(DBA_RE, " ").replace(ORG_RE, " ; ").replace(STREET_RE, " ; ");
  const shouting = !/\p{Ll}{3}/u.test(text);
  // A title typed without capitals gives no hint, so every word of it counts.
  const words = /\p{Lu}/u.test(title)
    ? /(?<![\p{L}\d-])\p{Lu}[\p{L}'’]+/gu
    : /(?<![\p{L}\d-])\p{L}[\p{L}'’]+/gu;
  for (const m of text.matchAll(words)) {
    const w = m[0].replace(/['’]s?$/i, "");
    // Two capitals (a state, a zone), or an acronym in a mixed-case title ("PUD").
    if (w === w.toUpperCase() && (w.length <= 2 || (!shouting && w.length === 3))) continue;
    const l = w.toLowerCase();
    if (!ORDINARY_WORDS.has(l) && !CIVIC_WORDS.has(l) && !places.has(l)) return true;
  }
  return false;
}

/**
 * The class rule for one title. `nameFound` says the name rules masked something in it. Returns
 * the class that withholds the title, or null when the name rules' result stands.
 */
export function withheldAs(
  title: string,
  ctx: TitleContext,
  nameFound: boolean,
): Exclude<TitleClass, "other"> | null {
  if (procedural(title)) return null;
  const cls = titleClass(title, ctx);
  if (cls === "case" || cls === "private") return cls;
  if (cls === "applicant" && (nameFound || possiblePerson(title, ctx))) return "applicant";
  return null;
}

/** A house number and street. */
const HOUSE_RE = new RegExp(String.raw`\b\d+\s+(?:${WORD}\s+){1,3}?${STREET_SUFFIX}\b`, "iu");

/** Words that make what comes before a docket's own words a place or a board, not a party. */
const DOCKET_HEAD_RE =
  /\b(?:city|county|town|township|village|borough|district|state|board|commission|committee|council|authority|department|division|office|court)\b/i;
const BOARD_WORD_RE =
  /\b(?:board|commission|committee|council|authority|department|division|office|appeals|adjustments?|administrator)\b/g;
const CONNECTOR_RE = /^(?:for|of|re|regarding|with|against|in|on|vs?\.?|c\/o)$/i;

/** One part of a docket's name, cut down to the docket's own words where the rest may be a party. */
function docketPart(part: string): string {
  const l = part.toLowerCase();
  const hits: (readonly [number, number])[] = CASE_BODY_PATTERNS.map(
    (k) => [l.indexOf(k), k.length] as const,
  ).filter(([at]) => at >= 0);
  // An applicant board has no docket words: its name ends at its last board word.
  const board = hits.length === 0 ? [...l.matchAll(BOARD_WORD_RE)].pop() : undefined;
  if (board) hits.push([0, board.index + board[0].length]);
  if (hits.length === 0) return part;
  let start = Math.min(...hits.map(([at]) => at));
  while (start > 0 && !/\s/.test(part.charAt(start - 1))) start--;
  let end = Math.max(...hits.map(([at, n]) => at + n));
  while (end < part.length && !/\s/.test(part.charAt(end))) end++;
  const head = part.slice(0, start);
  if (HOUSE_RE.test(head) || (possiblePerson(head) && !DOCKET_HEAD_RE.test(part))) {
    // Keep nothing before the docket's words.
  } else start = 0;
  const tail = part.slice(end);
  if (HOUSE_RE.test(tail) || possiblePerson(tail)) {
    // Keep the ordinary words that follow ("Hearing"), up to a connector or a possible name.
    for (const m of tail.matchAll(/\s+(\S+)/g)) {
      const word = m[1] ?? "";
      if (CONNECTOR_RE.test(word) || /\d/.test(word) || possiblePerson(word)) break;
      end += m[0].length;
    }
  } else end = part.length;
  return part.slice(start, end).trim();
}

/** Whether a meeting is about one party at a time: a case docket, or a board that hears applicants. */
export function isPartyMeeting(...names: (string | null | undefined)[]): boolean {
  return (
    isCaseBody(...names) ||
    names.some((n) => APPLICANT_BODY_RE.test(n ?? "") || HEALTH_BODY_RE.test(n ?? ""))
  );
}

/**
 * What such a meeting's body or title may show. It can carry the case ("Magistrate Hearing - Roe,
 * 12 Elm St"), so a part (split at a dash, comma, colon) that may name a party is dropped, and so
 * is anything around the docket's own words that may. Null when nothing is left.
 */
export function partyMeetingName(text: string): string | null {
  const parts = text
    .split(/\s+[-–—]\s+|[,;:|(]/)
    .map((p) => p.trim())
    .filter(Boolean);
  const kept = parts
    .filter(
      (p) =>
        isCaseBody(p) ||
        (!HOUSE_RE.test(p) &&
          (!possiblePerson(p) || (isPartyMeeting(p) && DOCKET_HEAD_RE.test(p)))),
    )
    .map(docketPart);
  if (kept.join("|") === parts.join("|")) return text;
  return kept.join(" - ") || null;
}
