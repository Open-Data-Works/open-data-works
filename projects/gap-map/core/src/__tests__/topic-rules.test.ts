// The rules modules of scripts/lib/topic-candidates and their hook in lib/trackers.mjs, on invented
// places, companies and people.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

/** What the script's own modules give back is checked by these tests, not by the compiler. */
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
const LIB = resolve(__dirname, "../../../scripts/lib");
const HOME = resolve(__dirname, "../../../../../docs/research/trackers");
const lib = async (name: string): Promise<any> => import(pathToFileURL(join(LIB, name)).href);
const t = await lib("trackers.mjs");
const { advises, stepBeyond, COMMON_LIMITS } = await lib("topic-candidates/steps.mjs");
const config = JSON.parse(readFileSync(join(HOME, "topics.json"), "utf8"));
const TOPICS = new Map<string, any>();
for (const x of config.topics.filter((y: any) => y.rules))
  TOPICS.set(x.id, { ...(await lib(`topic-candidates/${x.rules}.mjs`)).default, ...x });

const item = (over: Record<string, unknown> = {}) => ({
  item_id: "1",
  government_id: "7",
  platform: "legistar",
  matter_file: "26-1",
  matter_status: "",
  title: "Artificial Intelligence (AI) Use Policy",
  action: "Approved",
  outcome: "passed",
  snapshot_id: "9",
  government: { name: "CITY OF EXAMPLE", state: "OH", population: "10" },
  meeting: { meeting_date: "2026-05-01", body: "City Council", detail_url: "https://example.gov/1" }, // prettier-ignore
  ...over,
});
const ai = () => ({ ...TOPICS.get("government-ai"), step_of: stepBeyond, advises });
const settlements = () => ({ ...TOPICS.get("settlements"), step_of: stepBeyond, advises });
function build(topic: any, kept: any[]) {
  const { settled } = t.planJudgements(topic, kept, new Map());
  const text = t.answerText(JSON.stringify(kept.map((i) => ({ EventItemTitle: i.title }))));
  const stored = () => ({ source_url: "https://example.gov/api", sha256: "a".repeat(64), text, votes: [] }); // prettier-ignore
  return t.buildRows(topic, { mask: (x: any) => x, maskBody: (x: any) => x, kept, judgements: settled, previous: [], stored, asOf: "2026-12-23" }).rows; // prettier-ignore
}

