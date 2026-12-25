// Topic 1: rules on housing and zoning. Rules only: one parcel's rezoning, permit or variance is
// somebody's application, and its title often names the applicant.
export const ADU = /ancillary dwelling|accessory (dwelling|apartment|residential unit)|\bADUs?\b|granny flat|in-law (unit|suite)/i; // prettier-ignore
const MIDDLE = /urban lot split|two[- ]unit development|missing middle|middle housing|\b(duplex|triplex|fourplex|quadplex)(es)?\b|cottage (court|cluster|housing)/i; // prettier-ignore
export const PARKING = /(residential|housing|dwelling|off-?street|zoning|minimum) (\w+ )?parking (minimum|requirement|standard|ratio|regulation|reform|reduction)s?|parking (minimum|requirement|ratio|mandate)s?|(required )?minimum parking/i; // prettier-ignore
export const INCLUSIONARY = /below[- ]market[- ]rate|(on-site|required) affordable (housing|units)|affordable( housing)? set-?aside|set-?aside [^.;]{0,40}affordable|units affordable to|cash in lieu of units|\bin[- ]lieu (fees?|payments?)\b.*affordable (housing|units)|inclusionary|density bonus|affordable housing (ordinance|overlay|requirement|density|zoning|linkage|impact fee|standards)|mixed-income zoning|(housing|commercial) linkage fee/i; // prettier-ignore
export const STR = /(short|long)[- ]term rental|vacation rental/i;
/** The words the label "rules, fees and taxes" stands on. */
export const STR_RULE = /ordinance|\brules?\b|regulat|\bfees?\b|\btax|\bcode\b|licens|permit|polic(y|ies)|\bcap\b|limit|moratori|by-?law|amend|chapter|article|require|registration|local law|proposed changes/i; // prettier-ignore
const ELEMENT =
  /comprehensive housing plan|housing element|fair share plan|prohousing designation|housing production plan/i;
