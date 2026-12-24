// Private-name screen for agenda item titles (Desk task odw-build-name-screen).
//
// Titles are copied from the platforms as published and can name private individuals (an
// appellant, a claimant, a variance applicant, someone honored). This module finds a likely
// personal name by rules and masks it, so a published title reads "Appeal of [name withheld]".
// The original title stays in agenda_items.title (never published) and in the stored raw source
// (.claude/rules/sources.md); every public surface reads the title through publicTextSql.
//
// Rules, not a model: a name span is a run of capitalized words none of which is a known civic,
// place or business word. A span is masked only with evidence that it is a person: a context
// phrase right before it ("Appeal of", "Applicant:", "in memory of", "Mr."), a role right after
// it ("(Owner)"), a common given name, or a middle initial. Officials (the names a government's
// roll calls and rosters carry) and names right behind an official title are not private.
// It errs toward masking where the evidence is thin; the benchmark in docs/benchmarks reports
// how often that is wrong in each direction.
//
// Only the name is masked, with contacts and a home address beside it: no title is withheld whole.
// All of it runs only when SCREEN_MODE is "names" (screen-mode.ts); "full" shows text as published.
import { SCREEN_MODE } from "./screen-mode.js";
import { isKnownWord } from "./fact-finder.js";
import { TITLE_UNDER_REVIEW } from "./public-title.js";

export const NAME_MASK = "[name withheld]";
export const CONTACT_MASK = "[contact withheld]";
export const PLATE_MASK = "[plate withheld]";
export const ADDRESS_MASK = "[address withheld]";

/** Every mask of ours that "full" text must not hold, and the one retired before "full" existed. */
const OWN_MASKS = [
  NAME_MASK,
  CONTACT_MASK,
  PLATE_MASK,
  ADDRESS_MASK,
  TITLE_UNDER_REVIEW,
  "[case title withheld]",
];

/**
 * Refuses rows of a public file that hold one of our own masks while text is shown as published:
 * hiding text there would be a mistake. A name removed on request has its own mask and passes.
 * `idColumn` names the row in the error, which never quotes the text.
 */
export function refuseOwnMasks(
  table: string,
  idColumn: string,
  rows: readonly Readonly<Record<string, unknown>>[],
): void {
  if (SCREEN_MODE !== "full") return;
  const held = rows.filter((r) =>
    Object.values(r).some((v) => typeof v === "string" && OWN_MASKS.some((m) => v.includes(m))),
  );
  if (held.length === 0) return;
  const ids = held.slice(0, 5).map((r) => String(r[idColumn]));
  throw new Error(
    `${table}: ${held.length} rows hold one of our own masks though text is shown as published (${idColumn} ${ids.join(", ")})`,
  );
}

export const NAME_SCREEN_REASONS = [
  "context", // a phrase right before the name ("Appeal of", "Applicant:")
  "role_after", // a role right after it ("Jane Roe, Owner")
  "honorific", // Mr. / Ms. / Dr.
  "first_name", // a common given name starts the span
  "initial", // a middle or first initial ("John Q. Smith", "J. Smith")
  "surname_first", // "ROE, JANE:" respondent form
  "paired_first", // "John and Jane Roe": the first name left of "and"
  "payroll", // a personnel line: "Add Jane Roe to the payroll as ..."
  "label", // a name used as the item's label: "Variance/Roe", "Roe, J - Special Use Permit"
  "et_al", // "Roe Jane ET AL": a party named in a land record
] as const;
export type NameScreenReason = (typeof NAME_SCREEN_REASONS)[number];

export interface NameScreenResult {
  flagged: boolean;
  /** The title as published: the input when nothing is flagged, else with each name masked. */
  masked: string;
  reasons: NameScreenReason[];
  /** How many name spans were masked. */
  spans: number;
}

// ---------------------------------------------------------------- word lists

/** Given names with no other common meaning in an agenda. */
const FIRST_NAMES = new Set(
  `james john robert michael william david richard joseph thomas charles christopher daniel matthew
  anthony donald steven paul andrew joshua kenneth kevin brian george timothy ronald edward jason
  jeffrey ryan jacob gary nicholas eric jonathan stephen larry justin scott brandon benjamin samuel
  gregory alexander patrick frank raymond jack dennis jerry tyler aaron jose adam nathan henry
  douglas zachary peter kyle walter ethan jeremy harold keith christian roger noah gerald carl
  terry sean arthur austin lawrence jesse dylan bryan joe jordan billy bruce albert willie gabriel
  logan alan juan wayne roy ralph randy eugene vincent russell elijah louis bobby philip johnny
  mary patricia jennifer linda elizabeth barbara susan jessica sarah karen lisa nancy betty margaret
  sandra ashley kimberly emily donna michelle carol amanda dorothy melissa deborah stephanie
  rebecca sharon laura cynthia kathleen amy angela shirley anna brenda pamela emma nicole helen
  samantha katherine christine debra rachel carolyn janet catherine maria heather diane ruth julie
  olivia joyce virginia victoria kelly lauren christina joan evelyn judith megan andrea cheryl
  hannah jacqueline martha gloria teresa ann sara madison frances kathryn janice jean abigail
  alice judy sophia grace denise amber doris marilyn danielle beverly isabella theresa diana
  natalie brittany charlotte marie kayla alexis lori maddie jane jim bob mike tom dave steve chris
  matt tony dan nick ben sam alex kate katie liz beth jen jenny sue susie tim tammy tina todd
  travis trevor vicki wendy yvonne zoe carlos miguel jorge luis jesus ricardo roberto manuel
  fernando eduardo javier raul sergio pedro rosa carmen lucia elena marta ana sofia dolores
  melanie regan gina michele colleen tracy tara tanya sheila shelly renee robin ronda rhonda rita ramona penny pauline paula patty nora nina naomi monica molly misty maureen marcia lynn leslie leah laurie kristin krista kim kerry karla joanne jodi jill jenna jamie ingrid holly heidi gwen gail erin erica ellen eileen dawn darlene crystal connie claire candice brandy bonnie barb ava arlene angie alicia adrian andre antonio bradley caleb cameron cody colin connor craig curtis dustin dwight earl edgar elmer felix floyd gene glenn gordon greg harvey herbert howard ian ivan jared jeff jesse jim joel jon kirk lance lonnie lyle marvin melvin neil norman oscar owen perry phil randall reed rex rick rodney ross rusty seth shane shawn stanley stuart terrence tod tyrone vernon victor warren wesley mohammed ahmed ali omar wei li ming yuki hiroshi kenji priya raj amit sanjay rahul deepak
  aaliyah abdul abdullah adolph agnieszka ahmad aida aisha alberto alejandra alejandro aleksandr
  alfonso alfredo aliyah allie alma alonso alvin amalia amir amira andrei andres angelica angelina
  anil anita anjali ankit antoinette anton araceli archie arjun armando arnulfo arturo arun asha
  ashlee ashleigh ashok aubrey ayesha barney beatriz belinda benito bernadette bernardo bernice
  bertha bessie bethany beulah bilal blanca blanche boris brandi brenna brianna brianne britney
  brittney caitlin camille candace cara carissa cassandra cassie catalina cecil cecilia cesar chad
  christa christi christie clarence claudia clifford clint clyde colby consuelo cory courtney
  cristian cristina cristobal cristy damian danelle daniela darius darnell darrell darren darryl
  darryn daryl deandre dedrick deepa deidre delbert delfina delores demetrius derrick deshawn
  desiree diego dinesh dmitri dominic dominique doreen dwayne ebony edgardo edith edna edwin
  efrain elbert eleanor elise eliseo eloise elsie elvira emilio enrique ericka erik erika erma
  ernest ernestine ernesto ervin esmeralda esperanza esteban estela estelle esther ethel eugenio
  eunice eva evan fabian farhan fatima fatimah federico felicia felipe fidel francine francisca
  francisco francois freda frederick fredrick gabriela garry gaurav genevieve geraldine gerardo
  gertrude gilbert gilberto giovanni giuseppe gladys glenda graciela gretchen guadalupe guillermo
  gustavo gwendolyn habib hamid hamza harish harriet hassan hattie hector henrietta heriberto
  hernan hilda hiren horace hortencia hugo humberto hussein ibrahim ignacio igor imran irene irina
  irma irvin isabel ishaan ismael jacques jaime jamal jamar jamila janelle janine jaroslaw jarrod
  jasmine jayden jeanette jeanne jeannette jerald jerome jignesh joanna joaquin jocelyn jodie
  joelle josefina josephine josh juana juanita julieta julio kaitlyn kamal kamran kara kari karim
  kasey katarzyna katina katrina keisha kelli kellie kendra kermit kerri khalid khalil kiersten
  kira kiran kirsten kishore krishna kristal kristen kristi kristie kristina kristine kristy
  krzysztof kurtis lakeisha lakshmi lashonda latasha latisha latonya latoya lavada lavern laverne
  lazaro leann leanne leila lena leona leonardo leroy leticia lillie lindsay lindsey lois lorena
  lorenzo loretta lorraine louella louise lourdes lucas lucille ludmila luella luigi lupe lynette
  mabel mable mackenzie magdalena mahmoud majid malgorzata mallory manish manoj manuela marcela
  marcella marcelo marcos margarita maribel maricela mario marisa marisol marissa marjorie marlene
  marlon marsha maryam mateo mauricio maximo maxine meagan meghan mehmet melinda mia mikhail
  mildred mindy minnie miriam mitesh mohamed mohammad moises mollie monique muhammad mukesh muriel
  mustafa myra myron myrtle nabil nadia nadine natalia natasha naveen neha nellie nestor nichole
  nikhil nikki nikolai nilesh nisha noemi nolan norbert norma octavio oksana olena olga osvaldo
  pablo patrice patricio phyllis pierre piotr pooja prakash prasad priscilla pritesh quentin
  rachael rachelle rafael rajesh rakesh ramesh ramiro ramon rania raquel rashid ravi rebeca
  rebekah regina reina reynaldo reza rigoberto rochelle rocio roderick rodolfo rodrigo rogelio
  rohit roland rolando rosalinda rosemarie rosemary rosetta rosie roxanne ruben ruthie sabrina
  sachin sadie salim salvatore sameer samir sandeep santosh saroj satish sergei shabnam shana
  shankar shanna shannon shari sharonda shawna sheena shelby shelia sheri sherri sherry shyam
  silvia sonia sonya stacey staci stacie stacy stefanie stephan sunil sunita suresh susana
  svetlana syed sylvester sylvia tabitha tamara tameka tamer tamika taneshia tanisha tariq tasha
  tatiana teodoro terrance thelma tia tiffany tomas tomasz tonya tracey traci tracie tricia trisha
  ursula usman valentina valerie vanessa velma vera verna vicente vickie vijay vikram vincenzo
  vinod violeta virgilio vishal vivian vladimir wanda wendi wilbert wilbur wilfred wilma winifred
  xavier ximena yasmin yesenia yolanda yuri yusuf yvette zainab zankar zbigniew zelma zoila`
    .split(/\s+/)
    .filter(Boolean),
);