describe("what each topic takes", () => {
  const kind = (id: string, title: string) => TOPICS.get(id).classify(title)?.kind ?? null;

  it.each([
    [
      "housing-zoning",
      "Ordinance amending Chapter 3 (Accessory Dwelling Units)",
      "accessory_units",
    ],
    ["housing-zoning", "Ordinance regulating short-term rentals", "short_term_rentals"],
    ["housing-zoning", "Rezoning of 3 acres located at 12 Sample Road for duplexes", null],
    ["housing-zoning", "Short-term rental of an excavator, purchase policy", null],
    [
      "no-competitive-bidding",
      "Purchase of pumps from Example Pump Co., sole source",
      "sole_source",
    ],
    ["no-competitive-bidding", "Resolution waiving competitive bidding for a roof", "waiver"],
    ["no-competitive-bidding", "Award to the low bidder, waiving minor irregularities in the bid", null], // prettier-ignore
    ["no-competitive-bidding", "Waiver of Bid Request-Highway", null],
    ["no-competitive-bidding", "Waiver of Bid Request-Highway-Example Paving", "waiver"],
    ["no-competitive-bidding", "Motion to add Pat Sample to the Standing Bid Waiver List", null],
    ["no-competitive-bidding", "Accepting the State's Non-Competitive 2030 Planning Grant", null],
    ["no-competitive-bidding", "Communication informing the committee of waivers granted for sole source contracts", "rules"], // prettier-ignore
    ["government-ai", "Artificial Intelligence (AI) Use Policy", "policy"],
    ["government-ai", "Agreement with Example Labs for AI-powered software for the Police Department", "purchase"], // prettier-ignore
    ["government-ai", "Contract with AI Engineers, Inc. for a bridge", null],
    ["government-ai", "Special use permit for an AI data center", null],
    ["energy-siting", "Moratorium on battery energy storage systems", "moratorium"],
    ["energy-siting", "Road Use Agreement with Sample Solar, LLC", "project"],
    ["energy-siting", "Solar panels on the roof of City Hall", null],
    ["energy-siting", "Water transmission line replacement", null],
    ["immigration-enforcement", "Memorandum of Agreement with ICE under the 287(g) program", "agreement"], // prettier-ignore
    ["immigration-enforcement", "Resolution prohibiting the use of city property for civil immigration enforcement", "limits"], // prettier-ignore
    ["immigration-enforcement", "Contract for ice control and snow removal", null],
    ["immigration-enforcement", "Resolution calling for the release of a resident detained by ICE", null], // prettier-ignore
    ["settlements", "Authorize settlement of the lawsuit styled, Example Foods LLC v. City of Example, Cause No. 1", "not_said"], // prettier-ignore
    ["settlements", "Vote on Settlement Approval in Case 25LA999", "not_said"],
    ["settlements", "Resolution No. 1 - Settlement Agreement - Sample v TXI - 10 minutes", "not_said"], // prettier-ignore
    ["settlements", "Class Action Settlement of Pat Sample, et al. v. City of Example", "not_said"],
    ["settlements", "Approving a settlement in Example Foods LLC v. City of Example. (Note: The Council may convene in closed session to confer with legal counsel.)", "not_said"], // prettier-ignore
    ["settlements", "Settlement of a claim of inverse condemnation, Example Foods LLC v. City of Example", "not_said"], // prettier-ignore
    ["settlements", "Settlement of Example Foods LLC v. Example Police Association and City of Example", "not_said"], // prettier-ignore
    ["settlements", "Settle the claim of Example Foods LLC against the Example Police Department", "police_jail"], // prettier-ignore
    ["settlements", "Approve the settlement of the bodily injury claim of Example Foods LLC for $5,000", "injury"], // prettier-ignore
    ["settlements", "Settlement of Claim for Property Damage for Example Foods LLC", "property"],
    ["settlements", "Settlement Agreement in Village of Example v. City of Sample, Case No. 1", "not_said"], // prettier-ignore
    // The government is the one suing.
    [
      "settlements",
      "Settlement Agreement in Sample County v. Example Paving, Inc., Case No. 1",
      null,
    ],
    ["settlements", "Settlement in connection with Sample County Flood Control District v. Example Foods LLC", null], // prettier-ignore
    // Left out by the brief: work injuries, children, taxes, land, suppliers, money received.
    [
      "settlements",
      "Settlement of Workers’ Compensation claim, Example Foods LLC v. City of Example",
      null,
    ],
    ["settlements", "Vote on Settlement Approval in Case 23WC01234", null],
    ["settlements", "Settlement of the claim of P.S., an infant, v. City of Example", null],
    ["settlements", "Stipulation to settle tax certiorari claim, Example LLC v. Town of Sample", null], // prettier-ignore
    [
      "settlements",
      "Settlement of claim for an easement, Example Foods LLC v. City of Example",
      null,
    ],
    ["settlements", "Execute a settlement agreement to provide settlement and full compensation for services, claim 1", null], // prettier-ignore
    ["settlements", "Pre-Litigation Settlement resolves all outstanding invoices for Example LLC", null], // prettier-ignore
    ["settlements", "Accept payment of $10 in settlement of a claim against an insurer", null],
    ["settlements", "Participation in the national opioid litigation settlement", null],
    // Nothing is settled yet.
    ["settlements", "Authorize a settlement offer of $1,500 in Example Foods LLC v. Example County: make a settlement offer", null], // prettier-ignore
    ["settlements", "Consult with the Township attorney regarding trial or settlement strategy, Case No. 1", null], // prettier-ignore
    ["settlements", "Receive public report of litigation settlement agreements that became final", null], // prettier-ignore
  ])("%s: %s", (id, title, want) => {
    expect(kind(id, title)).toBe(want);
  });

  it("knows a person's or company's name from battery storage", () => {
    expect(kind("energy-siting", "Special use permit for the Bess Hunt Club tower")).toBeNull();
    expect(kind("energy-siting", "Parkwood Bess Special Use Permit")).not.toBeNull();
  });

  it("gives each topic what its page needs", () => {
    expect(TOPICS.size).toBe(6);
    for (const x of TOPICS.values()) {
      expect(Object.keys(x.categories).length).toBeGreaterThan(1);
      for (const k of ["title", "definition", "near", "prefix"]) expect(x[k]).toBeTruthy();
      expect(x.page.slug).toMatch(/^[a-z-]+$/);
      expect(x.page.summary).toMatch(/^This is a list of .*\.$/);
    }
    const prefixes = [...TOPICS.values(), ...config.topics.filter((y: any) => !y.rules)].map((x: any) => x.prefix); // prettier-ignore
    expect(new Set(prefixes).size).toBe(config.topics.length);
    expect(COMMON_LIMITS.length).toBe(3);
  });
});

