// The label rule as a test: every label a topic page shows must be named in the record. For each
// topic, the words a label stands on; a shown row whose published titles hold none of them is a
// guess. `trackers.mjs build` stops on one in a topic with a rules module; `trackers.mjs labels`
// lists them for any topic. A floor: a word can stand there and mean something else, so the
// readers of a check still get the rule in words.
import ai, { NAMED as AI } from "./topic-candidates/government-ai.mjs";
import * as energy from "./topic-candidates/energy-siting.mjs";
import * as housing from "./topic-candidates/housing-rules.mjs";
import immigration, { NAMED as IMMIGRATION } from "./topic-candidates/immigration-enforcement.mjs";
import * as bids from "./topic-candidates/no-bid.mjs";
import * as claims from "./topic-candidates/settlements.mjs";
import { kindFromRecord, withoutCompanies } from "./topic-candidates/steps.mjs";

const RECORD_KINDS = {
  "government-ai": ai.record_kinds,
  "energy-siting": energy.default.record_kinds,
  "immigration-enforcement": immigration.record_kinds,
};

/** The label itself says that nothing is named, or stands on the vote and not on the title. */
const CLAIMS_NOTHING = null;
const RULES = /ordinance|\bcode\b|zoning|siting|regulat|\brules?\b|by-?law|local law|standards?|requirement|amend|revis|modif|text change|definition|special use|rezon|classification|administrative delay|polic(y|ies)|guideline|moratori|legislation|chapter|article|overlay|land use|conditional use|\bUDO\b|\bLDC\b|comprehensive plan|prohibit|restrict|\bbill\b/i; // prettier-ignore
const TALK = /discuss|stud(y|ies)|presentation|\breports?\b|\bupdates?\b|overview|work ?(shop|session)|briefing|committee|commission|task force|working group|resolution|letter|statement|position|support|oppos|\burg(e|ing)\b|request|consider|review|information|town hall|forum|hearing|mor[ai]tori|session|training|research|survey|communication|recommend|seminar|event|\bban\b|legislation|question and answer|\btour\b|\bpolicy\b|deep dive|\bto appear\b|expressed/i; // prettier-ignore
const DEAL = /agreement|contract|memorand|\bM\.?O\.?[AU]\.?\b/i;
const ANY_BID = [bids.SOLE, bids.WAIVE, bids.EXEMPT, bids.WITHOUT];
const technologies = Object.fromEntries(energy.TECH);

