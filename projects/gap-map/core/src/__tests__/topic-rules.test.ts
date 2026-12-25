// The rules modules of scripts/lib/topic-candidates and their hook in lib/trackers.mjs, on invented
// places, companies and people.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

/** What the script's own modules give back is checked by these tests, not by the compiler. */
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
const LIB = resolve(__dirname, "../../../scripts");
const HOME = resolve(__dirname, "../../../../../docs/research/trackers");
const lib = async (name: string): Promise<any> => import(pathToFileURL(join(LIB, name)).href);
const t = await lib("lib/trackers.mjs");
const { advises, readMotion, stepBeyond, COMMON_LIMITS } = await lib(
  "lib/topic-candidates/steps.mjs",
);
const config = JSON.parse(readFileSync(join(HOME, "topics.json"), "utf8"));
const TOPICS = new Map<string, any>();
for (const x of config.topics.filter((y: any) => y.rules))
  TOPICS.set(x.id, { ...(await lib(`lib/topic-candidates/${x.rules}.mjs`)).default, ...x });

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
    expect(COMMON_LIMITS.length).toBe(4);
  });
});

describe("a label is named in the record, or the cell says it is not", () => {
  const call = (id: string, title: string) => TOPICS.get(id).classify(title);

  it.each([
    ["government-ai", "State of AI in Example County", "not_named"],
    ["government-ai", "City Website Chatbot and AI Voice Assistant", "not_named"],
    ["government-ai", "Presentation on AI tools", "discussion"],
    ["government-ai", "Budget allocation for an AI project, as discussed at the work session", "not_named"], // prettier-ignore
    ["government-ai", "Agreement with Example Inc. for AI software", "purchase"],
    ["immigration-enforcement", "Communication regarding ICE", "not_named"],
    ["immigration-enforcement", "Update on immigration enforcement", "discussion"],
    ["immigration-enforcement", "Resolution requesting the discontinuance of collaboration with federal immigration enforcement", "position"], // prettier-ignore
    ["energy-siting", "Set Public Hearing - Battery Energy Storage Systems (BESS)", "not_named"],
    ["energy-siting", "Battery Energy Storage Systems work session", "discussion"],
    ["housing-zoning", "Short-Term Rental Discussion", "short_term_other"],
    ["housing-zoning", "Short-Term Rental Ordinance", "short_term_rentals"],
  ])("%s: %s", (id, title, kind) => {
    expect(call(id, title).kind).toBe(kind);
  });

  it("does not take a technology from a company's name", () => {
    const technology = (title: string) => call("energy-siting", title).detail.technology;
    const none = "not named in the record";
    expect(technology("Road Use Agreement with Example Solar Farm, LLC")).toBe(none);
    expect(technology("Road Use Agreement with EX Sample Solar LLC / EX Sample BESS LLC")).toBe(none); // prettier-ignore
    expect(technology("Special use permit for a solar farm by Example Energy, LLC")).toBe("Solar");
    expect(technology("Special use permit for the Sample BESS by Example Solar, LLC")).toBe("Battery storage"); // prettier-ignore
  });
  it("never starts a quote after the word that turns it round", () => {
    const quote = (turn: string) =>
      t.focusQuote(`${"Commissioners of Example County. ".repeat(12)}Purpose: ${turn} unlawful tactics of the agency in immigration enforcement ${"and other matters ".repeat(30)}`, [/immigration enforcement/i], 200, { wholeNot: true }); // prettier-ignore
    for (const turn of ["Opposing", "prohibiting the use or disclosure of"]) {
      const q = quote(`${"x".repeat(25)} ${turn}`);
      expect(q).toContain(`${turn} unlawful tactics`);
      expect(q.length).toBeLessThanOrEqual(200);
    }
  });
  it("tells a talk about a project from one the meeting decides on", () => {
    const kind = (title: string) => call("energy-siting", title)?.kind;
    expect(kind("Battery Storage Facility - Update")).toBe("discussion");
    expect(kind("Discussion regarding proposed solar farm.")).toBe("discussion");
    expect(kind("Sample Hill Wind Project: Presentation regarding Decommission of Wind Turbines")).toBe("discussion"); // prettier-ignore
    expect(kind("Discuss a Road Use Agreement for the construction of a transmission line")).toBe("project"); // prettier-ignore
    expect(kind("Update on the special use permit application for a solar farm")).toBe("project");
    expect(kind("Legal briefing on the Economic Development Agreement with Sample Solar, LLC")).toBeUndefined(); // prettier-ignore
  });
  it("keeps the record's word for storage, and finds each technology it lists", () => {
    const technology = (title: string) => call("energy-siting", title).detail.technology;
    expect(technology("Energy Storage Systems Ordinance")).toBe("Energy storage");
    expect(technology("Battery Energy Storage Systems Ordinance")).toBe("Battery storage");
    expect(technology("Moratorium on all Wind, and Solar Energy Generation Operations")).toBe("Solar; Wind"); // prettier-ignore
    expect(technology("Solar / Battery Regulation")).toBe("Solar; Battery storage");
  });
  it("leaves an unnamed technology out of the row's heading", () => {
    const [row] = build({ ...TOPICS.get("energy-siting"), step_of: stepBeyond, advises }, [
      item({ title: "Road Use Agreement with Example Solar Farm, LLC" }),
    ]);
    expect(row.detail.technology).toBe("not named in the record");
    expect(row.title).toBe("Project: review, permit or agreement");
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

describe("the readers' packets", () => {
  it("hold every motion on the item, its heading and the consent vote", async () => {
    const { packetOf } = await lib("lib/trackers-packets.mjs");
    const line = (EventItemTitle: string, over: object = {}) => ({ EventItemTitle, ...over });
    const body = JSON.stringify([
      line("CONSENT AGENDA", { EventItemActionName: "Approved", EventItemPassedFlagName: "Pass" }),
      line("Contract with Example Labs", { EventItemMatterId: 5, EventItemConsent: 1 }),
      line("PUBLIC HEARINGS"),
      line("Artificial Intelligence (AI) Use Policy", { EventItemMatterId: 6, EventItemActionName: "Amended", EventItemPassedFlagName: "Pass", EventItemActionText: "to amend" }), // prettier-ignore
      line("Artificial Intelligence (AI) Use Policy", { EventItemMatterId: 6, EventItemActionName: "Adopted", EventItemPassedFlagName: "Fail" }), // prettier-ignore
    ]);
    const [row] = build(ai(), [item()]);
    const i = item({ agenda_check: "not_matched" });
    const [record] = packetOf(row, [i], () => body, (x: any) => x.title).record; // prettier-ignore
    expect(record.stored_record).toHaveLength(2);
    expect(record.stored_record[0]).toMatchObject({ heading: "PUBLIC HEARINGS", action: "Amended", motion_text: "to amend" }); // prettier-ignore
    expect(record.stored_record[1]).toMatchObject({ action: "Adopted", vote: "Fail" });
    expect(record.agenda_check).toBe("not_matched");
    const c = item({ title: "Contract with Example Labs", action: "", outcome: "" });
    expect(packetOf(row, [c], () => body, (x: any) => x.title).record[0].consent_vote).toMatch(/passed/); // prettier-ignore
  });
});

describe("an item that does not match its printed agenda", () => {
  it("stays in, with a label", async () => {
    const [row] = build(ai(), [item({ agenda_check: "not_matched" })]);
    expect(row).toMatchObject({ status: "shown", label: "agenda_not_matched" });
    expect(t.rowProblems(row, ai())).toEqual([]);
    expect(t.rowsFile(ai(), "2026-12-24", [row], 1)).toContain('"label":"agenda_not_matched"');
    expect(build(ai(), [item({ agenda_check: "matched" })])[0]).not.toHaveProperty("label"); // prettier-ignore
  });
});

describe("a motion's own words", () => {
  const read = (over: object) =>
    readMotion({ action: "Approved", outcome: "passed", tally: null, body: "City Council", notes: [], motions: [], ...over }); // prettier-ignore
  const said = (text: string, action = "Approved") => ({ action, motions: [{ action, text }] });
  it("are used where the portal's action name says less, or something else", () => {
    const follows = "acted on as follows:";
    expect(read(said("... be acted on as follows: a) Approved; and b) Adopted. The motion carried by the following vote:", follows))).toEqual({ action: "a) Approved; and b) Adopted" }); // prettier-ignore
    expect(read(said("... be acted on as follows: a) Received and filed; and b) Approved. The motion carried", follows))).toMatchObject({ decided: "other" }); // prettier-ignore
    expect(read(said("be acted on as follows: The motion carried by the following vote:", follows))).toMatchObject({ action: expect.stringMatching(/does not give its words/), outcome: "other" }); // prettier-ignore
    expect(read(said("On motion, that the above Action to Withdrawal the Resolution was APPROVED."))).toEqual({ action: "withdrawn" }); // prettier-ignore
    expect(read(said("A motion was made, seconded, to receive the report."))).toEqual({ action: "received the report" }); // prettier-ignore
    expect(read(said("adopt Resolution 5, granting the appeal and approving the permit"))).toMatchObject({ action: "appeal granted", outcome: "other" }); // prettier-ignore
    expect(read(said("to approve the contract"))).toBeNull();
    expect(read({ action: "Move to" })).toMatchObject({ outcome: "other" });
  });
  it("say who turned an item down, and that an item died", () => {
    expect(read({ outcome: "failed" })).toEqual({ action: "motion to approve failed", decided: "failed" }); // prettier-ignore
    expect(read({ outcome: "failed", body: "Finance Committee" })).toMatchObject({ decided: "other", action: expect.stringMatching(/a committee's vote/) }); // prettier-ignore
    expect(read({ action: "", outcome: null, notes: [{ text: "Dies for lack of motion." }] })).toMatchObject({ action: "died for lack of a motion" }); // prettier-ignore
    expect(read({ outcome: null, tally: "0 to 1" })).toEqual({ tally: null });
  });
  it("reach the row", () => {
    const topic = { ...ai(), read_motion: readMotion };
    const [row] = build(topic, [item({ outcome: "failed", action: "approved" })]);
    expect(row).toMatchObject({ outcome: "failed", outcome_text: "motion to approve failed" });
  });
  it.each([
    ["MOTION, WE MOVE that the Administration take the necessary steps to prohibit it", /direction to staff/], // prettier-ignore
    ["Discussion and action to direct the City Manager to develop a plan", /direction to staff/],
    ["A RESOLUTION SETTING A DATE FOR A PUBLIC HEARING TO EXTEND THE MORATORIUM", /sets a date/],
    ["Update to City Council on the use policy", /report was received/],
  ])("%s is a step", (title, note) => {
    expect(stepBeyond({ title, body: "City Council", action: "Approved" })).toMatch(note);
  });
  it("an ordinance listed for adoption, or read a second time, is decided", () => {
    const at = { title: "Amending the Unified Development Code on wind energy", body: "City Council", action: "Approve" }; // prettier-ignore
    expect(stepBeyond(at)).toMatch(/final reading/);
    expect(stepBeyond({ ...at, section: "Ordinance(s) for Adoption" })).toBeNull();
    expect(stepBeyond({ ...at, title: "SECOND READING & PUBLIC HEARING: An Ordinance on solar" })).toBeNull(); // prettier-ignore
  });
});

describe("what reading every row found", () => {
  const read = (over: object) =>
    readMotion({ title: "", action: "Approved", outcome: "passed", tally: null, body: "City Council", notes: [], motions: [], ...over }); // prettier-ignore
  const step = (over: object) =>
    stepBeyond({ title: "Ordinance amending the zoning code on duplexes", body: "City Council", action: "Approved", ...over }); // prettier-ignore

  it("a failed motion about something else does not turn the matter down", () => {
    for (const action of ["Approve postponement", "Approve the amendment", "Approve denial", "approve continuance to May 6"]) // prettier-ignore
      expect(read({ action, outcome: "failed" })).toBeNull();
    expect(read({ action: "Approve the contract", outcome: "failed" })).toMatchObject({ decided: "failed" }); // prettier-ignore
  });
  it("a result only the motion's sentence gives is read there", () => {
    const text = "A motion was made that this request be Approved and so declared. The motion carried by the following vote:"; // prettier-ignore
    expect(read({ action: "", outcome: null, notes: [{ text }] })).toEqual({ action: "Approved", decided: "passed" }); // prettier-ignore
    const sent = text.replace("Approved", "Recommended for Approval");
    expect(read({ action: "", outcome: null, notes: [{ text: sent }] })).toBeNull();
  });
  it("a subcommittee, a planning and development commission and a called hearing are steps", () => {
    expect(step({ title: "Resolution on parking", body: "Finance Subcommittee" })).toMatch(/committee/); // prettier-ignore
    expect(step({ title: "Resolution on parking", body: "Planning and Development Commission" })).toMatch(/planning body/); // prettier-ignore
    expect(step({ title: "Consider approval to call a public hearing on duplexes" })).toBe(" (sets a date)"); // prettier-ignore
  });
  it("a law that exempts homes or names emergency housing is still read more than once", () => {
    const open = " (the record does not say if this was the final reading)";
    expect(step({ title: "Ordinance amending the zoning code to exempt accessory dwelling units from parking minimums" })).toBe(open); // prettier-ignore
    expect(step({ title: "Ordinance amending the zoning code on units used as emergency housing" })).toBe(open); // prettier-ignore
    expect(step({ title: "Emergency ordinance amending the zoning code on duplexes" })).toBeNull();
    expect(step({ title: "Consider Adoption – Ord. 26-1, exempt from review, amending the zoning code" })).toBeNull(); // prettier-ignore
    expect(step({ title: "Motion to grant a bid waiver under the Ordinance for Purchasing" })).toBeNull(); // prettier-ignore
  });
  it("an approval the portal says in its own way is one", () => {
    expect(read({ action: "Approved as Recommended" })).toMatchObject({ decided: "passed" });
    expect(read({ action: "Ordinance ordained" })).toMatchObject({ decided: "passed" });
    const text = "This Consent Item was approve.";
    expect(read({ action: "approve", outcome: null, motions: [{ action: "approve", text }] })).toMatchObject({ decided: "passed" }); // prettier-ignore
    expect(read({ action: "", outcome: null, notes: [{ text: "Approved." }] })).toMatchObject({ decided: "passed" }); // prettier-ignore
    expect(read({ action: "", outcome: null, notes: [{ text: "Staff continued this item to the May 6 meeting." }] })).toMatchObject({ outcome: "other" }); // prettier-ignore
    expect(read({ action: "made", outcome: null })).toEqual({ action: "", outcome: null });
    const action = "Move to waive the bidding rules";
    expect(read({ title: `${action} for a roof`, action })).toMatchObject({ action: "motion passed", decided: "passed" }); // prettier-ignore
  });
  it("the heading over the item can say that this is the last reading", () => {
    expect(step({})).toMatch(/final reading/);
    expect(step({ section: "Public hearings and second reading of ordinances" })).toBeNull();
    expect(step({ section: "Informational Items" })).toMatch(/report was received/);
    expect(step({ action: "Ordinance ordained" })).toBeNull();
    expect(step({ title: "First & Second Reading of Ordinance 5 on duplexes" })).toMatch(/a reading, not the adoption/); // prettier-ignore
    expect(step({ title: "Notice of exceptions", section: "Correspondence to Note" })).toMatch(/noted/); // prettier-ignore
  });
  it("the governing body's decision outranks a committee's, also of the same day", () => {
    const at = (id: string, date: string, body: string) =>
      item({ item_id: id, meeting: { meeting_date: date, body, detail_url: `https://example.gov/${id}` } }); // prettier-ignore
    for (const day of ["2026-05-01", "2026-05-09"]) {
      const [row] = build(ai(), [at("1", "2026-05-01", "City Council"), at("2", day, "Finance Committee")]); // prettier-ignore
      expect(row).toMatchObject({ outcome: "passed", body: "City Council" });
    }
  });
  it("the limit of the law, or an increase's old and new total, is not the amount", () => {
    const amounts = (title: string) =>
      build(TOPICS.get("no-competitive-bidding"), [item({ title })])[0].amounts;
    expect(amounts("Sole source purchase for $19,558.75, exempt for purchases which do not exceed $35,000")).toEqual([19558.75]); // prettier-ignore
    expect(amounts("Sole source - Not to exceed $100, from $500 to $600 - Financing: Example Fund")).toEqual([100]); // prettier-ignore
    expect(amounts("Sole source purchase of $300 and $400 of pumps")).toEqual([300, 400]);
  });
  it("the council's own later veto, denial or tabling stands over its earlier approval", () => {
    const at = (id: string, meeting_date: string, body: string, action: string, outcome: string) =>
      item({ item_id: id, action, outcome, meeting: { meeting_date, body, detail_url: `https://example.gov/${id}` } }); // prettier-ignore
    const first = at("1", "2026-01-05", "City Council", "Approved", "passed");
    for (const action of ["Vetoed", "Denied", "Tabled"]) {
      const [row] = build(ai(), [first, at("2", "2026-02-05", "City Council", action, "other")]);
      expect(row).toMatchObject({ date: "2026-02-05" });
      expect(row.outcome).not.toBe("passed");
    }
    const committee = at("2", "2026-02-05", "Finance Committee", "Approved", "passed");
    expect(build(ai(), [first, committee])[0]).toMatchObject({ date: "2026-01-05", outcome: "passed" }); // prettier-ignore
  });
  it("a passed and a failed motion of one meeting are both told", () => {
    const [row] = build(ai(), [
      item({ item_id: "1" }),
      item({ item_id: "2", action: "motion to approve failed", outcome: "failed", decided: "failed" }), // prettier-ignore
    ]);
    expect(row.outcome).toBe("other");
    expect(row.outcome_text).toMatch(/Approved.*motion to approve failed/);
  });
  it("a settlements correction may name the fields that changed, and no other words", () => {
    const words = (fields: string[]) => t.freeWords(TOPICS.get("settlements"), { fields });
    expect(words(["outcome", "status", "amount_usd"])).toEqual([]);
    expect(words(["paid to the claimant"])).toEqual(["fields"]);
  });
  it("puts back a hidden phrase from the item's own title only", () => {
    const topic = TOPICS.get("no-competitive-bidding");
    const titles = ["Approval of a bid waiver to Example Learning", "Approval of a bid waiver to Example Produce"]; // prettier-ignore
    const kept = titles.map((title, n) => item({ item_id: String(n + 1), matter_file: `26-${n}`, title: "Approval of a bid waiver to [name withheld]", [t.RAW]: { title, action: "Approved" } })); // prettier-ignore
    const { settled } = t.planJudgements(topic, kept, new Map());
    const text = t.answerText(JSON.stringify(titles.map((x) => ({ EventItemTitle: x }))));
    const stored = () => ({ source_url: "https://example.gov/api", sha256: "a".repeat(64), text, votes: [] }); // prettier-ignore
    const { rows } = t.buildRows(topic, { mask: (x: any) => x, maskBody: (x: any) => x, kept, judgements: settled, previous: [], stored, asOf: "2026-12-23", notNames: ["Example Learning", "Example Produce"] }); // prettier-ignore
    expect(rows.map((r: any) => r.quote).sort()).toEqual(titles);
  });
});

describe("causes found in governments new to a topic (2026-12-25)", () => {
  const M = "[name withheld]";
  const kind = (id: string, title: string) => TOPICS.get(id).classify(title)?.kind ?? null;
  const raw = (title: string, masked: string): string =>
    t.unmask(masked, t.wordsOf(title), [], title).text;

  it("shows a department, a state, a company and an agenda letter", () => {
    expect(
      raw("Bids from Q.R.S. Electronics and Services", `Bids from ${M} and Services`),
    ).toContain("Q.R.S. Electronics"); // prettier-ignore; pr-gate: allow
    expect(
      raw(
        "Route 5, Sampleton, NY Applicant: Sampleton PV, LLV for a permit",
        `Route 5, Sampleton, ${M} Applicant: ${M} for a permit`,
      ),
    ).toBe("Route 5, Sampleton, NY Applicant: Sampleton PV, LLV for a permit"); // prettier-ignore; pr-gate: allow
    expect(raw("B. Briefing and notice of hearing", `${M} and notice of hearing`)).toBe(
      "B. Briefing and notice of hearing",
    ); // prettier-ignore; pr-gate: allow
  });
  it("never shows the person who stands beside a department", () => {
    for (const dept of ["Purchasing Dept", "Public Works Dept"]) {
      const title = `Approve order (submitted by Gerald Voss, ${dept}.).`;
      const shown = raw(title, `Approve order (submitted by ${M}, ${M}.).`);
      expect(shown).toContain("Dept.).");
      expect(shown).not.toMatch(/Gerald|Voss/);
    }
    expect(raw("Sent by Gerald Voss Purchasing Dept today", `Sent by ${M} today`)).toBe(
      `Sent by ${M} today`,
    ); // prettier-ignore; pr-gate: allow
    expect(raw("Sent by Gerald Voss today", `Sent by ${M} today`)).toBe(`Sent by ${M} today`); // pr-gate: allow
  });

  it.each([
    ["government-ai", "Oath of Office for a Police Officer (AI)", null],
    ["government-ai", "AI Business Workshop", null],
    ["government-ai", "Policy on the use of Artificial Intelligence (AI)", "policy"],
    ["immigration-enforcement", "ICE BREAKER", null],
    ["immigration-enforcement", "Reaffirming the City's stance on immigration enforcement", "position"], // prettier-ignore
    ["immigration-enforcement", "Resolution to accept and appropriate $5,000 from Immigration and Customs Enforcement", "grant"], // prettier-ignore
    ["housing-zoning", "Invoice recommended for payment from the Housing Production Plan", null],
    ["energy-siting", "Pay request #3 for the water tower and transmission line", null],
    ["energy-siting", "Award of contract for WWTP solar project", null],
    ["energy-siting", "Presentation and public comment on a zoning text amendment for battery energy storage systems", "rules"], // prettier-ignore
    ["housing-zoning", "Zoning ordinance text amendment on commercial vehicles, residential parking requirements", null], // prettier-ignore
    ["housing-zoning", "Development code amendment: manufactured home and recreational vehicle regulations", "residential_rules"], // prettier-ignore
    ["housing-zoning", "Zoning code amendment on housing of fowl in residential districts", null],
    ["no-competitive-bidding", "Appointments to the Competitive, Non-Competitive, Exempt and Labor Class", null], // prettier-ignore
    ["settlements", "Accept the sum of $50 in settlement of the City of Example's claim for damages", null], // prettier-ignore
    ["settlements", "Settlement of all claims arising out of an auto incident", "vehicle"],
  ])("%s: %s", (id, title, want) => {
    expect(kind(id, title)).toBe(want);
  });

  it("takes a kind from the heading or the motion, and keeps the words", () => {
    const topic = { ...TOPICS.get("immigration-enforcement"), step_of: stepBeyond, advises };
    const title = "Immigration enforcement activity in Example City";
    const under = (section: string, over = {}) =>
      build(topic, [item({ title, section, action: null, outcome: null, ...over })])[0];
    expect(under("NEW BUSINESS – RESOLUTIONS")).toMatchObject({ category: "position", label_from: "heading", label_words: "NEW BUSINESS – RESOLUTIONS" }); // prettier-ignore
    expect(under("Discussion")).toMatchObject({ category: "discussion", label_from: "heading" });
    expect(under("Old Business", { action: "Approve Resolution 26-3", outcome: "passed" })).toMatchObject({ category: "position", label_from: "motion" }); // prettier-ignore
    // A committee's report holds real items, and an item voted on was more than a talk.
    for (const s of ["Committee Reports", "Motions, orders and resolutions", "Old Business"])
      expect(under(s)).toMatchObject({ category: "not_named", label_from: "title" });
    expect(under("Discussion", { action: "Approved", outcome: "passed" }).category).toBe("not_named"); // prettier-ignore
  });
  it("says when an item was only listed for a later meeting", () => {
    const row = build(ai(), [item({ section: "FUTURE AGENDA ITEMS - 9:30 PM", action: null, outcome: null })])[0]; // prettier-ignore
    expect(row).toMatchObject({ outcome: null });
    expect(row.outcome_text).toMatch(/later meeting/);
  });
  it("a 1st reading is a first reading, and a fine or a floor is no amount", () => {
    const topic = { ...TOPICS.get("housing-zoning"), step_of: stepBeyond, advises };
    const title = "Ordinance amending the zoning code on accessory dwelling units, with a fine not to exceed Two Thousand Dollars ($2,000.00) (1st Reading)"; // prettier-ignore
    expect(build(topic, [item({ title })])[0]).toMatchObject({ outcome: "other", amounts: [] });
    const bids = TOPICS.get("no-competitive-bidding");
    expect(bids.own_amounts("waiving bids, expenditure of funds in excess of $50,000.00")).not.toContain("50,000"); // prettier-ignore
    expect(bids.own_amounts("sole source, not to exceed $7,000")).toContain("7,000");
  });
});