/** Given names that are also words, places or surnames: never evidence on their own. */
const AMBIGUOUS_FIRST_NAMES = new Set(
  `mark grant will bill rose hope dale glen chase lincoln washington franklin jackson marshall
  carter mason jordan austin dallas june april may august bonnie brook hunter taylor cole drew
  ray earl dean lee joy faith sky summer autumn jesse chance guy pat sue wade ford young king`
    .split(/\s+/)
    .filter(Boolean),
);

/** Words that mark a business, institution or place, never a private person. */
const ORG_OR_PLACE_WORDS = new Set(
  `llc inc incorporated corp corporation co ltd lp llp pllc company companies partners
  partnership holdings properties property group associates association trust church ministries
  ministry bank credit union foundation realty enterprises enterprise industries consulting
  consultants engineering engineers architects architecture solutions services systems supply
  construction contractors contracting builders development developers investments investment
  capital ventures landscaping landscape excavating paving plumbing electric electrical heating
  cooling roofing hardware market markets store stores shop restaurant cafe grill pizza motel hotel
  inn lodge resort club society league alliance coalition council commission committee board
  authority department district agency office bureau school schools academy college university
  hospital clinic medical center centre library museum theater theatre homeowners hoa
  neighborhood subdivision estates heights hills hill ridge hollow creek river lake lakes pond
  mountain mount mountains valley meadow meadows grove woods forest field fields farm farms ranch
  village township borough city county town state park parks plaza square mall commons crossing
  crossroads landing harbor bay beach island point springs spring falls bridge station depot
  airport airfield terminal trailhead trail greenway
  cemetery memorial legion post chapter lodge temple mosque synagogue cathedral parish diocese
  fire police sheriff rescue ambulance ems volunteer auxiliary
  wireless energy cablevision communications telecom telephone gas power pharma pharmaceuticals
  pharmacy tech technologies rock scouts troop pointe
  north south east west northern southern eastern western central upper lower old new
  saint st santa san los las el la del de van von`
    .split(/\s+/)
    .filter(Boolean),
);

/** Words that begin or sit inside agenda sentences and are not names though capitalized. */
const AGENDA_WORDS = new Set(
  `appeal appeals claim claims application applications petition petitions complaint complaints
  variance variances permit permits license licenses case cases matter matters hearing hearings
  honoring honor honors recognizing recognition retirement retiring memory resolution ordinance
  proclamation presentation request requests report reports discussion action approval approve
  consideration public comment comments citizen citizens resident residents staff update updates
  review adoption adopt amend amendment amendments rezoning annexation platting plat subdivision
  conditional zoning land easement vacation vacating lease sale surplus acquisition appointment
  appointments reappointment nomination nominations election elections ballot swearing oath
  discussion item items agenda minutes consent regular special emergency executive session
  adjournment adjourn roll call invocation pledge allegiance welcome introduction introductions
  announcement announcements communication communications correspondence letter letters
  presented presenter speaker speakers applicant applicants owner owners appellant appellants
  petitioner petitioners respondent respondents claimant claimants contact contacts
  thank thanks service years year award awards employee employees volunteer volunteers
  scholarship scholarships donation donations gift gifts proposal proposals bid bids rfp
  holiday holidays pay hours schedule intent support credit agreement understanding exhibit
  appendix attachment section article building zone ward district precinct phase area
  decedent deceased deny add remove delete hire hiring terminate terminating promote promoting transfer
  address location estimated capacity event site number purpose plaintiff plaintiffs defendant
  jurisdiction surveyor planner consultant class any required united states applicable adjusted parcel parcels lot lots employee organization
  mr mrs ms miss dr`
    .split(/\s+/)
    .filter(Boolean),
);

/** Single-word official titles: capitalized, but never part of a private person's name. */
const OFFICIAL_TITLE_WORDS = new Set(
  `mayor councilmember councilman councilwoman councilor alderman alderwoman alderperson commissioner
  supervisor selectman selectwoman trustee chair chairman chairwoman chairperson president sheriff
  chief manager administrator clerk treasurer attorney judge director superintendent senator
  representative governor assessor recorder auditor coroner marshal constable`
    .split(/\s+/)
    .filter(Boolean),
);

