import { NOT_NAMED, withoutCompanies } from "./steps.mjs";

// Topic 4: where solar, wind, batteries and power lines may go. A government's own rooftop panels,
// power purchases and equipment are not siting; "transmission" is often a water main.
const SOLAR = /\bsolar\b|photovoltaic|agrivoltaic/i;
const WIND = /solar, wind|\bwind, and solar|\bwind( ?\/ ?| and | & )solar|\bwind (energy|farms?|turbines?|power|projects?|facilit\w+|conversion|generat\w+)|(solar|battery)( and |\/| & )wind\b/i; // prettier-ignore
const BATTERY =
  /batter(y|ies)[- ](energy )?storage|energy storage|\bBESS\b|battery energy|solar ?\/ ?battery/i;
const LINE = /\b(\d+ ?-?kV|kilovolt|electric\w*|power|high[- ]voltage|overhead)\b[^.;]{0,60}\btransmission\b|\btransmission\b[^.;]{0,40}\b(\d+ ?-?kV|kilovolt|electric\w*|power line|grid)\b|\btransmission lines?\b/i; // prettier-ignore
export const TECH = [
  ["Solar", SOLAR],
  ["Wind", WIND],
  ["Battery storage", BATTERY],
  ["Transmission line", LINE],
];
const OWN_USE =
  /\bWWTP\b|wastewater|building solar|signage|\bmural\b|(cost|power) adjustment|\brelay\b|energy fund\b|pay request|water tower|setbacks? (from|relative to) electric\w* transmission|transmission lines? setback|solar ready code|power distribution easement|remov(al|e|ing) (of )?(the )?wind|abandonment of|\bminutes\b|MOSS 300|battery emergency storage|bridge replacement|assignment of easements|economic development (incentive|agreements?\b)|technical support|geotechnical|energy service agreement|closed session to|storage agreement\.|agreements$|lease, contract|solar projects update|water supply land|trail realign|on-site solar|storm ?water control|drainage facility|farm subdivision|municipal\/|afforestation|residential code|utility easement an existing|PV project|solar (isle|road|valley|shelter|consultant|united|status|incentives|initiative|narrative|draft|webinar)|bigbelly|community solar pro|interconnection|energy services contract|energy efficiency|leaseback|joint occupancy|recreation center|treatment plant|metra|housing authority|reserve policy|budget and appropri|funding resolution|(city|town|county|school|municipal)( hall)? solar|solar array|panels?\b|on town property|aces up|solarapp|portable solar|plug-in|botanic|art\b|transmission line (breakers|discussion|communication)|building code|energy code|energy conserv|\bair pollution|letter of intent|memorandum of understanding|water transmission|water main|sewer|force main|gas transmission|transmission (repair|fluid|rebuild)|vehicle|street ?light|lights?\b|lighting|bus shelter|roof(top)?\b|carport|canop(y|ies)|speed|signs?\b|irrigation|compactor|eclipse|power purchase|purchase (of|order)|\bPPA\b|net metering|subscription|rebate|group purchas|solarize|grow solar|grant\b|loan|bonds?\b|maintenance|monitoring|repairs?\b|remove hail|installation (of|at|on)|install\b|municipal building|city buildings?|public buildings?|school|library|airport hangar|fire station|police|college|webpage|website|proclam|fuel (factor|recon)|rider\b|rate (case|change|increase)|tariff|bid (no|#)|invitation to bid|task order|change order|consulting|professional services|engineering services|appoint|training|new year|historic|certificate of appropriateness|residence|residential (solar|rooftop)|homeowner|surplus|capital improvement|fleet|feasibility|dues|carbon|energy trade|cost recovery|pest|calendar|collateral|SolSmart|permit fees?|customer|consent to assignment|accumulation of debris|transmission service|circuit breaker|security gate|solar observatory|\bDWSRF\b|lake .{0,40}transmission|new telecommunications towers|participate in community solar|multi-site solar|donation|new revenue from|delinquent|waiver of penalt|construction contract|initiative updates|\/ ?APN \d/i;
// A use permit for a power facility lists fences, lights and signs too; those words do not make it
// a government's own equipment.
const PERMITTED = /(?=.*\b((special |conditional )?use permits?|1041 permit|planning permit)\b)(?=.*\b(solar (photovoltaic |electric |energy )?(generat\w+|facilit\w+|project|farm|field)|generation \(solar|(BESS|battery energy storage)|wind (farm|energy)|\d+ ?kV))/i; // prettier-ignore
const MORATORIUM = /moratori(um|a)/i;
const RULES =
  /restrictions$|text amendment|^ORD-|fee schedule|road use fees|public hearing on solar farms|(zoning|land use|development|county|city|town|municipal|unified) (code|ordinance|regulations?|bylaws?)|\bordinance\b|local law|regulations?\b|\bbylaws?\b|\bUDO\b|\bLDC\b|standards|siting (rules|ordinance|requirements)|overlay|chapter \d/i;
const PETITION =
  /certificate of convenience|\bCCN\b|road use|special use|conditional use|site plan|rezon/i;
const SITING = /siting|rezon|site plan|special use|conditional use|road use|host agreement|decommission|solar (farm|facilit|energy (facilit|system|project))|utility[- ]scale|commercial (solar|wind)|(solar|wind|storage|BESS|energy|power)[^.;]{0,20}\b(LLC|L\.L\.C|projects?)|wind (farm|turbine|project|energy)|batter(y|ies)|\bBESS\b|energy storage|agrivoltaic|transmission|\d ?MW\b/i; // prettier-ignore
const POSITION =
  /\b(oppos\w+|support(ing|s)?\b|urg(e|ing)|letter|legislat\w+|lobby|comment|interven\w+|position|public (service|utilit\w+) commission|\bPUC\b|local control|siting board|request(ing)? (that )?(the )?(state|commission))\b/i;
const PROJECT =
  /\b(LLC|L\.L\.C|project|farms?|facilit(y|ies)|site plan|special use|conditional use|permit|application|host agreement|road use|agreement|easement|decommission\w*|\d+ ?-?kV|\d+ ?MW|line|substation|SUP|CUP|PILOT)\b/i;

/** What the government itself signs or writes into its own code is no position on somebody else's. */
const ITS_OWN = /zoning text amendment|to enter into|engagement letter|\b(temporary|utility) easement|with (the )?support of (the )?(mayor|council)/i; // prettier-ignore
/** "Sample Battery Energy Storage System 12 Main Ave": a project under its own name. */
const SITE =
  /^(\d+ )?(?!(solar|battery|wind|energy|the|new|proposed|commercial|discuss\w*|local|review|update)\b)[a-z]+( [a-z]+)? (solar|battery|wind|BESS)\b/i;

/** The words each kind's label stands on: without them the title does not name the kind. */
export const NAMED = {
  rules: /zoning|siting|ordinance|\bORD-\d|\bcode\b|regulat|\brules?\b|by-?law|local law|standards|text amendment|land use element|\bpolicy\b/i,
  position: /oppos|support|letter|position|comment|\burg(e|ing)\b|interven|lobby|complaint/i,
  discussion: /discuss|presentation|\breports?\b|\bupdates?\b|overview|work ?(shop|session)|^review of/i,
}; // prettier-ignore
/** A talk about a project, with nothing in the title for the meeting to decide on it. */
const TALK = /discussion (of|regarding|about)|\bpresentation\b|\bupdate\b/i;
const TO_DECIDE = /agreement|permit|application|hearing|approv|petition|consider|request|resolution|certificate|site plan|\bLLC\b/i; // prettier-ignore
/** "Energy storage" is not always a battery: the cell keeps the record's own word. */
export const SAYS_BATTERY = /batter(y|ies)|\bBESS\b/i;
const NO_TECHNOLOGY = "not named in the record";

export const KINDS = {
  moratorium: "Moratorium",
  rules: "Zoning or siting rules",
  project: "Project: review, permit or agreement",
  position: "Position on state rules or an outside project",
  discussion: "Presentation, report or discussion",
  not_named: NOT_NAMED,
};

export default {
  id: "energy-siting",
  prefix: "es",
  // For the TOPICS entry in core/src/topics.ts, once the principal approves the page.
  page: {
    slug: "energy-siting",
    title: "Where solar, wind, batteries and power lines go",
    summary:
      "This is a list of local government agenda items about where solar, wind, battery storage and transmission projects may go: moratoriums, zoning rules and named projects.",
  },
  title: "Where energy projects go",
  definition:
    "Agenda items whose title names solar, wind, battery storage or electric transmission lines as something to be sited: moratoria, zoning rules, and named projects. A government's own panels, power purchases and equipment contracts are left out.",
  categories: KINDS,
  detail_labels: { technology: "Technology" },
  limits: [
    "A project listed only under a company or a case number, without the words solar, wind, battery or transmission, is missed.",
    'For some projects the only sign of the technology is the company\'s name, such as "Sample Solar LLC". We then say that the technology is not named in the record.',
    "A vote on a road use or easement agreement is not approval of the project itself.",
  ],
  // An assessment appeal is about a tax value, not a site; a school body talks of its own panels.
  skip_body:
    /assessment appeals|\bschool (committee|board|building)|board of education|^education$/i,
  near: /\b(substation|renewable|megawatt|\bMW\b|energy (facilit|project|system)|utility[- ]scale|generation facilit)/i,
  record_kinds: { talk: "discussion", motion: [[/\blocal law\b|\bzoning\b/i, "rules"]] },
  classify(name) {
    // Battery storage is "BESS"; "Bess" is a name, unless a project follows it.
    const title = name.replace(
      /\bBess\b(?! ([Ss]pecial|[Pp]roject|[Ss]torage|[Ff]acility|[Ee]nergy|[Ss]ystem|[Ss]ite|LLC))/g,
      "",
    );
    // What a rule says it does not cover is not what it is about.
    const covers = title.replace(/[^.]*\bdoes not include\b[^.]*/gi, " ");
    const found = TECH.filter(([, re]) => re.test(covers));
    if (!found.length || /\bminutes\b/i.test(title)) return null;
    const permitted = PERMITTED.test(title);
    if (OWN_USE.test(title) && !permitted) return null;
    const said = withoutCompanies(covers);
    const technology = found.filter(([, re]) => re.test(said) || /agrivoltaic/i.test(said));
    const detail = {
      technology:
        technology
          .map(([n]) =>
            n === "Battery storage" && !SAYS_BATTERY.test(said) ? "Energy storage" : n,
          )
          .join("; ") || NO_TECHNOLOGY,
    };
    const focus = MORATORIUM.test(title) ? MORATORIUM : found[0][1];
    const kind = MORATORIUM.test(title)
      ? "moratorium"
      : permitted
        ? "project"
        : POSITION.test(title) &&
            !ITS_OWN.test(title) &&
            !PETITION.test(title) &&
            !/\bLLC\b/.test(title)
          ? "position"
          : RULES.test(title) && !/\b(LLC|L\.L\.C|special use|conditional use|site plan)\b/i.test(title) // prettier-ignore
            ? "rules"
            : PROJECT.test(title) || PETITION.test(title) || SITE.test(title)
              ? "project"
              : "discussion";
    // A bare "solar update" is as likely about the government's own roof as about siting.
    const bare = kind === "discussion" || kind === "project";
    if (bare && !SITING.test(title)) return null;
    const other = kind === "position" && /\bproject\b/i.test(title) ? "project" : "discussion";
    if (kind === "project" && TALK.test(title) && !TO_DECIDE.test(title))
      return { kind: "discussion", focus, detail };
    const named = [kind, other].find((k) => !NAMED[k] || NAMED[k].test(title));
    return { kind: named ?? "not_named", focus, detail };
  },
};
