import { NOT_NAMED } from "./steps.mjs";

// Topic 3: a local government's own use of artificial intelligence.
const PLAIN = /artificial intelligence|\bgenerative (AI|artificial)|\bgen ?AI\b|chat ?gpt|chat ?bots?\b|machine learning|facial recognition|large language model|automated decision/i; // prettier-ignore
// The letters AI, not a person's initials, a firm's name or a bridge.
const LETTERS =
  /(?<![\w./&-])A\.?I\.?(?![\w/&]|\.?[A-Z]\.)(?!,? (Inc|LLC|Engineers|Consulting|Corp|Zampa|ZAMPA)\b)/;
const TOOL_FIRMS = /\b(Clearview|Tranquility|Madison|Citibot|ComplyAI|Polimorphic)\b[^.;]{0,20}(AI|Artificial Intelligence|Chatbot)|\bCopilot\b/; // prettier-ignore
const OFF_TOPIC =
  /AI (smart )?glasses|\bminutes\b|construction LLC|impediments|\(b\)\(AI\)|AI PW\b|listing images|planning regulations|AI regulation|task force peer|collection development|tree board|data roadmap|AI dashboard|supervisory training|data cent|\bAI center|workforce development|existing zoning:|Global AI\b|hyperscale|appoint|proclam|recogni(tion|z\w+) of (authors?|students?)|scams?|fraud|workforce trends|exposure|business workshop|community education|panel discussion|classroom|chromebook|students?|schools?|teens?|youth|university|mural|robots?\b|small business|elder|environmental harms|call to order|placer|act \(s\.|civil rights act|legislation|intellectual property|public comment|submitting comments|\bto appear\b|dignity|house presentation|career|heritage|tour of|highlight program|national moment|AI-generated design|art guidelines|training opportunit/i;
const POLICY =
  /\b(polic(y|ies)|guidelines?|governance|code of ethics|framework|handbook|inventory|standards?|ordinance|bill|regulations?|strategy|prohibit\w*|restrict\w*|resolution (adopt|establish)\w*|responsible use|acceptable use)\b/i;
const BUY =
  /\b(agreements?|contracts?|purchas\w+|procure\w*|subscriptions?|renewals?|licens\w+|award|amendment|SaaS|software|platform|pilot|enablement|implementation|memorandum of understanding|funding|quote|proposal|in the amount of|not[- ]to[- ]exceed|grant|enhancements|chatbot|axon)\b/i;

/** The words each kind's label stands on: without them the title does not name the kind. */
export const NAMED = {
  policy: /polic(y|ies)|strateg|\brules?\b|ordinance|\bbill\b|guideline|governance|framework|code of ethics|regulat|prohibit|\bSOG\b/i,
  purchase: /agreement|contract|purchas|procure|subscription|\bpilot|\bgrant(s|ed)?\b|\bbid\b|renewal|licen[sc]|memorandum of understanding|annual fee|proposal approval/i,
  discussion: /(?<!\bas )discuss|\bpresent(ation|ed|ing)?\b|\breports?\b|training|\bPD session|professional development|\bcourse\b|\bupdates?\b|overview|workshop|(?<!requiring board )\breview\b/i,
}; // prettier-ignore

export const KINDS = {
  policy: "Policy, rules or strategy",
  purchase: "Contract, purchase, grant or pilot",
  board: "AI board or committee",
  discussion: "Presentation, report, training or discussion",
  not_named: NOT_NAMED,
};

export default {
  id: "government-ai",
  prefix: "ai",
  // For the TOPICS entry in core/src/topics.ts, once the principal approves the page.
  page: {
    slug: "government-ai",
    title: "How local governments use AI",
    summary:
      "This is a list of local government agenda items about the government's own use of artificial intelligence: policies, purchases and staff reports.",
  },
  title: "Local governments' use of AI",
  definition:
    "Agenda items whose title names artificial intelligence as something the government itself uses, buys, limits or studies: AI policies, contracts for AI tools, facial recognition, and staff presentations. Data centers, school and youth programs and items where AI is only part of a company's name are left out.",
  categories: KINDS,
  detail_labels: {},
  limits: [
    "Only items whose title names AI, or a kind of it such as a chatbot, facial recognition or Copilot, are listed. Many software contracts include AI features that the title does not mention.",
    "The words on an agenda do not show how a tool is used.",
    "An item about facial recognition can also be on the page about police surveillance technology.",
  ],
  near: /\b(software|automation|automated|analytics|smart (city|camera)|license plate|algorithm|digital (platform|assistant)|transcription)\b/i,
  // Youth programs are out, and so is what a youth council talks about.
  skip_body: /\byouth\b/i,
  record_kinds: { talk: "discussion" },
  classify(name) {
    // Some agendas end every title with "(AI)", an "action item"; that alone names no technology.
    const title = name.replace(/\s*\(AI\)\W*$/, (tag) =>
      /intelligence\W*$/i.test(name.slice(0, -tag.length)) ? tag : "",
    );
    // "Policy" and "ordinance" must be the words themselves: "Police" is not "polic...".
    if (OFF_TOPIC.test(title)) return null;
    // Clearview AI by name alone does not say what is bought.
    if (!PLAIN.test(title) && !LETTERS.test(title.replace(/Clearview A\.?I\.?/gi, "")))
      if (/Clearview/i.test(title)) return null;
    const focus = [PLAIN, TOOL_FIRMS, LETTERS].find((r) => r.test(title));
    if (!focus) return null;
    const policyFirst = /\b(AI|A\.I\.|intelligence|GenAI\)?)\b[^.;]{0,45}\b(polic(y|ies)|guideline|governance|strategy|framework|code of ethics|ordinance|responsible use|acceptable use)|\b(polic(y|ies)|guidelines?|ordinance|inventory|prohibit\w*)\b[^.;]{0,60}(artificial intelligence|\bAI\b|facial recognition)|^ordinance: prohibiting\b.*facial recognition|\bSOG\b/i; // prettier-ignore
    const talk = /^\W*(discuss\w*|presentation|update|report|overview|receive|item submitted)\b|technical update|software discussion|annual (informational )?report|with a report of|collecting data/i; // prettier-ignore
    const buys = /\b(agreement|contract|purchase|subscription|renewal) (with|of|for)\b/i;
    const kind = /\b(subcommittee|ad-hoc|(technology|AI) board|board bylaws)\b/i.test(title)
      ? "board"
      : talk.test(title) && !/polic(y|ies)|ordinance|strategy|\b(approv(al|e)|authoriz\w+)\b.{0,60}\b(purchase|agreement|contract|renewal)/i.test(title) // prettier-ignore
        ? "discussion"
        : policyFirst.test(title) && !buys.test(title)
          ? "policy"
          : BUY.test(title)
            ? "purchase"
            : POLICY.test(title)
              ? "policy"
              : "discussion";
    const named = (k) => !NAMED[k] || NAMED[k].test(title);
    return { kind: [kind, "discussion"].find(named) ?? "not_named", focus, detail: {} };
  },
};