/** An official's title: a name right behind one is a public figure, not a private person. */
const OFFICIAL_TITLE_RE =
  /\b(?:mayor|mayor pro tem|vice mayor|deputy mayor|councilmember|councilman|councilwoman|council member|councilor|alderman|alderwoman|alderperson|commissioner|supervisor|selectman|selectwoman|trustee|chair|chairman|chairwoman|chairperson|vice chair|president|vice president|sheriff|chief|manager|administrator|clerk|treasurer|attorney|judge|director|superintendent|senator|representative|governor|assessor|recorder|auditor|coroner|marshal|constable|officer|inspector|planner|engineer|coordinator|staff|staff contact|sponsor|presenter|council district:?\s*\d+\s*-?|district:?\s*\d+\s*-?)\.?[:,]?\s*(?:[A-Z]\.?\s+)?$/i;

/**
 * A phrase right before a name that says the name is a party to the item. STRONG phrases name a
 * party ("Appeal of", "Applicant:"); WEAK ones ("from", "by") also precede officials, staff and
 * businesses, so they count only with a given name (or honorific) as well. An appointment,
 * resignation or bid is not a context: appointees are officials and bidders are businesses.
 */
const STRONG_BEFORE = [
  String.raw`\b(?:appeals?|claims?|applications?|petitions?|requests?|complaints?|variances?|permits?|licen[sc]es?|cases?|matters?|hearings?|honou?ring|honou?r|recogni[sz]ing|recognition|retirement|memory|tribute|lawsuit|suit|dispute|violation|citation|nuisance|encroachment)\s+(?:of|by|for|against|regarding)`,
  String.raw`\brequests?\s+from`,
  String.raw`\b(?:filed|submitted)\s+by`,
  String.raw`\b(?:quitclaim\s+)?deeds?\s+to`,
  String.raw`\bleave of absence\s+(?:for|of)`,
  String.raw`\bpresented\s+to`,
  String.raw`\b(?:decedent|deceased)`,
  String.raw`\b(?:letters?|e-?mails?|correspondence|written comments?|testimony)\s+(?:from|by|of)`,
  String.raw`\bon behalf of`,
  String.raw`\bsettlement(?:\s+agreement)?\s+with`,
  String.raw`\b(?:variance|permit|waiver|exception|extension)s?\b[^.;]{0,20}\bgranted\s+to`,
  String.raw`\b(?:registered\s+)?agent\s*:?`,
  String.raw`\bapplicants?\s*,`,
  String.raw`\b(?:honou?ring|honou?rs|recogni[sz]ing|remembering|celebrating|congratulating|welcoming|thanking)`,
  String.raw`\b(?:applicants?|owners?|property owners?|appellants?|petitioners?|respondents?|residents?|citizens?|claimants?|complainants?|speakers?|submitted by|requested by|filed by)\s*[:\-–—]`,
  String.raw`\bin (?:memory|honou?r|remembrance) of`,
  String.raw`\b(?:v|vs|versus)\.?`,
];
const WEAK_BEFORE = [String.raw`\b(?:from|by|c/o|re|attn|attention)`];
const CONTEXT_WINDOW = 48;