const REWRITE = /(zoning|land development|unified development|development|land use) (code|ordinance|regulations|bylaw|by-law|resolution)s?( \([A-Z]+\))? (comprehensive )?(re-?write|overhaul|update|modernization|revision)|(comprehensive )?(re-?write|overhaul|update|modernization) (of|to) (the |its |our )?([\w']+ ){0,4}(zoning|land development|unified development) (code|ordinance|regulations|bylaw)|new (unified development|zoning) (code|ordinance)|comprehensive (rewrite|zoning (code|ordinance) (update|rewrite))/i; // prettier-ignore
const CODE = /\b(zoning|land development|unified development|land use|development|municipal) (and \w+ )?(code|ordinance|regulations?|bylaws?|by-laws?|resolution)|text amendment|\bUDO\b|\bLDC\b|\bUDC\b/i; // prettier-ignore
export const HOMES = /\b(housing|dwellings?|multi-?family|single-family|two-family|townho(us|m)es?|apartments?|residential (density|development|uses?|units?|districts?|zones?|zoning|lots?)|live local act|manufactured homes?|tiny homes?|lot sizes?)\b/i; // prettier-ignore
const RULE = /\b(ordinance|code|zoning|bylaws?|by-laws?|regulat\w+|rules?|polic(y|ies)|program|standards?|resolution|moratorium|amend\w*|legislation|bill|requirements?|element|plan|article|chapter|licens(e|ing)|fees?|study|update|discussion|presentation|workshop)\b/i; // prettier-ignore

const ONE_SITE =
  /\bpetitioner: (?!(the )?(city|county|town|village|planning|staff))|(change of|changing the classification of the) zoning district|part of lots? |changing the zoning of|\bblock of\b|on behalf of|\brezon(e|es|ing)\b(?! (code|ordinance|rules|regulations|process))|zon(e|ing) (map )?chang(e|es)|zoning map|map amendment|(conditional|special) (use|exception|land use)|\bvariance|\bacres?\b|\blocated (at|on|in|north|south|east|west)|\bparcels?\b|\bAPN\b|\bTMS\b|site plan|\bplat\b|subdivision (final )?map|final map|\bappeals?\b|\bapplicants?\b(?!,? on behalf)|\bpetition(er)?s? (no|#|of|by)|planned (unit )?development|\bPUD\b|\bbuilding permit\b|design review|architectural review|\bblock \d|\blots? \d|\d+ [\w .]{2,30}\b(street|st|avenue|ave|road|rd|drive|dr|lane|ln|boulevard|blvd|way|court|ct|place|highway|hwy)\b|development agreement|release of lien|lien (for|related)|loan|bonds?\b|tax credit|\bLIHTC\b|grant agreement|sub-?recipient|transferring (certain )?property|\bappoint|modification|extension of time/i;
const OFF_TOPIC =
  /\binvoices?\b|\bfowl\b|\bpoultry\b|recycling|solid waste|school district impact fees?|^(?=.*(short[- ]term rental|accessory dwelling|below market)).*\b(professional|consulting) services\b|software contract|short term rental agreement|closed session|\b551\.071\b|special review|\btrs\b (conduct|public hearing)|site visit|sexually oriented|hotel (density bonus|room pool)|accepting completion|(services|consultant) .{0,80}below market rate|below market rate .{0,60}(administration|funding allocation)|operate the below market rate|operating budget|^remove expenses|\((in[- ]person|phone|zoom)\)\W*$|submitting comments|(^|\W)authorized representative for|granting (an? )?\w+\(A\)|access drive standards|displaced from unsafe|duplex master development|density bonus (housing )?agreement|inclusionary unit\b|housing agreement\b.*\bconveyance|operating a crane|^home occupation|task force|chicken|requirements for (retail|(elementary|middle|high)\b)|international residential code|^(?!.*zoning).*building code|contract zoning|on-call professional|with granicus|day ?care|child ?care|trust fund|raze and revive|car wash|parking meters|commercial and residential vehicle|balcony|council calendar|unfair housing|registered voters|residents submitting|critical area|non-residential|environmental quality and|climate action|airport land use|dept\/ agency|water treatment|inclusionary development (policy )?fund|granny flats statewide|introduce themselves|will share a brief|tax credit|\b4037\b|stormwater|tax exempt\w* (extension|amend)|property tax|tax exemptions|service charge|dedication|shipping|wetland|crime trends|world cup|experience prescott|park land|grading and drainage|tree code|urban agriculture|\bannex|duplexes - |water service|plumbing|reasonable accommodation|strategic plan created|\bminutes\b|rental of (?!residential)|(vehicle|equipment|tool)s? rental|proclam|data cent|fair housing (month|training)|housing authority|hous(e|ing) of worship|public comment|signs?\b|solar|fence|billboard|cannabis|marijuana|landscap|vegetation|wellfield/i;

/** The fine for breaking a rule is no amount of the item. */
export const ownAmounts = (text) =>
  String(text).replace(/\b(fine|penalt(y|ies))\b[^.;]{0,60}\$[\d,.]*\d/gi, " ");

/** Where a truck or a trailer may stand is no rule on homes, unless the title names homes or their parking too. */
const VEHICLES =
  /\b(commercial|recreational|business|work|unlicensed|inoperable) vehicles?\b|\bvehicle parking\b/i;
const HOMES_TOO = /manufactured homes?|dwelling|accessory housing|\bADUs?\b|(vacation|short[- ]term) rental|multi-?family|off-street parking regulations/i; // prettier-ignore

export const KINDS = {
  short_term_rentals: "Short-term rentals: rules, fees and taxes",
  short_term_other: "Short-term rentals: no rule, fee or tax named in the record",
  accessory_units: "Accessory dwelling units",
  middle_housing: "Duplexes and other small multi-unit homes",
  parking: "Parking requirements",
  affordable_rules: "Affordable housing requirements and density bonuses",
  housing_plan: "Housing element, housing plan or state pro-housing status",
  code_rewrite: "Zoning or development code rewrite or update",
  residential_rules: "Other zoning rules for homes",
};

export default {
  id: "housing-zoning",
  prefix: "hz",
  // For the TOPICS entry in core/src/topics.ts, once the principal approves the page.
  page: {
    slug: "housing-and-zoning-rules",
    title: "Housing and zoning rules in local meetings",
    summary:
      "This is a list of local government agenda items about rules on what homes may be built or rented, such as accessory dwelling units, short-term rentals and parking requirements.",
  },
  title: "Housing and zoning rules",
  definition:
    "Agenda items whose title names a rule on what homes may be built or rented: accessory dwelling units, duplexes and other small multi-unit homes, parking requirements, affordable housing requirements, short-term rentals, housing elements, and zoning code rewrites. Applications for one property (rezonings, permits, variances) are left out.",
  categories: KINDS,
  detail_labels: {},
  limits: [
    "Agreements for one project, such as a density bonus agreement, are left out where the title says so.",
    "One property's rezoning, permit or variance is left out, so this is not a list of housing projects.",
    "A zoning change whose title does not name homes, rentals, parking or a code rewrite is missed.",
  ],
  own_amounts: ownAmounts,
  near: /zoning|housing|dwelling|rental/i,
  classify(title) {
    if (ONE_SITE.test(title) || OFF_TOPIC.test(title) || !RULE.test(title)) return null;
    if (VEHICLES.test(title) && !HOMES_TOO.test(title)) return null;
    const hit = (kind, re) => ({ kind, focus: re, detail: {} });
    if (STR.test(title) && /short|vacation/i.test(title))
      return hit(STR_RULE.test(title) ? "short_term_rentals" : "short_term_other", STR);
    if (ADU.test(title)) return hit("accessory_units", ADU);
    // Fewer parking spaces for duplexes is a parking rule: the first named is what it is about.
    const byParking = title.search(PARKING) >= 0 && title.search(PARKING) < title.search(MIDDLE);
    if (MIDDLE.test(title) && !byParking) return hit("middle_housing", MIDDLE);
    if (INCLUSIONARY.test(title)) return hit("affordable_rules", INCLUSIONARY);
    if (ELEMENT.test(title)) return hit("housing_plan", ELEMENT);
    if (PARKING.test(title) && (CODE.test(title) || HOMES.test(title) || /minimum|mandate/i.test(title))) return hit("parking", PARKING); // prettier-ignore
    if (REWRITE.test(title)) return hit("code_rewrite", REWRITE);
    if (CODE.test(title) && HOMES.test(title) && /\bamend|text amendment|repeal/i.test(title) && !/annual report|\btax\b|\bfees?\b/i.test(title)) return hit("residential_rules", HOMES); // prettier-ignore
    return null;
  },
};