describe("a vote that is only a step", () => {
  const step = (title: string, over: Record<string, unknown> = {}) =>
    stepBeyond({ title, body: "City Council", action: "Approved", status: "", government: { state: "TX", name: "CITY OF EXAMPLE" }, ...over }); // prettier-ignore
  it.each([
    ["Accept the Sheriff's Report on Detainers, pursuant to Chapter 2 of the Ordinance Code", /report was received/], // prettier-ignore
    ["2025 Housing Element Annual Report", /report was received/],
    ["Presentation on the AI pilot", /discussion/],
    ["Introduce an ordinance to amend Title 19", /introduction/],
    ["Transmitting a proposed plan", /a step/],
    ["Amending the Unified Development Code on wind energy", /final reading/],
  ])("%s", (title, note) => {
    expect(step(title)).toMatch(note);
  });
  it.each([
    ["Adopt a resolution accepting the annual report"],
    ["Ordinance on short-term rentals, second reading"],
    ["Emergency ordinance on battery storage"],
    ["Presentation and possible action on a sole source purchase"],
    ["Contract with Example Labs for software"],
    ["Ordinance waiving competitive bidding for a roof"],
    [
      "An ordinance to authorize the Public Safety Director to waive competitive bidding for training",
    ],
    ["Discussion and Possible Actions on a policy on immigration enforcement"],
    ["Discussion and action to direct the City Manager to prevent a detention facility"],
    ["Text amendment on lot coverage in the zoning code, adoption hearing"],
    ["Consideration to Adopt Ordinance No. 2026-02 on multi-unit housing"],
  ])("%s is a decision", (title) => {
    expect(step(title)).toBeNull();
  });
  it("looks at the body and the action too", () => {
    const title = "Contract with Example Labs for software";
    expect(step(title, { body: "City Council Work Session" })).toMatch(/work session/);
    expect(step(title, { body: "Technology Advisory Board" })).toMatch(/advises/);
    expect(step(title, { action: "Pulled from the consent agenda" })).toMatch(/consent/);
    expect(step(title, { action: "Approved for second reading" })).toMatch(/next reading/);
    expect(step(title, { action: "Approve the amendment" })).toMatch(/amendment/);
  });
  it("tells a reading, a joint meeting and an appeal from a decision", () => {
    expect(step("Ordinance on housing", { action: "Approve Readings" })).toMatch(/not the adoption/); // prettier-ignore
    expect(step("Ordinance on housing", { action: "adopted and numbered" })).toBeNull();
    expect(step("Joint meeting on the code update")).toMatch(/discussion/);
    expect(step("Appeal of the Planning Commission's denial of a solar project")).toMatch(/appeal ended/); // prettier-ignore
    expect(step("REPORT - annual review report on the general plan and the zoning ordinance")).toMatch(/report/); // prettier-ignore
    expect(step("Consider an update to the housing policy.", { action: "Adopted" })).toBeNull();
  });
  it("does not take an advising body's denial for the end of the matter", () => {
    const meeting = { ...item().meeting, body: "Planning Commission" };
    const denied = { action: "deny", outcome: "failed" };
    expect(build(ai(), [item(denied)])[0].outcome).toBe("failed");
    expect(build(ai(), [item({ ...denied, meeting })])[0]).toMatchObject({ outcome: "other", outcome_text: "deny (a planning body's vote)" }); // prettier-ignore
  });
  it("counts ratifying a purchase as deciding it, for these topics", () => {
    const name = "ratify the sole source purchase of a pump";
    const motions = [{ passed: true, name, text: "to note and file the report and to ratify the purchase" }]; // prettier-ignore
    expect(t.onlyAStep(motions, name, "Adopted")).not.toBeNull();
    expect(t.onlyAStep(motions, name, "Adopted", { ratifies: true })).toBeNull();
  });
  it("knows where an ordinance takes three readings", () => {
    const title = "Ordinance on short-term rentals, second reading";
    expect(step(title, { government: { state: "OH", name: "CITY OF EXAMPLE" } })).toMatch(/final reading/); // prettier-ignore
  });
  it("shows on the row", () => {
    expect(build(ai(), [item()])[0]).toMatchObject({ outcome: "passed", category: "policy" });
    const [row] = build(ai(), [item({ meeting: { ...item().meeting, body: "Council Work Session" } })]); // prettier-ignore
    expect(row).toMatchObject({ outcome: "other", outcome_text: "Approved (at a work session)" });
  });
});

