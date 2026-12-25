// Topic 6: what local governments paid to settle claims and lawsuits. The official title is shown
// as published; the kind is only what the title itself says the case was about.
const SETTLES =
  /\b(settl(e|es|ed|ing|ements?)|compromise and release)\b(?! (statement|house|agent|date|road|street|drive|park))/i;
/** The settlement is of a claim or a case, not of an account. */
const OF_A_CASE =
  /\b(claims?|claimants?|law ?suits?|litigation|suit|civil (action|case|rights)|(the )?case of|case (no|number|styled|[\w-]*\d[\w-]*)|cause no|docket|court|plaintiffs?|v|vs|versus|et al|bodily injury|in the matter of|liability|damages)\b/i;

const NOT_THIS = [
  // Workers' compensation (also by its file number), minors, a person's health.
  /\bwork(er|m[ae]n)['’]?s?['’]? comp|\bindustrial (commission|claim)|\bWC-?\d|\d\dWC\d/i,
  /\bminor(['’]?s)?\b(?! (street|subdivision|amend))|\binfants?\b|\bnatural guardian\b|\bnext friend\b|\bM\.?N\.?G\.? |\bA\/?N\/?F\b|\bguardian ad litem\b|\bchild(ren)?['’]s home\b|\bchild victims?\b|\bCVA\b|-DOE\b/i,
  /\b(medical|psychiatric|mental) (condition|treatment|malpractice)\b|\bdisability retirement\b/i,
  // National cases that pay the governments: another topic, or money received.
  /\bopioid|\bopiate|\bjuul\b|\bpurdue\b|\bsackler|\bmallinckrodt|\bremnant defendants?|\balbertsons\b|\bamerisourcebergen\b|\btobacco\b|\bPFAS\b|\baqueous film|\bsocial media\b/i,
  // Taxes and assessments. Connecticut's tax appeals carry the docket code HHB.
  /\bcertiorari\b|\btax(es)? (settle|appeal|collect|matter|court|grievance|refund)|\btax\b.{0,30}\bsettlement|settle\w*.{0,30}\btax(es)?\b|\bassess(or|ment)s?\b|\bBAA\b|\bboard of equalization\b|\bproperty valuation\b|\bHHB\b/i,
  // Land.
  /\bEMD\d|\badministrative settlement\b|\bright[- ]of[- ]way\b|\beminent domain\b|(?<!inverse )\bcondemn\w*|\d\dED\d|\bparcel (no|number|id|\d)|\bpurchase (and sale|agreement)\b|\bland acquisition\b|\bacquisition of\b|\beasements?\b|\bconvey real estate\b|\blease agreement\b|\bsite plan\b|\bannual compliance\b/i,
  // Paying a supplier, closing a contract, or a contract that only mentions settling.
  /\b(full )?compensation for (the )?(goods|services|products)|\bprovide settlement and full\b|\bto provide full compensation\b|\baddendum to\b.{0,80}\bsettlement agreement\b|settlement of said contract|\bfinal payment\b.{0,60}\bcontract\b|\baccepting the work of\b|\boutstanding (fees|invoices)\b|\bsettlement of professional services\b|\bservices (agreement|contract) with\b|\bsupplemental agreement\b/i,
  // Money coming in, and debts to the government.
  /\baccepting funds\b|\bwill recover\b|\breimbursement claim\b|\bacceptance of (property damage settlement|settlement of \$)|\bclaim by [\w ]{2,30}county against\b|\bdamages? (caused )?to (a|the county['’]s) (water main|wastewater)|\bsettlement (proceeds|funds?|revenues?)\b|\baffirmative claims\b|\bpayment to the (city|county|town) of\b|\b(accept\w*|receiv\w*|deposit\w*)\b.{0,60}\b(payments?|proceeds|check|settlement from|funds)\b|\binsurance (companies )?settlement\b|\bpayable to the (county|city)\b|\bcode (enforcement|cases?)\b|\bliens?\b|\bsubmit a claim\b/i,
  /\baccept the sum of\b|\b(city|county|town) of [\w ]{2,30}['’]s claim for\b|\bdamaged (a|the) [\w ]{2,30} owned by the (city|county|town)\b/i,
  // Lists, rules, budget moves and reports about settlements.
  /\b(approv\w+ (of )?(the )?|meeting )minutes\b|\bminutes (of|from|for)\b|\breports? (of|on|regarding)\b.{0,40}\bsettle|\binformational report\b|\bsummary of contracts\b|\ball settlements\b|\bsettlement authority\b|\btown attorney to (initiate|settle)\b|\bclaims fund special\b|\bprospective litigation settlement|\bprocess and procedure\b|\bpolicy on settlement\b|\bpublic service commission docket\b|\bretention of (outside|special) counsel\b|\bindigent medical\b|(\| Amount: .*){2}|\b(request )?transfer from\b|\b(quarterly|monthly|annual) .{0,30}\bsettle|\bno fiscal impact\b|\bsettlement (program|conference)\b|\bcollective bargaining\b|\b(wage|labor) (settlement|relations)|\bunion\b|\belection results\b|\brationale for prior statements\b/i,
];
/** An offer, or a refusal, pays nothing. */
const ONLY_AN_OFFER =
  /\boffer of judgment\b|\b(make|making|approve|extend) (a |an )?(settlement )?offer\b|\bnuisance threshold\b|\b(declin|reject)\w*\b.{0,60}\b(settle\w*|offer|proposal)|\bto negotiate\b|\bcancell?ed\b/i;
/** A closed session to talk about a case settles nothing, unless it asks for the approval too. */
const CLOSED =
  /\b(executive|closed) (session|meeting)|\bconsult\w* with\b.{0,30}\b(attorney|counsel)\b|\blegal advice\b|\bconference with legal\b|\bconfidential communications\b|\b551\.071\b|\btrial or settlement strategy\b|\battorney.client\b|\bshade meeting\b|\bpursuant to (A\.?R\.?S|MCL)\b/i;
const APPROVES =
  /\b(approv\w+|authoriz\w+|ratif\w+|enter into|execute)\b.{0,60}\b(settle\w*|compromise)/i;

const PLACE =
  /\b((city|county|town|village|township|borough|parish) of( the)? [\w.' ]{2,30}|[\w.']+ (county|parish|township))((,)? (florida|texas|missouri)|( board of)?( county)? commissioners|\s+flood control district)?$/i;
/** The other side of the case, without the court it is in. */
const OTHER_SIDE = /,| case | et al/i;
const BODY = /\b(city|county|town|village|township|borough|parish|school district|board of)\b/i;
/** Whether the caption's first side is a government and the other side is not: it is the one suing. */
export function governmentSues(title) {
  const m = /^(.*?),?\s+(?:v|vs|versus)\.?,?\s+(.*)$/i.exec(title);
  return (
    m !== null && PLACE.test(m[1].trim()) && !BODY.test(m[2].split(OTHER_SIDE)[0].slice(0, 60))
  );
}

// Only what the title says outright. A party's name ("Dallas Police Association") is not a subject.
export const POLICE =
  /\b(police (department|officers?|chief)|sheriff(['’]?s)?\b(?! sale)|jail|detention (center|facility|officer)|department of (safety|corrections)|correction(s|al)? officers?|inmate|excessive force|false arrest|wrongful (arrest|conviction|imprisonment))\b/i;
export const VEHICLE =
  /\b(vehicle (accident|collided)|city[- ]driven vehicle|motor vehicle|city (vehicle|truck|bus)|auto(mobile)? (accident|incident|liability|bodily)|car accident|collision|traffic accident|personal injury protection|PIP claim)\b/i;
export const INJURY =
  /\b(bodily injur\w*|personal injur\w*|wrongful death|slip(ped)? and f[ae]ll|trip(ped)? and f[ae]ll|fall down)\b/i;
export const PROPERTY =
  /\b((personal )?property (damages?|claims?)|damages? to (private |the |a |his |her |their )?(property|home|house|building|roof|vehicle)|water damage|flood(ing)? damage|sewer (backup|back-up))\b/i;
export const CONTRACT =
  /\b(breach of contract|contract (dispute|claim)|construction (claim|dispute|defect)s?)\b/i;

export const KINDS = {
  police_jail: "Police, sheriff or jail named in the title",
  vehicle: "Vehicle accident or vehicle liability claim",
  injury: "Injury or death",
  property: "Damage to property",
  contract: "Contract or construction dispute",
  not_said: "The title does not say what the case was about",
};

export default {
  id: "settlements",
  prefix: "se",
  // For the TOPICS entry in core/src/topics.ts, once the principal approves the page.
  page: {
    slug: "claims-and-lawsuits",
    title: "Settlements of claims and lawsuits in local meetings",
    summary:
      "This is a list of what local governments put on their meeting agendas to settle claims and lawsuits. An item is not proof of payment.",
  },
  title: "Settlements of claims and lawsuits in local meetings",
  definition:
    "Agenda items to settle a claim or a lawsuit against a local government. Workers' compensation, cases about a child or a person's health, tax appeals, land purchases, payments to suppliers, opioid and other national settlements, and money the government received are left out.",
  categories: KINDS,
  detail_labels: { limit: "Amount is" },
  limits: [
    "For many items the record gives no result, so the list does not show what was paid.",
    "Many titles do not say what a case was about, so police and jail cases are undercounted here.",
    'Many titles give no amount. An amount can be a limit ("not to exceed") rather than the sum paid, and insurance may have paid part of it.',
    "Settling a case is not admitting fault. A title holds the claim's name, not what a court found.",
    "Places write these titles in different ways, so counts cannot be compared between places, and the amounts are not added up.",
  ],
  near: /\b(judg(e)?ment|compromise|release of (all )?claims|payment of claim|consent decree)\b/i,
  classify(title) {
    if (!SETTLES.test(title) || !OF_A_CASE.test(title)) return null;
    if (NOT_THIS.some((r) => r.test(title))) return null;
    if (ONLY_AN_OFFER.test(title) || governmentSues(title)) return null;
    if (CLOSED.test(title.replace(/\(note:.*/i, "")) && !APPROVES.test(title)) return null;
    const kinds = [
      ["police_jail", POLICE],
      ["vehicle", VEHICLE],
      ["injury", INJURY],
      ["property", PROPERTY],
      ["contract", CONTRACT],
    ];
    const kind = kinds.find(([, r]) => r.test(title))?.[0] ?? "not_said";
    const detail = /\$\s?\d/.test(title)
      ? { limit: /\b(not[- ]to[- ]exceed|up to|no more than|maximum)\b/i.test(title) ? "a limit" : "as stated" } // prettier-ignore
      : {};
    return { kind, focus: SETTLES, detail };
  },
};
