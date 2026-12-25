import { NOT_NAMED } from "./steps.mjs";

// Topic 5: agreements with, and policies on, immigration enforcement. Never a person: an item about
// somebody who was detained, or an appointment, is left out.
const G287 = /287 ?\(? ?g\b/i;
const AGENCY = /[Ii]mmigration (and|&) [Cc]ustoms [Ee]nforcement|IMMIGRATION (AND|&) CUSTOMS ENFORCEMENT|[Cc]ustoms and [Bb]order [Pp]rotection|[Bb]order [Pp]atrol|(?<![\w-])ICE\b(?! (rink|arena|storm|control|removal|melt|cream|center|skat\w+|age|slicer|house|plant|hockey|machine)|[ -]?(breaker|BREAKER|Breaker))/; // prettier-ignore
const TOPIC = /immigration polic(y|ies)|detainer requests|immigration (law )?enforcement|enforcement of (federal )?(civil )?immigration|immigration authorities|immigration detainers?|civil immigration|federal immigration|immigration[- ]related deficits|immigration law enforcement|immigration status|immigration operations?|sanctuary (city|cities|jurisdiction|count(y|ies)|policy|polic(y|ies)|status|ordinance|resolution)|truth act|transparent review of unjust|mass deportation|deportation/i; // prettier-ignore
const OFF_TOPIC =
  /\bminutes\b|ice (farming|hockey)|hockey|deportation defense|legal aid|budget carryover|families in their homes|energy and gas shutoff|business(es)? (community|resilien|adversely)|sanctuary county|^communication: |mesa llena|impact of immigration status on|tax-exempt|snow|ice[ -]?breaker|processing delays|\bice (rink|arena|storm|control|removal|melt|cream|center|skat\w+|age)\b|second amendment|heritage month|immigrants? day|proclam|appoint\w*|legal (defense|services|representation)|attorney (v|position)|visa\b|relief fund|emergency relief|donat|scholarship|flyer|public comment|in person|submitting|release of|detained by|arrest of|death of|killing|kill(ed|ing)|shooting|shot by|honoring|in memory|vigil|family of|resident,|hud |tsa |housing eligib|medi-cal|benefit changes|business survey|grievances|rapid response (network|initiative)|public records act request|lose work authorization|right-of-entry agreement|circuit recurring|^(town of [\w ]+ )?(supervisor|chairman) .{3,60} (for|from) .{3,60} rega\w+/i;
const GRANT =
  /\b(stipend|treasurer|grants?|funding|funds?|appropriat\w+|supplemental|revenue|budget|application|rollover|account)\b/i;
const AGREEMENT =
  /\b(agreements?|memorand(um|a)|MOA|MOU|contract|task force model|warrant service officer|jail enforcement model|ratif\w+)\b/i;
const LIMITS =
  /\b(prohibit\w*|restrict\w*|limit\w*|prevent\w*|preclud\w+|discontinu\w+|non-?cooperat\w+|sanctuary|use of (city|county|town|public|municipal)[- ](owned |controlled )*(property|properties|facilit\w+|resources|land|spaces?)|staging|polic(y|ies)|ordinance|by-?laws?|city resources|local law|chapter|code)\b/i;
const REPORT = /truth act|transparent review of unjust|community forum|public forum|7283\.1|report on (interactions|immigration)/i; // prettier-ignore
const POSITION =
  /\b(resolution|letter|support(ing)?|oppos\w+|condemn\w*|urg(e|ing)|calling|demand\w*|affirm\w*|express\w*|statement|position|legislation|house bill|senate bill|stance|\bact\b)\b/i;

/** The words each kind's label stands on: without them the title does not name the kind. */
export const NAMED = {
  agreement: /agreement|memorand|\bMO[AU]\b|contract/i,
  grant: /\bgrants?\b|fund|stipend|money|appropriat|revenue|budget/i,
  limits: /polic(y|ies)|ordinance|prohibit|restrict|\blimit|\blaw\b|by-?law|sanctuary|(municipal|administrative) code|regulations/i,
  report: /\breports?\b|forum/i,
  position: /resolution|letter|statement|\bstance\b|position|\burg(e|ing)\b|support|oppos|condemn|denounc|express/i,
  discussion: /discuss|\bbriefing\b|\bpresentation|\breports?\b|\bupdates?\b|overview|workshop/i,
}; // prettier-ignore
/** "Resolution requesting the discontinuance of ..." asks for a policy; it is not one. */
const ASKS_IN_A_RESOLUTION =
  /\bresolution (requesting the discontinuance|clarifying the communication)\b/i;

export const KINDS = {
  agreement: "Agreement with a federal immigration agency",
  grant: "Grant or money for enforcement",
  limits: "Local policy on enforcement",
  report: "Report or forum on contact with ICE",
  position: "Resolution, letter or statement",
  discussion: "Presentation, report or discussion",
  not_named: NOT_NAMED,
};

export default {
  id: "immigration-enforcement",
  prefix: "im",
  // For the TOPICS entry in core/src/topics.ts, once the principal approves the page.
  page: {
    slug: "immigration-enforcement",
    title: "Immigration enforcement in local government records",
    summary:
      "This is a list of local government agenda items about immigration enforcement: agreements with federal agencies, local policies, and resolutions.",
  },
  title: "Immigration enforcement: agreements and policies",
  definition:
    "Agenda items whose title names an agreement with a federal immigration agency (such as a 287(g) agreement), money for immigration enforcement, or a local policy, resolution or report on it. Items about a person, appointments, legal aid and cultural events are left out.",
  categories: KINDS,
  detail_labels: {},
  limits: [
    "A sheriff can sign an agreement without a vote, so an agreement can exist that no agenda shows.",
    "A policy can be adopted by a police chief, a manager or a state law, which this list does not show.",
    "Titles are shown as the government wrote them; the words are not ours.",
  ],
  near: /immigra|homeland security|undocumented|detention|detainer|welcoming|refugee/i,
  record_kinds: { talk: "discussion", resolution: "position" },
  classify(title) {
    if (OFF_TOPIC.test(title)) return null;
    const focus = [G287, TOPIC, AGENCY].find((r) => r.test(title));
    if (!focus) return null;
    const kind = REPORT.test(title)
      ? "report"
      : /^committee of the whole|^receive reports|^conference with|grand jury|^sanctuary status|report on senate bill|informational report/i.test(
            title,
          )
        ? "discussion"
        : /expressing grave concern|^denouncing\b/i.test(title)
          ? "position"
          : /ice stipend|overtime (\(\w+\) )?funding|immigration[- ]related deficits|law enforcement grant|accept and appropriate/i.test(title) || (G287.test(title) && GRANT.test(title)) // prettier-ignore
            ? "grant"
            : (G287.test(title) || AGENCY.test(title)) && (AGREEMENT.test(title) || /\bagent with ICE\b/.test(title)) && !/council (to )?approv/i.test(title) && !/prohibit|restrict|discontinu|terminat|oppos|exclu/i.test(title) // prettier-ignore
              ? "agreement"
              : LIMITS.test(title)
                ? "limits"
                : POSITION.test(title)
                  ? "position"
                  : "discussion";
    const first = kind === "limits" && ASKS_IN_A_RESOLUTION.test(title) ? "position" : kind;
    const named = [first, "discussion"].find((k) => NAMED[k].test(title));
    return { kind: named ?? "not_named", focus, detail: {} };
  },
};