export const LABEL_WORDS = {
  "government-ai": {
    category: { ...AI, board: /board|committee|task force|working group|commission|council|panel/i, not_named: CLAIMS_NOTHING }, // prettier-ignore
  },
  "energy-siting": {
    // What a company is called does not say what is built, so its name is taken out first.
    text: withoutCompanies,
    category: {
      ...energy.NAMED,
      moratorium: /moratori/i,
      project: /project|farm|facilit|permit|agreement|site plan|petition|application|easement|system|transmission|\bBESS\b|solar|storage|rezon|\b(SUP|CUP|PUD)\b|certificate/i,
      not_named: CLAIMS_NOTHING,
    }, // prettier-ignore
    detail: {
      technology: {
        ...technologies,
        "Battery storage": energy.SAYS_BATTERY,
        "Energy storage": /energy storage/i,
        "not named in the record": CLAIMS_NOTHING,
      },
    },
  },
  "immigration-enforcement": { category: { ...IMMIGRATION, not_named: CLAIMS_NOTHING } },
  "housing-zoning": {
    category: {
      short_term_rentals: [housing.STR, housing.STR_RULE],
      short_term_other: housing.STR,
      accessory_units: housing.ADU,
      middle_housing: /duplex|triplex|plex(es)?\b|two[- ]unit|lot split|middle housing|missing middle|cottage/i,
      parking: /parking/i,
      affordable_rules: housing.INCLUSIONARY,
      housing_plan: /housing (element|plan|production plan)|fair share plan|pro-?housing/i,
      code_rewrite: [/zoning|development|land use/i, /re-?writ|overhaul|updat|moderniz|revis|new|comprehensive/i], // prettier-ignore
      residential_rules: housing.HOMES,
    }, // prettier-ignore
  },
  "no-competitive-bidding": {
    category: {
      sole_source: bids.SOLE,
      waiver: [/waiv|exempt|exception|bypass/i, /bid|competitive|procure|purchas|solicit|\bRFP\b|request for/i], // prettier-ignore
      non_competitive: bids.WITHOUT,
      rules: ANY_BID.map((re) => re.source).join("|"),
    },
  },
  settlements: {
    category: {
      police_jail: claims.POLICE,
      vehicle: claims.VEHICLE,
      injury: claims.INJURY,
      property: claims.PROPERTY,
      contract: claims.CONTRACT,
      not_said: CLAIMS_NOTHING,
    },
  },
  "data-centers": {
    category: {
      moratorium_adopted: /mor[ai]tori|\bpaus|temporar|interim|suspen|halt|\bdelay\b/i,
      moratorium_proposed: /mor[ai]tori|\bpaus|temporar|interim|suspen|halt|\bdelay\b/i,
      moratorium_ended: /moratori|\bpaus/i,
      rules: RULES,
      project_approved: CLAIMS_NOTHING,
      project_rejected: CLAIMS_NOTHING,
      project_withdrawn: CLAIMS_NOTHING,
      project_in_progress: /project|agreement|permit|application|site plan|rezon|zone change|planned|develop|annex|variance|request|campus|proposed|appeal|petition|\bCUP\d*|legal action|court|apprais|emergency|FAQ|\bLLC\b|\bInc\b/i, // prettier-ignore
      closed_or_code_name: /project|closed|executive|551\.|confidential/i,
      nda_rule: /non-?disclosure|confidential|\bNDAs?\b/i,
      discussed: TALK,
    },
  },
  "tax-incentives": {
    category: {
      deal: /agreement|contract|project|abat|grant|\bLLC\b|\bInc\b|exempt|incentive|bond|develop|payment|application|credit|\bPILOT\b|\bTIF\b|increment|plan|certificate|nominat|\bzone\b/i,
      district: /district|\bTIF|\bTID\b|\bTIRZ\b|zone|\barea\b|increment|project plan|\bplan\b/i,
      policy: /polic(y|ies)|program|\bplan\b|guideline|criteria|strateg|ordinance|\bact\b|rules|report|stud(y|ies)|legislation|\bbill\b|principles|framework|handbook|standards|overview|review|analysis|factors|chapter|opt(ing)? out|referendum|revis|proposal|understanding/i,
      nda_rule: /non-?disclosure|confidential|\bNDAs?\b/i,
      closed_or_code_name: /project|closed|executive|551\.|confidential|private|deliberat|negotiat|legal briefing|143-318/i,
      terminated: /terminat|revo(k|c)|rescind|cancel|end(ing)?\b|repeal|dissol|clawback|default|release|remov|rever/i,
    }, // prettier-ignore
    detail: {
      instrument: {
        "Tax increment or reinvestment district": /increment|\bT\.?I\.?[FD]\b|\bTIRZ\b|\bTIFs?\b|\bTAD\b|reinvestment zone|allocation district|\bURA\b|redevelopment|urban (renewal|revitali[sz]ation)|reinvestment/i, // prettier-ignore
        "Grant or incentive agreement": /grant|incentive|agreement|rebate/i,
        "Tax abatement": /abat|revitali[sz]ation/i,
        "Incentive, kind not named": CLAIMS_NOTHING,
        "Community Reinvestment Area or other exemption":
          /reinvestment|\bCRA\b|exempt|abat|revitali[sz]ation/i,
        "Payment or fee in lieu of taxes": /in[- ]lieu|\bPILO?Ts?\b|\bFILOT\b/i,
        "Texas Chapter 380 or 381 agreement": /\b38[01]\b/,
        "Brownfield plan": /brownfield/i,
        "Enterprise zone": /enterprise|\bEZ\b/i,
        "Revenue bonds": /bonds?\b/i,
        "Tax credit": /credit/i,
      },
    },
  },
  "opioid-settlements": {
    category: {
      allocation: /allocat|appropriat|award|agreement|contract|expend|spend|\bfund|budget|purchas|grant|payment|\buse\b|\$|distribut|amend/i,
      participation: /participat|settle|join|sign|release|agreement|subdivision/i,
      plan: /plan|program|polic|process|guideline|criteria|priorit|strateg|recommend|application|request for|framework|\buses?\b|project|budget|proposal/i,
      committee: /committee|board|commission|council|task force|appoint|advisory|working group|coalition/i,
      report: /report|updat|presentation|overview|review|discuss|briefing|audit|evaluat|proposal|notice/i,
      funds_in: /accept|receiv|receipt|appl(y|ication)|grant|revenue|deposit|proceeds|appropriat|budget|recogni|transfer|certification|purchase order/i,
      litigation: /litigat|lawsuit|closed|executive|legal|\bv(s)?\.|complaint|suit\b|counsel|attorney|bankruptcy|case|defendant/i,
      fund_transfer: /transfer/i,
    }, // prettier-ignore
  },
  "surveillance-technology": {
    category: {
      contract_new: /agreement|contract|purchas|procure|award|acqui|\bbuy|lease|subscription|memorand|quote|\bbid\b|proposal|\$|service order|sole source|install|\bbids\b/i,
      contract_renewal: /renew|amend|exten(d|sion)|continu|change order|addend|increase|modif|expan|updated|additional year/i,
      funding_grant: /grant|budget|fund|appropriat|payment|pay\b|\$|donat|award|expend|invoice|reimburs|measure p|sales tax|cost|program/i,
      data_sharing: /shar|agreement|memorand|\bMO[AU]\b|interlocal|intergovernmental|access|mutual aid/i,
      policy_rules: /polic(y|ies)|ordinance|\brules?\b|regulat|\bcode\b|resolution|guideline|procedure|standards?|legislation|\bbill\b|\bact\b|restrict|prohibit|chapter|by-?law|oversight|protocol|safeguard|controls|privacy/i,
      ban_or_end: /\bban|paus|terminat|prohibit|suspen|discontinu|moratori|cancel|\bend(ing)?\b|remov|deactivat|ceas|not renew|repeal|resci(nd|ssion)|halt|stop|disabl|revo(k|c)|cessation|refrain|oppos/i,
      oversight_review: /report|audit|review|oversight|annual|impact|evaluat|assessment|survey|inventory|transparen|advisory board|task force|investigat|penetration test|safeguard|hearing|civil rights/i,
      discussion: CLAIMS_NOTHING,
      other_resolution: /resolution|resolv/i,
    }, // prettier-ignore
    detail: {
      technology: {
        "License plate readers": /licen[sc]e[- ]plate|\bA?LPRs?\b|\bANPR\b|plate (read|recognition)|license reader|flock/i, // prettier-ignore
        Drones: /drones?|unmanned|\bs?UAS\b|\bUAVs?\b|\bDFR\b|aerial/i,
        "Surveillance technology in general": /surveil|technolog/i,
        "Real-time crime center or police analytics": /real[- ]?time|crime center|\bRTCC\b|analytic|fusus|predictive|intelligence|palantir|platform|crime analyst/i, // prettier-ignore
        "Facial recognition": /facial|face (recognition|surveillance)|clearview|biometric/i,
        "Gunshot detection":
          /gun ?shot|shot ?spotter|soundthinking|acoustic|gunfire|shots? detect/i,
        "Surveillance cameras": /camera|video|cctv/i,
        "Cell-site simulator": /cell[- ]site|stingray|simulator/i,
      },
    },
  },
};