describe("a topic with a rules module", () => {
  const judged = (i: any, over: object) =>
    new Map([[Number(i.item_id), { item_id: Number(i.item_id), title_key: t.titleKey(i), hash: t.contentHash(i), decision: "drop", category: "", by: "hand", reason: "unclear", ...over }]]); // prettier-ignore
  const call = (i: any, js = new Map()) =>
    t.planJudgements(ai(), [i], js).settled.get(Number(i.item_id));
  it("leaves nothing to read, and drops what the rules do not take", () => {
    expect(t.planJudgements(ai(), [item()], new Map()).toRead).toEqual([]);
    expect(call(item())).toMatchObject({ decision: "keep", category: "policy", by: "rule" });
    expect(call(item({ title: "Road repair" }))).toMatchObject({ decision: "drop", by: "rule" });
  });
  it("lets a reader's call win, also under a new item id or with a new outcome", () => {
    const js = judged(item(), {});
    expect(call(item(), js)).toMatchObject({ decision: "drop", by: "hand" });
    expect(call(item({ item_id: "2" }), js)).toMatchObject({ decision: "drop", by: "same_title" });
    expect(call(item({ action: "Tabled" }), js)).toMatchObject({ decision: "drop", by: "hand" });
  });
  it("tries an earlier rule's call again on today's rules", () => {
    expect(call(item(), judged(item(), { by: "rule" })).decision).toBe("keep");
  });
  it("skips a youth body's own talk about AI", () => {
    const meeting = { ...item().meeting, body: "Youth Commission" };
    expect(call(item({ meeting })).decision).toBe("drop");
  });
  it("cuts an email address from the quote", () => {
    const [row] = build(ai(), [item({ title: "Artificial Intelligence (AI) Use Policy, write to clerk@example.gov for a copy" })]); // prettier-ignore
    expect(row.quote).toBe("Artificial Intelligence (AI) Use Policy, write to ... for a copy");
    expect(row.status).toBe("shown");
  });
});

describe("quotes and amounts of a topic with a rules module", () => {
  it("gives an amount only when it is the text's whole answer", () => {
    expect(t.wholeAmounts("a pump for $78,952.80", "a pump for $78,952.80")).toEqual([78952.8]);
    expect(t.wholeAmounts("a pump for $78.952.80", "a pump for $78.952.80")).toEqual([]);
    expect(t.wholeAmounts("a fee of $5,000", "a fee of $5,000 and work for $152,000")).toEqual([]);
    expect(t.wholeAmounts("a pump for $12,984.", "a pump for $12,984.")).toEqual([12984]);
    expect(t.wholeAmounts("a fee of $5,000", "a fee of $5,000 and tax of $900.")).toEqual([]);
    expect(t.wholeAmounts("a bond of $2.5 ...", "a bond of $2.5 million")).toEqual([]);
  });
  it("never cuts off the word not", () => {
    for (let n = 0; n < 60; n++) {
      const long = `${"x".repeat(n)} ${"for the highway division ".repeat(12)}not to exceed the budget (Sole Source) ${"in the region not without ".repeat(12)}`; // prettier-ignore
      const q = t.focusQuote(long, [/sole source/i], 300, { wholeNot: true });
      expect(q.length).toBeLessThanOrEqual(300);
      for (const part of q
        .split("...")
        .map((x: string) => x.trim())
        .filter(Boolean)) {
        const at = long.replace(/\s+/g, " ").indexOf(part);
        expect(long.slice(0, at)).not.toMatch(/\b(not|without)\W*$/);
        expect(part).not.toMatch(/\b(not|without)$/);
      }
    }
  });
});

