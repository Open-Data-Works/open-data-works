// Topic 2: contracts without competitive bidding. The title itself must say so. Neutral wording:
// "described as sole source on the agenda", never "avoided bidding".
export const SOLE = /\b(sole|single)[- ]sourc(e|ed|ing)\b/i;
const BETWEEN = "(?:(?:of|the|all|any|its|a|an|formal|competitive|public|sealed|technical|customary|normal|standard|usual|city'?s?|county'?s?|town'?s?|village'?s?|township'?s?|state|local|section|requirements? (?:of|for)|procurement|purchasing|procurement code|and|advertising|advertisement|quote|quotation|written) ){0,7}"; // prettier-ignore
const WHAT = "(?:bid(?:s|ding)?\\b(?! (?:no\\b|#|\\d|bond|award))|competitive\\b|procurement (?:process|requirement|code|polic|procedure|rule)|purchasing (?:process|requirement|polic|procedure|code|ordinance)|request for (?:proposals?|qualifications)|rfp|solicitation)"; // prettier-ignore
export const WAIVE = new RegExp(`\\bwaiv(?:e|es|ed|ing|er|ers)\\b,? ${BETWEEN}${WHAT}`, "i");
export const EXEMPT =
  /\b(competitive )?(bid|bidding|procurement|solicitation|purchasing)( \w+){0,2} (waivers?|exemptions?|exceptions?)\b|\bexempt(ed|ion|ions)? from (the )?(\w+ ){0,4}(bid|bidding|competitive|procurement|solicitation)|exceptions? to (public|competitive) bidding|bypass (the )?(\w+ ){0,2}bid/i;
export const WITHOUT =
  /\bnon-?competitive(ly)?\b|\bwithout (the )?(\w+ )?(competitive|formal|public) (bid|bidding|solicitation|advertis\w+)|\bwithout (bid|bidding)\b/i;
const NOT_THIS =
  /\bexempt and labor class|\bcivil service\b.*non-?competitive|\bsingle source,? inc\b|^\W*notice of purchasing policy exceptions|\bminutes\b|^waiver of bid request ?- ?(highway|airport|land and water|clerk of courts|sheriff)$|^approval to waive procurement process$|using competitively bid|correct the exemption type|upcoming invitations? for bids|bid bond|waiv\w+ [^.;]{0,60}(irregularit|informalit|technicalit|minor|defect)|calling for bids|call for bids|reject\w* (all )?bids|\badd [^.;]{0,60}bid waiver list|non-?competitive [^.;]{0,90}\bgrant\b|non-?competitive (flex pool|rates?)\b|non-?competitive (grant|fund|allocation|application|award of grant)|grants? [^.;]{0,40}non-?competitive|proclam|personnel rule|opioid|tax credit|LIHTC/i;
const RULES =
  /\b(amend\w*|revis\w+|updat\w+|adopt\w*) [^.;]{0,80}(purchasing|procurement) (code|polic\w+|ordinance|manual|procedures?)|report (of|on) (all )?(sole|emergency)|informing [^.;]{0,60} of waivers granted|overview of requested|quarterly|annual (list|report)|list of/i;

/**
 * The text without amounts that are not the purchase's own: the limit of the law or policy it is
 * exempt under, a floor, the old and new totals of an increase, and money moved into a budget.
 */
const NOT_ITS_OWN = [
  /\bpurchases (which )?(do(es)? not exceed|under|over|above) \$[\d,.]*\d/gi,
  /\bthreshold of [\w ]{0,40}\(?\$[\d,.]*\d/gi,
  /\b(in excess of|exceed(s|ing)?( an)? annual vendor total amount of( [a-z]+){1,8}) ?\(?\$[\d,.]*\d/gi,
  /\bfrom \$[\d,.]*\d to \$[\d,.]*\d/gi,
  /\bappropriate \$[\d,.]*\d from\b/gi,
];
export const ownAmounts = (text) => NOT_ITS_OWN.reduce((t, re) => t.replace(re, " "), String(text));

export const KINDS = {
  sole_source: "Described as sole source or single source",
  waiver: "Bidding waived, or an exemption from it",
  non_competitive: "Described as non-competitive",
  rules: "Rules or reports on such purchases",
};

export default {
  id: "no-competitive-bidding",
  prefix: "nb",
  // For the TOPICS entry in core/src/topics.ts, once the principal approves the page.
  page: {
    slug: "contracts-without-bidding",
    title: "Contracts described as sole source or bids waived",
    summary:
      "This is a list of local government agenda items whose titles describe a purchase as sole source, or waive competitive bidding for it.",
  },
  title: "Contracts without competitive bidding",
  definition:
    "Agenda items whose title says a contract, purchase or sale is sole source or single source, waives or is exempt from competitive bidding, or is non-competitive. State and local law allow this in many cases, such as when only one company makes a part.",
  categories: KINDS,
  detail_labels: {},
  limits: [
    "Only items whose title says so are listed. Many governments put it in the staff report or not on the agenda at all, so a government with many items here may simply write fuller titles.",
    "An amount is what the quote states. None is given when the quote leaves out one of several. It can be an increase, a yearly figure or a limit, not the price paid.",
    "Places label these purchases in different ways, so counts cannot be compared between places, and the amounts are not added up.",
  ],
  near: /\b(emergency (purchase|procurement)|only (vendor|source|provider)|proprietary|cooperative (purchas|contract)|piggyback|professional services)\b/i,
  // What is bought, and from whom: a cut quote must still say it.
  subject:
    /\b(agreements?|contracts?|purchas(e|es|ing)|amendments?|orders?)\b[^.;]{0,30}?\b(with|from|to|for|of|by)\b(?! (the|this|an?) (competitive|bid|county|city|requirement))/i,
  own_amounts: ownAmounts,
  classify(title) {
    if (NOT_THIS.test(title)) return null;
    const re = [SOLE, WAIVE, EXEMPT, WITHOUT].find((r) => r.test(title));
    if (!re) return null;
    const kind = RULES.test(title)
      ? "rules"
      : re === SOLE
        ? "sole_source"
        : re === WITHOUT
          ? "non_competitive"
          : "waiver";
    return { kind, focus: re, detail: {} };
  },
};