/** Labels a person read against the record though no listed word stands there, with the words that do. */
export const READ_LABELS = {
  "hz-1215": "names an in-lieu fee, paid instead of building affordable homes",
  "hz-1115": "a change to a contract for work on the land use code",
  "es-0298": "names new solar projects that are proposed",
  "es-0413": "more time for a named battery project's application, with its case numbers",
  "im-0067": "asks to apply for a federal program's money",
  "se-0107": "a prime contractor's claim over the construction of a road",
};

const holds = (words, text) =>
  [words].flat().every((w) => (w instanceof RegExp ? w : new RegExp(w, "i")).test(text));

/** What a row's labels claim that none of its titles names, as plain sentences. */
export function labelProblems(topic, row, titles) {
  const words = LABEL_WORDS[topic];
  if (!words) throw new Error(`${topic}: no label words (topic-labels.mjs)`);
  if (READ_LABELS[row.id]) return [];
  // A kind read from the heading or the motion must stand in those words, kept with the row.
  if (["heading", "motion"].includes(row.label_from)) {
    const { label_from: from, label_words: w } = row;
    const named = kindFromRecord(RECORD_KINDS[topic], { heading: from === "heading" ? w : "", motion: from === "motion" ? w : "" }); // prettier-ignore
    return named?.kind === row.category
      ? []
      : [`kind "${row.category}" is not named in the ${from}`];
  }
  const text = titles.join(" \n ");
  const said = words.text ? words.text(text) : text;
  const problem = (list, value, what) => {
    if (!list || !Object.hasOwn(list, value))
      throw new Error(`${topic}: no label words for ${what} "${value}" (topic-labels.mjs)`);
    // The kind may stand in a company's name; the technology may not.
    const where = what === "kind" ? text : said;
    return list[value] === CLAIMS_NOTHING || holds(list[value], where)
      ? []
      : [`${what} "${value}" is not named`];
  };
  return [
    ...problem(words.category, row.category, "kind"),
    ...Object.entries(words.detail ?? {}).flatMap(
      ([key, list]) =>
      String(row.detail?.[key] ?? "").split("; ").filter(Boolean).flatMap((v) => problem(list, v, key)), // prettier-ignore
    ),
  ];
}