describe("a topic whose titles stay out of git", () => {
  const title = "Settle the lawsuit of Example Foods LLC v. City of Example for $5,000";
  it("writes the title's item id, and nothing made from its words", () => {
    const topic = settlements();
    const [full] = build(topic, [item({ title })]);
    expect(full).toMatchObject({ quote: title, amount_usd: 5000, id: "se-0001" });
    const row = t.withoutTitle(topic, full);
    expect(row).toMatchObject({ quote: null, title_item_id: 1, stored_copy: 9 });
    const text = t.rowsFile(topic, "2026-12-23", [row], 1);
    expect(text).not.toContain("Example Foods");
    const [bare] = build(topic, [item({ title, matter_file: "" })]);
    expect(bare.matter_key).toBe("7:item:1");
    const call = { title_key: "a", hash: "b", decision: "drop" };
    expect(t.withoutTitleKey(topic, call)).toMatchObject({ title_key: "", hash: "" });
    expect(t.withoutTitleKey(ai(), call)).toBe(call);
    const js = new Map([[1, { item_id: 1, ...call, title_key: "", category: "", by: "hand" }]]);
    expect(t.planJudgements(topic, [item({ title })], js).settled.get(1).decision).toBe("drop");
    expect(() => t.rowsFile(topic, "2026-12-23", [full], 1)).toThrow(/a quote in a topic/);
  });
  it("gives no words of the motion, which can name the claimant", () => {
    const action = "Motion to approve the settlement with Example Foods LLC for $900";
    const topic = settlements();
    const [row] = build(topic, [item({ title, action })]);
    expect(row).toMatchObject({ outcome: "passed", outcome_text: "recorded as passed" });
    const free = { ...t.withoutTitle(topic, row), outcome_text: action };
    expect(t.rowProblems(free, topic)).toContain("the record's own words in outcome_text");
    expect(t.plainOutcome({ outcome: "other", outcome_text: "Example Foods (a discussion)" })).toBe("recorded without a clear result (a discussion)"); // prettier-ignore
    expect(t.plainOutcome({ outcome: "passed", outcome_text: "Approved; vote 6 to 0" })).toBe("Approved; vote 6 to 0"); // prettier-ignore
  });
  it("takes fixed reason codes only, in the check and in the calls by hand", () => {
    const topic = settlements();
    const checks = (why: string) => ({ accuracy: { checked_at: "2026-12-24", seed: 1, wrong: { "se-0001": why } } }); // prettier-ignore
    expect(t.freeWords(topic, checks("wrong_amount"))).toEqual([]);
    expect(t.freeWords(topic, checks("counted wrong later: wrong_kind"))).toEqual([]);
    expect(t.freeWords(topic, checks("the payee is Example Foods LLC"))).toEqual(["se-0001"]);
    expect(t.freeWords(topic, { corrected: { rows: [{ row: "se-0001", why: "Example Foods" }] } })).toEqual(["why"]); // prettier-ignore
    expect(t.freeWords(ai(), checks("any words"))).toEqual([]);
    const j = { decision: "drop", category: "", by: "hand" };
    expect(t.judgementProblems({ ...j, reason: "off_topic" }, topic)).toEqual([]);
    expect(t.judgementProblems({ ...j, reason: "Example Foods" }, topic)).toHaveLength(1);
  });
  it("reads the title as published, and writes only the masked one", () => {
    const masked = "Settle the lawsuit of [name withheld] v. City of Example for $5,000";
    const topic = settlements();
    const both = item({ title: masked, [t.RAW]: { title, action: "Approved" } });
    expect(t.ruleCall(topic, both)).toEqual(topic.classify(title));
    const [row] = build(topic, [both]);
    expect(JSON.stringify(row)).not.toContain("Example Foods");
  });
  it("leaves the other topics' rows as they are", () => {
    const [row] = build(ai(), [item()]);
    expect(t.withoutTitle(ai(), row)).toBe(row);
    expect(row).not.toHaveProperty("title_item_id");
    expect(t.rowProblems({ ...row, quote: null }, ai())).toContain("quote");
  });
});