/** A role right after a name: "Jane Roe, Owner", "Jane Roe (Applicant)". */
const ROLE_AFTER_RE =
  /^\s*(?:,|-|–|—|\()?\s*(?:the\s+)?(?:applicants?|owners?|property owners?|appellants?|petitioners?|respondents?|residents?|claimants?|complainants?|agent|representative)\b/i;
/** "Jane and John Roe are requesting a variance": a party stating its own request. */
const REQUESTING_AFTER_RE =
  /^\s*(?:(?:is|are)\s+(?:requesting|seeking|applying|asking|proposing|appealing)|request(?:s|ed)?\s+a\b)/i;

/** A job title right after a name: the person is staff or an official presenting. */
const STAFF_AFTER_RE =
  /^(?:,?\s*(?:jr|sr|ii|iii)\b\.?)?\s*(?:,|-|–|—|\()\s*(?:the\s+)?(?:(?:[a-z]+\s+){0,2}(?:county|city|town|village|borough|court)\s+)?(?:executive\s+|vice\s+|deputy\s+|assistant\s+|interim\s+|acting\s+|senior\s+|special\s+|county\s+|city\s+|town\s+|police\s+|fire\s+)*(?:director|coordinator|manager|chief|superintendent|administrator|clerk|attorney|counsel|specialist|officer|supervisor|president|ceo|chair|librarian|engineer|planner|analyst|inspector|lieutenant|captain|sergeant|commissioner|treasurer|secretary|mayor|council|legislator|senator|representative|collector|assistant|aide|staff|consultant|assessor|auditor|recorder|sheriff|judge|deputy|chairman|chairwoman|chairperson)\b/i;

/** The same behind a unit's own words: "Jane Roe, Behavioral Health Bureau Chief". */
const STAFF_UNIT_AFTER_RE =
  /^,\s*(?:\p{Lu}[\p{L}&]*\s+){1,4}(?:Chief|Director|Manager|Officer|Supervisor|Planner|Coordinator|Administrator|Secretary|Engineer|Specialist|Counsel|Assessor|Attorney|Clerk)\b/u;

const LEGAL_FORMS = new Set(
  "llc inc corp co ltd lp llp pllc company corporation holdings partners properties enterprises".split(
    " ",
  ),
);
const STREET_WORDS = new Set(
  "street st avenue ave road rd drive dr lane ln boulevard blvd way court ct place pl circle cir highway hwy parkway pkwy terrace ter trail sq".split(
    " ",
  ),
);

/** A personnel line: someone is added to, removed from or paid on the payroll. */
const PAYROLL_LINE_RE =
  /\b(?:add|remove|delete|hire|hiring|terminate|terminating|promote|promoting|transfer)\b[^.]{0,200}\b(?:payroll|rate of pay|per hour|annually)\b/i;
/** Wording that makes a payroll line an appointment: a public role, not an ordinary employee. */
const PUBLIC_ROLE_LINE_RE =
  /\b(?:appointments?|reappointments?|appointing|nominations?|confirmations?|swearing)\b/i;
/** A public job right after a name ("Michael Oakes as Fire Chief"): an appointee, not private. */
const AS_PUBLIC_ROLE_RE =
  /^\s+as\s+(?:the\s+)?(?:(?:interim|acting|deputy|assistant|new|city|county|town|village|fire|police)\s+)*(?:chief|director|manager|administrator|superintendent|attorney|clerk|treasurer|engineer)\b/i;
/** Wording right before a name on a payroll line: the verb, "payroll", a list colon, "and", a comma. */
const PAYROLL_NAME_BEFORE_RE =
  /(?:\b(?:add|remove|delete|hire|hiring|terminate|terminating|promote|promoting|transfer)\s+|\b(?:resignation|retirement|termination|hire|hiring)\s+of\s+|\bpayroll\s*[:,]?\s*|[:,]\s*|\band\s+)$/i;
/** What follows a name used as a label: a land-use case type. */
const LABEL_CASE_RE =
  /^(?:special use|conditional use|interim use|variance|appeal|petition|letter(?!\s+of\s+intent)|e-?mail|correspondence|driveway|fence|setback|fee waiver|waiver)/i;
const SLASH_LABEL_RE =
  /^\s*(?:(?:special|conditional|interim)\s+use(?:\s+permit)?|variance|rezoning|rezone|appeal|permit|cup|sup)s?\s*\/\s*/i;

const HONORIFIC_RE = /^(?:Mr|Mrs|Ms|Miss|Dr)$/i;
const SUFFIX_RE = /^(?:Jr|Sr|II|III|IV)$/i;
const PARTICLES = new Set(["de", "la", "del", "van", "von", "der", "di", "da", "le", "du", "dos"]);

// ---------------------------------------------------------------- tokens

interface Tok {
  text: string;
  /** The word without a trailing period. */
  word: string;
  start: number;
  end: number;
}

function tokenize(title: string): Tok[] {
  const out: Tok[] = [];
  for (const m of title.matchAll(/\p{L}[\p{L}'’-]*\.?|[^\s\p{L}]/gu)) {
    const text = m[0];
    out.push({
      text,
      word: text.replace(/\.$/, ""),
      start: m.index,
      end: m.index + text.length,
    });
  }
  return out;
}

const isCapital = (t: Tok): boolean => /^\p{Lu}[\p{L}'’-]*$/u.test(t.word) && t.word.length >= 1;
const isInitial = (t: Tok): boolean => /^\p{Lu}\.$/u.test(t.text);
const isWordTok = (t: Tok): boolean => /^\p{L}/u.test(t.text);

/** A capitalized word that is not a civic, place, business or agenda word. */
function isNameWord(t: Tok): boolean {
  if (isInitial(t)) return true;
  if (!isCapital(t) || t.word.length < 2) return false;
  const w = t.word.toLowerCase().replace(/['’]s$/, "");
  if (ORG_OR_PLACE_WORDS.has(w) || AGENDA_WORDS.has(w) || OFFICIAL_TITLE_WORDS.has(w)) return false;
  return !isKnownWord(t.word);
}

const lower = (t: Tok): string => t.word.toLowerCase();
const isFirstName = (t: Tok): boolean => FIRST_NAMES.has(lower(t));

// ---------------------------------------------------------------- officials

/** "Jane Q. Roe" -> ["jane q roe", "jane roe"]: the keys a name is matched on. */
export function nameKeys(name: string): string[] {
  const parts = name
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/[^\p{L}'\s-]/gu, " ")
    .split(/\s+/)
    .filter((p) => p && !/^(?:jr|sr|ii|iii|iv|mr|mrs|ms|dr)$/.test(p));
  if (parts.length === 0) return [];
  const keys = [parts.join(" ")];
  const significant = parts.filter((p) => p.length > 1);
  if (significant.length >= 2) {
    keys.push(`${significant[0]} ${significant[significant.length - 1]}`);
  }
  return [...new Set(keys)];
}

/** The set of keys for a government's officials (display names and roll-call names). */
export function officialNameKeys(names: Iterable<string>): Set<string> {
  const keys = new Set<string>();
  for (const n of names) for (const k of nameKeys(n)) keys.add(k);
  return keys;
}

function isOfficial(span: Tok[], officials: ReadonlySet<string> | undefined): boolean {
  if (!officials || officials.size === 0) return false;
  return nameKeys(span.map((t) => t.text).join(" ")).some((k) => officials.has(k));
}

// ---------------------------------------------------------------- the screen

interface Span {
  start: number;
  end: number;
  reason: NameScreenReason;
}

function contextBefore(title: string, start: number, kind: "strong" | "weak" | "any"): boolean {
  const before = title.slice(Math.max(0, start - CONTEXT_WINDOW), start);
  const phrases = [
    ...(kind === "weak" ? [] : STRONG_BEFORE),
    ...(kind === "strong" ? [] : WEAK_BEFORE),
  ];
  // The phrase must end right at the name, allowing an honorific between.
  const re = new RegExp(`(?:${phrases.join("|")})\\s*(?:(?:Mr|Mrs|Ms|Miss|Dr)\\.?\\s+)?$`, "i");
  return re.test(before);
}

/**
 * Screens one title. `officials` holds the normalized names (officialNameKeys) of the title's own
 * government: a roll-call or roster name is a public official, never masked.
 */
export function screenTitle(title: string, officials?: ReadonlySet<string>): NameScreenResult {
  const toks = tokenize(title);
  const spans: Span[] = [];

  // "ROE, JANE:" respondent form at the start.
  const sf = /^\s*([A-Z][A-Za-z'’-]+),\s+([A-Za-z]+)(?:\s+(?:&|and)\s+[A-Za-z]+)*\s*[:–—-]/.exec(
    title,
  );
  if (sf && FIRST_NAMES.has((sf[2] ?? "").toLowerCase())) {
    const end = sf[0].replace(/\s*[:–—-]$/, "").length;
    const lead = title.length - title.trimStart().length;
    if (!isOfficialText(`${sf[2] ?? ""} ${sf[1] ?? ""}`, officials)) {
      spans.push({ start: lead, end, reason: "surname_first" });
    }
  }

  addLabelSpans(title, toks, spans, officials);
  addDocketSpans(title, spans, officials);

  let i = 0;
  let prevName: { end: number; reason: NameScreenReason } | null = null;
  while (i < toks.length) {
    const first = toks[i];
    if (!first || !isWordTok(first) || !isNameWord(first)) {
      i++;
      continue;
    }
    // Extend over name words, allowing a lowercase particle between two of them and a suffix.
    let j = i + 1;
    while (j < toks.length) {
      const t = toks[j];
      if (!t) break;
      if (isWordTok(t) && isNameWord(t) && !isAdjoiningSeparator(title, toks[j - 1], t)) {
        j++;
      } else if (
        isWordTok(t) &&
        PARTICLES.has(t.word) &&
        !isAdjoiningSeparator(title, toks[j - 1], t) &&
        particleRunEndsInName(toks, j)
      ) {
        j = skipParticles(toks, j) + 1;
      } else if (isWordTok(t) && SUFFIX_RE.test(t.word) && j > i) {
        j++;
        break;
      } else {
        break;
      }
    }
    const span = toks.slice(i, j);
    i = j;
    const verdict = judgeSpan(title, span, toks, officials);
    const lastSpan = span[span.length - 1] as Tok;
    if (verdict) {
      spans.push(verdict);
      prevName = { end: lastSpan.end, reason: verdict.reason };
    } else if (isOfficial(span, officials)) {
      // An official's name is left, but a private name joined to it by "and" still needs masking.
      prevName = { end: lastSpan.end, reason: "context" };
    } else if (prevName) {
      // "Jane Roe and Torvald Oakes": a name joined by "and" or a comma to a name before it.
      const prev: { end: number; reason: NameScreenReason } = prevName;
      const joiner = title.slice(prev.end, (span[0] as Tok).start);
      if (
        /^\s*(?:,|,?\s+(?:and|&))\s+$/i.test(joiner) &&
        span.length >= 2 &&
        !isOfficial(span, officials) &&
        !isOrgNeighbour(toks, span)
      ) {
        spans.push({ start: (span[0] as Tok).start, end: spanEnd(lastSpan), reason: prev.reason });
        prevName = { end: lastSpan.end, reason: prev.reason };
      }
    }
  }

  if (spans.length === 0) return { flagged: false, masked: title, reasons: [], spans: 0 };

  spans.sort((a, b) => a.start - b.start);
  let masked = "";
  let at = 0;
  const kept: Span[] = [];
  for (const s of spans) {
    if (s.start < at) {
      // Overlaps a span already masked (a paired first name that is also a surname): extend it.
      at = Math.max(at, s.end);
      continue;
    }
    masked += title.slice(at, s.start) + NAME_MASK;
    at = s.end;
    kept.push(s);
  }
  masked += title.slice(at);
  const reasons = [...new Set(kept.map((s) => s.reason))];
  return { flagged: true, masked, reasons, spans: kept.length };
}

/**
 * Names used as an item's label, found before the general scan: "Variance/Roe - Section 4",
 * "Roe, J - Special Use Permit", "J Roe, Special Use Permit", and the parties in "Roe Jane ET AL".
 */
function addLabelSpans(
  title: string,
  toks: Tok[],
  spans: Span[],
  officials: ReadonlySet<string> | undefined,
): void {
  const push = (a: Tok, b: Tok, reason: NameScreenReason): void => {
    const text = title.slice(a.start, b.end);
    if (isOfficialText(text, officials)) return;
    spans.push({ start: a.start, end: b.end, reason });
  };
  // "Variance/Roe": up to two name words right after the slash.
  const sl = SLASH_LABEL_RE.exec(title);
  if (sl) {
    const at = toks.findIndex((t) => t.start >= sl[0].length);
    const a = toks[at];
    if (a && isWordTok(a) && isNameWord(a)) {
      let b = a;
      const next = toks[at + 1];
      if (next && isWordTok(next) && isNameWord(next) && !isAdjoiningSeparator(title, a, next)) {
        b = next;
      }
      if (/^\s*(?:[-–—,]|$)/.test(title.slice(b.end))) push(a, b, "label");
    }
  }
  // "Roe, J - Special Use Permit" and "J Roe, Special Use Permit" at the start of the title.
  const t0 = toks[0];
  const t1 = toks[1];
  const t2 = toks[2];
  const t3 = toks[3];
  if (t0 && t1 && t2 && isWordTok(t0) && isNameWord(t0) && t1.text === ",") {
    // surname "," initial-or-single-letter then a separator and a case type
    if (isWordTok(t2) && /^\p{Lu}\.?$/u.test(t2.text) && t3) {
      const rest = title.slice(t2.end).replace(/^\s*[,\-–—]\s*/, "");
      if (/^\s*[,\-–—]/.test(title.slice(t2.end)) && LABEL_CASE_RE.test(rest)) {
        push(t0, t2, "label");
      }
    }
  } else if (t0 && t1 && t2 && isWordTok(t0) && /^\p{Lu}\.?$/u.test(t0.text)) {
    if (isWordTok(t1) && isNameWord(t1) && t2.text === ",") {
      const rest = title.slice(t2.end).replace(/^\s*/, "");
      if (LABEL_CASE_RE.test(rest)) push(t0, t1, "label");
    }
  }
  // "Roe - Petition ...", "26.50 Roe - Driveway Variance", "J Roe - Special Use Permit".
  const lead = /^\s*(?:\S*\d\S*\s+)?(?:\p{Lu}\.?\s+)?(\p{Lu}[\p{L}'’-]+)\s*[-–—]\s*/du.exec(title);
  if (lead) {
    const a = toks.find((t) => t.start >= (lead.indices?.[1]?.[0] ?? 0));
    if (a && isWordTok(a) && isNameWord(a) && LABEL_CASE_RE.test(title.slice(lead[0].length))) {
      push(a, a, "label");
    }
  }
  // "Roe Residence Coastal Development Permit": a homeowner's name on a permit.
  const res =
    /^\s*(\p{Lu}[\p{L}'’-]+)\s+Residence\s+(?:Coastal|Development|Permit|Variance|Remodel|Addition|Demolition|ADU|Site)/du.exec(
      title,
    );
  if (res) {
    const a = toks.find((t) => t.start >= (res.indices?.[1]?.[0] ?? 0));
    if (a && isWordTok(a) && isNameWord(a)) push(a, a, "label");
  }
  // "(Jane Roe) Rezoning Case ...": a name alone in leading parentheses.
  const par = /^\s*\((\p{Lu}[\p{L}'’-]+(?:\s+\p{Lu}[\p{L}'’-]+){1,2})\)/u.exec(title);
  if (par) {
    const inner = toks.filter(
      (t) => t.start >= par[0].indexOf("(") + 1 && t.end <= par[0].length - 1,
    );
    const a = inner[0];
    const b = inner[inner.length - 1];
    if (a && b && inner.every((t) => isWordTok(t) && isNameWord(t))) push(a, b, "label");
  }
  // "CE26-00192: ROE, JANE, 12 Elm St. Violation": a case number then SURNAME, FIRST.
  const cs =
    /^\s*[\w.-]*\d[\w.-]*:\s+((?:\p{Lu}[\p{L}'’-]+\s+){0,2}\p{Lu}[\p{L}'’-]+),\s+(\p{Lu}[\p{L}'’-]+)/du.exec(
      title,
    );
  if (cs && FIRST_NAMES.has((cs[2] ?? "").toLowerCase())) {
    const a = toks.find((t) => t.start >= (cs.indices?.[1]?.[0] ?? 0));
    const b = toks.find((t) => t.end === cs[0].length);
    if (a && b) push(a, b, "label");
  }
  // "5:10pm Jane Roe", or a title that is only a name: two or three name words and nothing else.
  const only =
    /^\s*(?:\d{1,2}:\d{2}\s*[ap]m\s+)?\p{Lu}[\p{L}'’-]+(?:\s+\p{Lu}\.?|\s+\p{Lu}[\p{L}'’-]+){1,2}\s*$/u.test(
      title,
    );
  if (only) {
    const words = toks.filter((t) => isWordTok(t) && !/^\d/.test(t.text));
    const nameToks = words.filter((t) => !/^[ap]m$/i.test(t.word) && !/^\d/.test(t.text));
    const timed = /^\s*\d/.test(title);
    const firstOk =
      isFirstName(nameToks[0] as Tok) && !AMBIGUOUS_FIRST_NAMES.has(lower(nameToks[0] as Tok));
    if (nameToks.length >= 2 && nameToks.every(isNameWord) && (timed || firstOk)) {
      push(nameToks[0] as Tok, nameToks[nameToks.length - 1] as Tok, "label");
    }
  }
  // "Roe Jane ET AL": the one to three name words left of "ET AL" are parties.
  for (let k = 1; k + 1 < toks.length; k++) {
    const et = toks[k];
    const al = toks[k + 1];
    if (!et || !al || et.word.toLowerCase() !== "et" || al.word.toLowerCase() !== "al") continue;
    let a = k;
    while (a > 0 && k - a < 3) {
      const w = toks[a - 1];
      if (!w || !isWordTok(w) || !isNameWord(w) || isAdjoiningSeparator(title, w, toks[a] as Tok)) {
        break;
      }
      a--;
    }
    if (a < k) push(toks[a] as Tok, toks[k - 1] as Tok, "et_al");
  }
}

/** A docket's own field for a party: "Owner(s): ...", "~ OWNER: ...", "Agent: ...". */
const PARTY_FIELD_RE =
  /(?<!\b(?:designated|agency|city|county|town|district|labor|union|staff|board|council)\s+)\b(?:owner|applicant|respondent|appellant|petitioner|claimant|complainant|licensee|registrant|taxpayer|violator|tenant|agent|representative|named part(?:y|ies))(?:\(s\)|s)?(?:['’]s)?(?:\s+name)?\s*:\s*/gi;
/** Where a field's value ends: a digit, a mark, or the next field's own word. */
const FIELD_END_RE =
  /[~;|(\d]|\s[-–—•]\s|\.\s|\b(?:site|address|location|violation|class|acct|account|request\w*|project|planner|council|agent|staff|applicant|application|zoning|description|phone|property|parcel|case|representative|owner|appeal|chapter|section|license|permit|department|district|d\/?b\/?a|dba|p\.?\s?o\.?\s+box)\b/i;
/** Docket lines that open with their party, where its place on the line says it is a name. */
const DOCKET_LINES = [
  // "(AB), Jane Roe, 12 Elm St"
  {
    sure: true,
    re: /^\s*\(\p{Lu}{2,3}\)\s*,\s*([^\d(]{3,80}?)(?:\s*\([^()]{0,20}\))?,\s*(?=\d)/du,
  },
  // "10:30am - Jane Roe - 12 Elm"
  {
    sure: true,
    re: /^\s*\d{1,2}:\d{2}\s*[ap]\.?m\.?\s*[-–—]\s*([^\d(]{3,80}?)\s*[-–—,]\s*(?=\d)/diu,
  },
  // "Case No: 26-0123 Jane Roe", "PPZ26-0411 Jane & John Roe, 12 Elm St" (a bare year is no case)
  {
    sure: false,
    re: /^\s*(?:case\s*(?:no\.?|number|#)?\s*:?\s*)?(?=[\w-]*\d)(?=\w*[-_A-Z])[\w-]{5,}\s*[-–—:,]?\s+(\p{Lu}[\p{L}'’&., -]{4,60}?)\s*(?:$|,\s*(?=\d))/du,
  },
  // "Jane Roe & John Roe", and nothing else
  {
    sure: false,
    re: /^\s*(\p{Lu}[\p{L}'’-]+(?:\s+\p{Lu}[\p{L}'’.-]*){1,2}\s*(?:&|and)\s*\p{Lu}[\p{L}'’-]+(?:\s+\p{Lu}[\p{L}'’.-]*){1,2})\s*$/du,
  },
  // "UC-26-0059-ROE, JANE & JOHN: USE PERMIT"
  { sure: false, re: /^\s*\p{Lu}{2,4}-\d{2}-\d{3,}[^:]{0,40}?-\s?([^\d:]{4,80}):/du },
];
/** "Historic District COA-26-000123 Jane Roe Request 1. ...": the party between number and request. */
const PARTY_REQUEST_RE =
  /\b\p{Lu}{2,4}-\d[\w-]*\s+(\p{Lu}[\p{L}'’-]+(?:\s+\p{Lu}[\p{L}'’.-]*){1,3})\s+Request\b/du;
/** One entry of a numbered list ("1. JANE ROE 2. JOHN DOE"). */
const LIST_ENTRY_RE = /(?<=^\s*|\s)\d{1,2}[.)]\s+(\p{L}[^\d]{3,60}?)(?=\s+\d{1,2}[.)]\s|\s*$)/dgu;
/** "Roe v. City of X", "Jane Roe, et al. v. Y County": who sued a government. */
const PLAINTIFF_RE =
  /(?<![\p{L}'’.-])((?:\p{Lu}[\p{L}'’-]+\.?\s+){0,3}\p{Lu}[\p{L}'’-]+),?(?:\s*\([^()]{0,60}\))?(?:,?\s*et\.?\s+al\.?,?)?\s+vs?\.?\s+(?:the\s+)?(?:(?:[Cc]ity|[Cc]ounty|Town|Township|Village|Borough|State|Board|CITY|COUNTY)\b|(?:\p{Lu}[\p{L}'’-]+\s+){1,3}(?:County|City|Township|Borough|District|COUNTY|CITY)\b)/dgu;

/** Whether a field's value reads as people: capitalized words, one of them unknown, no business. */
function readsAsPeople(value: string, fewest = 2): boolean {
  const words = tokenize(value).filter(isWordTok);
  const names = words.filter(
    (t) => !/^(?:and|et|al|etal|or|trustee|trustees|tr|trs)$/i.test(t.word),
  );
  return (
    names.length >= fewest &&
    names.length <= 8 &&
    names.every((t) => isCapital(t) || PARTICLES.has(t.word)) &&
    names.some((t) => t.word.length > 1 && (isNameWord(t) || isFirstName(t))) &&
    !names.some(
      (t) =>
        OFFICIAL_TITLE_WORDS.has(lower(t)) ||
        LEGAL_FORMS.has(lower(t)) ||
        (ORG_OR_PLACE_WORDS.has(lower(t)) && !SPANISH_PARTICLES.has(lower(t))),
    )
  );
}
const SPANISH_PARTICLES = new Set(["de", "la", "del", "las", "los", "van", "von", "san", "santa"]);

/** Parties in a docket's fields and opening lines, where the place alone says it is a name. */
function addDocketSpans(
  title: string,
  spans: Span[],
  officials: ReadonlySet<string> | undefined,
): void {
  const add = (start: number, raw: string, fewest = 2): void => {
    const value = raw.trimEnd().replace(/[,.\s-]+$/, "");
    if (!readsAsPeople(value, fewest) || isOfficialText(value, officials)) return;
    spans.push({ start, end: start + value.length, reason: "label" });
  };
  for (const m of title.matchAll(PARTY_FIELD_RE)) {
    const from = m.index + m[0].length;
    const rest = title.slice(from, from + 90);
    const end = rest.search(FIELD_END_RE);
    add(from, end >= 0 ? rest.slice(0, end) : rest);
  }
  const request = PARTY_REQUEST_RE.exec(title)?.indices?.[1];
  if (request) add(request[0], title.slice(request[0], request[1]));
  // A numbered list of people (a speakers' list): every entry reads as a name, a third surely so.
  if (/^\s*1[.)]\s/.test(title)) {
    const entries = [...title.matchAll(LIST_ENTRY_RE)].flatMap((m) => {
      const at = m.indices?.[1];
      return at ? [{ start: at[0], text: title.slice(at[0], at[1]) }] : [];
    });
    const sure = entries.filter((e) =>
      tokenize(e.text).some((t) => isWordTok(t) && isFirstName(t)),
    );
    const people = entries.length >= 3 && entries.every((e) => readsAsPeople(e.text));
    if (people && sure.length * 3 >= entries.length) for (const e of entries) add(e.start, e.text);
  }
  for (const m of title.matchAll(PLAINTIFF_RE)) {
    const at = m.indices?.[1];
    if (at && !/\bof\s+$/i.test(title.slice(0, at[0]))) add(at[0], title.slice(at[0], at[1]), 1);
  }
  for (const { re, sure } of DOCKET_LINES) {
    const at = re.exec(title)?.indices?.[1];
    if (!at) continue;
    const line = title.slice(at[0], at[1]);
    // "RT-12 Streetscape Plan" and "26-0123 Jane Roe" look alike: only a given name tells them apart.
    const given = tokenize(line).some((t) => isWordTok(t) && isFirstName(t));
    if (sure || given || /^\p{Lu}{2,}(?: \p{Lu}{2,})?, \p{Lu}/u.test(line)) add(at[0], line);
  }
}

/** Where a name ends: a final period ends the sentence, unless it belongs to an initial or suffix. */
function spanEnd(t: Tok): number {
  return t.text.endsWith(".") && !isInitial(t) && !SUFFIX_RE.test(t.word) ? t.end - 1 : t.end;
}

function isOrgNeighbour(all: Tok[], span: Tok[]): boolean {
  const after = all[all.indexOf(span[span.length - 1] as Tok) + 1];
  return (
    after !== undefined && isWordTok(after) && ORG_OR_PLACE_WORDS.has(after.word.toLowerCase())
  );
}

function isOfficialText(text: string, officials: ReadonlySet<string> | undefined): boolean {
  if (!officials || officials.size === 0) return false;
  return nameKeys(text).some((k) => officials.has(k));
}

function skipParticles(toks: Tok[], from: number): number {
  let k = from;
  while (toks[k] && isWordTok(toks[k] as Tok) && PARTICLES.has((toks[k] as Tok).word)) k++;
  return k;
}

/** "de la Voss": a run of particles followed by a name word. */
function particleRunEndsInName(toks: Tok[], from: number): boolean {
  const end = toks[skipParticles(toks, from)];
  return end !== undefined && isWordTok(end) && isNameWord(end);
}

/** A comma, colon or semicolon between two words ends a span ("Smith, Jones" are two things). */
function isAdjoiningSeparator(title: string, prev: Tok | undefined, cur: Tok): boolean {
  if (!prev) return false;
  return /[^\S\n]*[,;:()&/]/.test(title.slice(prev.end, cur.start));
}

function judgeSpan(
  title: string,
  span: Tok[],
  all: Tok[],
  officials: ReadonlySet<string> | undefined,
): Span | null {
  let core = span;
  // A trailing suffix word belongs to the name but is not evidence of one.
  const last = core[core.length - 1];
  const hasSuffix = last !== undefined && SUFFIX_RE.test(last.word);
  if (hasSuffix) core = core.slice(0, -1);
  if (core.length === 0) return null;
  const firstTok = core[0] as Tok;
  const lastTok = core[core.length - 1] as Tok;
  let start = firstTok.start;
  const end = spanEnd(span[span.length - 1] as Tok);

  // A span of initials alone ("A. B.") or of one word without context is not a name.
  const words = core.filter((t) => !isInitial(t));
  if (words.length === 0) return null;
  if (core.length > 5) return null;
  if (isOfficial(core, officials)) return null;

  // A public official's title right before the name: a public figure.
  if (OFFICIAL_TITLE_RE.test(title.slice(Math.max(0, start - 32), start))) return null;

  // A business or place word next to the span ("Acme Hollis Partners", "Hollis Creek"): the span is
  // not a person.
  const idx = all.indexOf(firstTok);
  const after = all[all.indexOf(span[span.length - 1] as Tok) + 1];
  if (after && isWordTok(after) && ORG_OR_PLACE_WORDS.has(after.word.toLowerCase())) return null;
  const before = all[idx - 1];
  if (before && isWordTok(before) && ORG_OR_PLACE_WORDS.has(before.word.toLowerCase())) {
    // "Estate of Jane Roe", "Town of": the word before is part of the title's own wording.
    if (!/^(?:of|the)$/i.test(before.word)) return null;
  }
  // Possessive of a place or program ("Hollis's Plan") is not a person.
  if (/['’]s$/i.test(lastTok.word) && !contextBefore(title, firstTok.start, "any")) return null;

  // Appointees, nominees and resigning members hold public roles: not private (a payroll line is
  // an ordinary employee, so it is not exempt).
  if (
    !(PAYROLL_LINE_RE.test(title) && !PUBLIC_ROLE_LINE_RE.test(title)) &&
    /\b(?:appointments?|reappointments?|appointing|reappointing|nominations?|nominating|resignations?|resigning|confirmations?|swearing)\b[^.;]{0,40}$/i.test(
      title.slice(Math.max(0, firstTok.start - 60), firstTok.start),
    )
  )
    return null;
  // An appointment to a public job ("Jane Roe as Fire Chief"): not private.
  if (AS_PUBLIC_ROLE_RE.test(title.slice(lastTok.end, lastTok.end + 60))) return null;
  // A professional role right after ("Jane Roe, Executive Director"): staff, not a private person.
  const tail = title.slice(lastTok.end, lastTok.end + 60);
  if (STAFF_AFTER_RE.test(tail) || STAFF_UNIT_AFTER_RE.test(tail)) return null;
  // An address ("1109 Oak Avenue") or a clock time ("11:30 A.M."): not a name.
  if (/\d\s*(?:[NSEW]\.?\s+)?$/.test(title.slice(0, firstTok.start))) return null;
  if (after && STREET_WORDS.has(after.word.toLowerCase().replace(/\.$/, ""))) return null;
  if (core.some((t) => /^[AP]\.?M$/i.test(t.word))) return null;
  // A legal-form word within three tokens ("Acme Sales, LLC") makes the span a business.
  const ahead = all.slice(all.indexOf(span[span.length - 1] as Tok) + 1).slice(0, 4);
  if (ahead.some((t) => LEGAL_FORMS.has(t.word.toLowerCase()))) return null;

  const strong = contextBefore(title, firstTok.start, "strong");
  const weak = contextBefore(title, firstTok.start, "weak");
  const role =
    ROLE_AFTER_RE.test(title.slice(lastTok.end, lastTok.end + 40)) ||
    REQUESTING_AFTER_RE.test(title.slice(lastTok.end, lastTok.end + 40));
  const honorific = before !== undefined && HONORIFIC_RE.test(before.word);
  const hasInitial = core.some(isInitial);
  const firstIsName = isFirstName(firstTok) && !AMBIGUOUS_FIRST_NAMES.has(lower(firstTok));
  const pairedFirst = pairedFirstName(all, idx, strong || role);

  const payroll =
    core.length >= 2 &&
    PAYROLL_LINE_RE.test(title) &&
    !PUBLIC_ROLE_LINE_RE.test(title) &&
    (PAYROLL_NAME_BEFORE_RE.test(title.slice(Math.max(0, firstTok.start - 40), firstTok.start)) ||
      firstIsName);

  let reason: NameScreenReason | null = null;
  if (strong && core.length >= 2) reason = "context";
  else if (payroll) reason = "payroll";
  else if (role) reason = "role_after";
  else if (honorific) reason = "honorific";
  else if (firstIsName && (core.length >= 2 || weak))
    reason = weak && core.length === 1 ? "context" : "first_name";
  else if (
    core.length >= 2 &&
    hasInitial &&
    words.length >= 1 &&
    words.some((t) => t.word.length >= 3)
  ) {
    // "J. Smith", "John Q. Smith": an initial next to a word.
    reason = "initial";
  }
  if (!reason) return null;

  // Take the first name left of "and"/"&": "John and Jane Roe".
  if (pairedFirst) {
    start = pairedFirst.start;
    if (reason !== "context" && reason !== "role_after") reason = "paired_first";
  }
  return { start, end, reason };
}

/** "John and Jane Roe": the given name just left of "and"/"&" that the span's surname completes. */
function pairedFirstName(all: Tok[], idx: number, anyGiven: boolean): Tok | null {
  const conj = all[idx - 1];
  const name = all[idx - 2];
  if (!conj || !name) return null;
  if (!/^(?:and|&)$/i.test(conj.text)) return null;
  if (!isWordTok(name) || !isCapital(name) || !(anyGiven ? isNameWord(name) : isFirstName(name))) {
    return null;
  }
  // "Mayor Torvald Oakes and Ottilie Brandt": "and" joins two full names, not a first name to a surname.
  const before = all[idx - 3];
  if (anyGiven && before && isWordTok(before) && isNameWord(before)) return null;
  return name;
}

// ---------------------------------------------------------------- phones, emails, plates

const EMAIL_RE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
/** A ten-digit phone number standing alone: not a piece of a parcel, budget or file number. */
const PHONE_RE =
  /(?<![\w./-])(?:\+?1[-. ])?(?:\(\d{3}\)\s?|\d{3}[-. ])\d{3}[-. –]\d{4}(?:\s?x\d{1,6})?(?![\w-]|\.\d)/g;
/** The value is checked to be capitals and digits by the caller: only the lead ignores case. */
const PLATE_RE =
  /\b((?:licen[sc]e\s+(?:plate|tag)|plate|tag)\s*(?:(?:no\.?|number|#)\s*)?:?\s*)(?=[A-Z0-9 -]{0,8}\d)[A-Z0-9]{2,4}[- ]?[A-Z0-9]{2,4}\b/gi;
const PLATE_LEAD_RE = /licen[sc]e|#|no\b|number/i;

/** What stands between a person and their own phone or email: nothing of an office or its staff. */
const CONTACT_GAP_MAX = 60;
const GOVERNMENT_EMAIL_RE = /@.*\.(?:gov|us)$/i;
const OFFICE_WORD_RE =
  /\b(?:planner|staff|manager|coordinator|office|clerk|department|city|county|town|officer|call|meeting|zoom)\b/i;

/**
 * Masks a phone or email beside a masked name, and a vehicle plate. A clerk's address or a public
 * dial-in number is the government's own and stays.
 */
export function maskContacts(text: string): string {
  const plates = text.replace(PLATE_RE, (all, lead: string) =>
    PLATE_LEAD_RE.test(lead) && !/[a-z]/.test(all.slice(lead.length))
      ? `${lead}${PLATE_MASK}`
      : all,
  );
  if (!plates.includes(NAME_MASK)) return plates;
  const found = [...plates.matchAll(EMAIL_RE), ...plates.matchAll(PHONE_RE)].sort(
    (a, b) => a.index - b.index,
  );
  let out = "";
  let from = 0;
  let last = -Infinity; // the end of the last masked contact
  for (const m of found) {
    const name = plates.lastIndexOf(NAME_MASK, m.index);
    const anchor = Math.max(name >= 0 ? name + NAME_MASK.length : -Infinity, last);
    const gap = plates.slice(Math.max(0, anchor), m.index);
    const after = plates.slice(m.index + m[0].length, m.index + m[0].length + 20);
    const beside =
      (m.index - anchor <= CONTACT_GAP_MAX && !OFFICE_WORD_RE.test(gap)) ||
      /^[\s,;:(–—-]*\[name withheld\]/.test(after);
    if (!beside || GOVERNMENT_EMAIL_RE.test(m[0])) continue;
    out += plates.slice(from, m.index) + CONTACT_MASK;
    from = last = m.index + m[0].length;
  }
  return out + plates.slice(from);
}

const HOME_ADDRESS =
  String.raw`\d{1,6}[A-Z]?\s+(?:[NSEW]\.?\s+|(?:North|South|East|West)\s+)?(?:[\p{L}\d][\p{L}\d'’.-]*\s+){0,3}?(?:STREETS)\b\.?(?:\s*(?:,\s*)?(?:apt|unit|suite|lot|#)\.?\s*[\w-]+)?`.replace(
    "STREETS",
    [...STREET_WORDS].join("|"),
  );
/** What may stand between a person and their address: "Roe, 12 Elm St", "Roe (owner) of 12 Elm St". */
const BESIDE = String.raw`(?:\s*\([^()]{0,30}\))?[\s,;:–—-]*(?:(?:of|at|residing at|who lives at|address:?)\s+)?`;
const ADDRESS_AFTER_NAME_RE = new RegExp(`(\\[name withheld\\]${BESIDE})${HOME_ADDRESS}`, "giu");
const ADDRESS_BEFORE_NAME_RE = new RegExp(
  String.raw`(?<![\p{L}\d.-])${HOME_ADDRESS}(?=[\s,;:(–—-]*(?:owner|respondent|resident)[\s:]*\[name withheld\])`,
  "giu",
);

/** Masks a street address right beside a masked name. Any other address is a place and stays. */
export function maskHomeAddress(text: string): string {
  if (!text.includes(NAME_MASK)) return text;
  return text
    .replace(ADDRESS_AFTER_NAME_RE, (_all, lead: string) => lead + ADDRESS_MASK)
    .replace(ADDRESS_BEFORE_NAME_RE, ADDRESS_MASK);
}

// ---------------------------------------------------------------- the whole screen of one item

export interface ItemTitleScreen {
  /** What title_public stores: null when the title may show as it is. */
  titlePublic: string | null;
  /** Whether a phone, email, plate or home address was masked. */
  contacts: boolean;
  names: NameScreenResult;
}

/** Masks detected names, contacts, and a home address beside a masked name. Nothing else. */
function maskPrivate(text: string, officials?: ReadonlySet<string>): ItemTitleScreen {
  const names = screenTitle(text, officials);
  const masked = maskHomeAddress(maskContacts(names.masked));
  return {
    titlePublic: masked === text ? null : masked,
    contacts: masked !== names.masked,
    names,
  };
}

const UNSCREENED: NameScreenResult = { flagged: false, masked: "", reasons: [], spans: 0 };

/** What may show for one item's title. */
export function screenItemTitle(title: string, officials?: ReadonlySet<string>): ItemTitleScreen {
  if (SCREEN_MODE === "full")
    return { titlePublic: null, contacts: false, names: { ...UNSCREENED, masked: title } };
  return maskPrivate(title, officials);
}

/**
 * Other text copied from a platform that a public surface prints (an item's section, file number,
 * action or motion, a document's label): the same rules, applied on read.
 */
export function screenPublicText<T extends string | null>(text: T): T {
  if (text === null || SCREEN_MODE === "full") return text;
  return repoText(text);
}

/**
 * Text bound for the public git repository, masked whatever SCREEN_MODE says: the site may print a
 * government's own words with the names in them, but the repository holds no private person's name.
 */
export function repoText<T extends string | null>(text: T): T {
  if (text === null) return text;
  return (maskPrivate(text, officeHolders(text)).titlePublic ?? text) as T;
}

/** A name of two to four words, as an official's name stands before the office. */
const NAME_WORDS = String.raw`(\p{Lu}[\p{L}'’-]+(?:\s+\p{Lu}[\p{L}'’.-]*){1,3})`;
/** "Jane Roe, Planning & Zoning Director": a department's own words, never a company's. */
const DEPARTMENT_OFFICE_RE = new RegExp(
  String.raw`(?<!\p{L})${NAME_WORDS}\s*,\s*((?:(?:Planning|Zoning|Building|Code|Permits|Public|Works|Health|PH|Safety|Parks|Recreation|Finance|Budget|Community|Economic|Development|Housing|Human|Services|Resources|Engineering|Transportation|Utilities|Water|Police|Fire|and|&)\s+){1,5}(?:Director|Chief|Manager|Administrator|Officer|Coordinator|Strategist))(?!\p{L})`,
  "gu",
);
/** "Jane Roe in Official Capacity as Example County Sheriff". */
const OFFICIAL_CAPACITY_RE = new RegExp(
  String.raw`(?<!\p{L})${NAME_WORDS},?\s+(?:[Ii]n|IN)\s+(?:(?:his|her|their|the)\s+)?[Oo]fficial\s+[Cc]apacity\s+as\s+(?:the\s+)?((?:\p{Lu}[\p{L}'’.]*\s+(?:of\s+)?){0,4}(?:Sheriff|Mayor|Clerk|Treasurer|Commissioner|Assessor|Auditor|Coroner|Constable|Judge|Attorney|Supervisor|Superintendent|Chief|Director|Manager|Administrator))(?!\p{L})`,
  "gu",
);

/**
 * The people a text names beside their own office, which screenTitle's rules do not read. Used for
 * text bound for the repository: by repoText, and by the PR gate on the generated topic file.
 */
export function officeHolders(text: string): Set<string> {
  return officialNameKeys(
    [DEPARTMENT_OFFICE_RE, OFFICIAL_CAPACITY_RE].flatMap((re) =>
      // The office too: "PH Strategist" itself reads as a name.
      [...text.matchAll(re)].flatMap((m) => {
        // In title case the match can begin before the name ("Agreement With Jane Roe").
        const words = (m[1] ?? "").split(/\s+/);
        return [m[2] ?? "", ...words.slice(0, -1).map((_, i) => words.slice(i).join(" "))];
      }),
    ),
  );
}

/** Words of a board's own name: "Jane Roe Public Library Board" is a board, not a person. */
const BODY_WORD_RE =
  /\b(?:board|committee|commission|council|trustees|authority|association|coalition|library|group|fund|district|school)\b/i;
const BODY_NAME_MAX_CHARS = 80;

/** A meeting's title or body: as screenPublicText, but a board named after someone keeps its name. */
export function screenMeetingName<T extends string | null>(text: T): T {
  if (text === null || SCREEN_MODE === "full") return text;
  return repoMeetingName(text);
}

/** repoText for a meeting's title or body: a board named after someone keeps its name. */
export function repoMeetingName<T extends string | null>(text: T): T {
  if (text === null) return text;
  const r = screenTitle(text);
  // Only a bare name: "Hearing, Jane Roe, 12 Elm Street" has a tail the board's name has not.
  const board =
    text.length <= BODY_NAME_MAX_CHARS &&
    !/[,;:|\d]|\s[-–—]\s/.test(text) &&
    BODY_WORD_RE.test(text) &&
    r.reasons.every((k) => k === "first_name" || k === "initial");
  return (board ? maskContacts(text) : maskHomeAddress(maskContacts(r.masked))) as T;
}

export {
  ACCEPTED_NAME_SCREENS,
  NAME_SCREEN_VERSION,
  TITLE_UNDER_REVIEW,
  publicTitleSql,
} from "./public-title.js";
