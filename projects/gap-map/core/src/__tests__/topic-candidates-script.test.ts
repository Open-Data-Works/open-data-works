// The rules of scripts/topic-candidates.mjs, on invented places, companies and people.
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { wilson } from "../trust.js";
import { buildScriptTree } from "./script-tree.js";

/** What the script's own modules give back is checked by these tests, not by the compiler. */
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
const LIB = resolve(__dirname, "../../../scripts/lib/topic-candidates");
const lib = async (name: string): Promise<any> => import(pathToFileURL(join(LIB, name)).href);
const { readListing, readMatter, NOTES } = await lib("outcome.mjs");
const text = await lib("text.mjs");
const rows = await lib("rows.mjs");
const check = await lib("check.mjs");
const { CANDIDATE_TOPICS } = await lib("topics.mjs");

let nextId = 1;
const item = (over: Record<string, unknown> = {}, meeting: Record<string, unknown> = {}) => ({
  item_id: String(nextId++),
  meeting_id: "m1",
  government_id: "g1",
  platform: "legistar",
  matter_file: "",
  matter_type: "",
  matter_status: "",
  title: "Resolution adopting a policy",
  action: "approved",
  outcome: "passed",
  snapshot_id: "7",
  government: { name: "City of Exampleton", state: "CA", population: "5000" },
  ...over,
  meeting: {
    body: "City Council",
    meeting_date: "2026-03-01",
    detail_url: "https://example.gov/m1",
    ...meeting,
  },
});

describe("what a recorded action says", () => {
  const read = (over: Record<string, unknown>, governing = true) =>
    readListing(item(over), governing);

  it("passes only a final approval by the governing body", () => {
    expect(read({}).outcome).toBe("passed");
    expect(read({ action: "Approved as recommended" }).outcome).toBe("passed");
    expect(read({ action: "to approve the Consent Agenda, as presented" }).outcome).toBe("passed");
    expect(read({}, false)).toMatchObject({ outcome: "other", text: `approved (${NOTES.board})` });
  });

  it.each([
    ["Referred to committee", "step"],
    ["Introduced", "step"],
    ["Passed first reading", "step"],
    ["Public hearing closed", "step"],
    ["Recommended for approval", "step"],
    ["Received and filed", "step"],
    ["Set a public hearing for May 4", "step"],
    ["Tabled", "put_off"],
    ["Continued", "put_off"],
    ["Withdrawn", "put_off"],
  ])("%s decides nothing", (action, note) => {
    expect(read({ action })).toMatchObject({
      outcome: "other",
      text: `${action} (${NOTES[note]})`,
    });
  });

  it.each([
    "Introduce an Ordinance amending the zoning code",
    "Set a public hearing on short-term rentals",
    "First and Second Reading of Ordinance 5",
    "Colleagues Memorandum: limits on city property",
  ])("does not pass a title that is itself a step: %s", (title) => {
    expect(read({ title }).outcome).toBe("other");
  });

  it("does not say that a discussion passed something", () => {
    expect(read({ title: "Discussion of the AI policy" }).text).toBe(`approved (${NOTES.talk})`);
    expect(read({ title: "Discussion and action to adopt the AI policy" }).outcome).toBe("passed");
  });

  it("passes an ordinance only when the reading is known to be the last", () => {
    const title = "An ordinance on accessory dwelling units";
    expect(read({ title }).text).toBe(`approved (${NOTES.reading})`);
    expect(read({ title, matter_status: "Passed" }).outcome).toBe("passed");
    expect(read({ title, action: "adopted on second reading" }).outcome).toBe("passed");
    expect(read({ title, action: "approved on first reading and moved to second reading" }).outcome).toBe("other"); // prettier-ignore
    const county = { name: "County of Sample", state: "SC" };
    expect(read({ title: `Second Reading: ${title}`, government: county }).outcome).toBe("other");
    expect(read({ title: `Third Reading: ${title}`, government: county }).outcome).toBe("passed");
  });

  it("reads a denial, and a motion that failed, as what they are", () => {
    expect(read({ action: "Denied" }).outcome).toBe("failed");
    expect(read({ action: "Approved", outcome: "failed" }).outcome).toBe("failed");
    expect(read({ action: "Denied", outcome: "failed" })).toMatchObject({ outcome: "other", text: `Denied (${NOTES.failed})` }); // prettier-ignore
    expect(read({ action: "Tabled", outcome: "failed" }).outcome).toBe("other");
    expect(read({ action: "Approve the consent calendar", outcome: "failed" }).outcome).toBe("other"); // prettier-ignore
  });

  it("does not call hearing a report, or an unclear vote, a decision", () => {
    expect(read({ title: "Accept the Sheriff's report on detainers" }).text).toContain(NOTES.talk);
    expect(read({ action: "acted on as follows:" }).text).toBe(`acted on as follows; the vote is marked passed (${NOTES.acted})`); // prettier-ignore
    expect(read({ action: "received", title: "Consider adopting Resolution No. 4" }).text).toContain("marked passed"); // prettier-ignore
  });

  it.each([
    "Approved for Second Reading",
    "Passed to a second reading",
    "Passed to third reading",
    "Approved, first and second readings",
    "Removed from the Consent Agenda",
    "Pulled from Consent Calendar",
    "Withdrawn from the consent agenda",
    "Adopt the amendment",
  ])("does not pass a matter on: %s", (action) => {
    expect(read({ action, title: "Resolution on parking", matter_status: "Passed" }).outcome).toBe("other"); // prettier-ignore
  });

  it.each([
    ["Municipal Code Amendment No. 9 on parking", "CA"],
    ["Consider Amendments to the Sample County Land Development Code", "FL"],
    ["Comprehensive Plan Text Amendment Transmittal", "FL"],
    ["Housing Element Annual Progress Report", "CA"],
    ["Introduction of Local Law 5 of 2026", "NY"],
  ])("does not know %s as decided", (title, state) => {
    const i = item({ title });
    expect(readListing({ ...i, government: { ...i.government, state } }, true).outcome).toBe("other"); // prettier-ignore
  });

  it("says what is known of an item on the consent agenda", () => {
    const quiet = { action: "", outcome: "", section: "CONSENT CALENDAR" };
    expect(read(quiet)).toMatchObject({ outcome: "other", text: NOTES.on_consent });
    expect(read({ ...quiet, consent: "passed" })).toMatchObject({ outcome: "passed", text: "approved with the consent agenda" }); // prettier-ignore
    expect(read({ ...quiet, consent: "passed" }, false).outcome).toBe("other");
    const agenda = (over = {}) => item({ title: "Consent Agenda", action: "Approved", ...over });
    expect(rows.consentVotes([agenda()]).get("m1")).toBe("passed");
    expect(rows.consentVotes([agenda({ action: "Approved, except item 4" })]).size).toBe(0);
    expect(rows.consentVotes([agenda(), item({ action: "Pulled from consent" })]).size).toBe(0);
  });

  it("takes adopting under a suspended rule for an adoption", () => {
    expect(read({ action: "Adopt unanimously under suspension of Rule 2" }).outcome).toBe("passed");
    expect(read({ action: "Suspend the rules" }).outcome).toBe("other");
  });

  it("passes a law that takes one vote", () => {
    const ny = { name: "Town of Sample", state: "NY" };
    expect(read({ title: "Adopt Local Law 8 on batteries", government: ny }).outcome).toBe("passed"); // prettier-ignore
    expect(read({ title: "Adoption of an emergency ordinance on parking" }).outcome).toBe("passed");
  });

  it("says a motion has no result, and nothing for words that say nothing", () => {
    expect(read({ action: "Approve", outcome: "" }).text).toBe(`Approve (${NOTES.motion})`);
    expect(read({ action: "Motion 4", outcome: "" }).outcome).toBeNull();
    expect(read({ action: "", outcome: "passed" }).outcome).toBe("other");
  });

  it("reads the file's own status when the listing has no action, and says that is all", () => {
    const none = { action: "", outcome: "", matter_status: "Passed" };
    expect(read(none)).toMatchObject({ outcome: "other", text: `the file's status is Passed (${NOTES.file})` }); // prettier-ignore
    expect(read(none, false).outcome).toBeNull();
    expect(read({ ...none, matter_status: "Agenda Ready" }).outcome).toBeNull();
    expect(read({ action: "approve", outcome: "", matter_status: "Passed" }).text).toBe(`approve; the file's status is Passed (${NOTES.file})`); // prettier-ignore
  });

  it("says a council's work session is a work session", () => {
    const it1 = item({ action: "Approve" }, { body: "City Council Work Session" });
    expect(readListing(it1, false)).toMatchObject({ outcome: "other", text: `Approve (${NOTES.work})` }); // prettier-ignore
    const board = item({ action: "Approve" }, { body: "Arts Board Work Session" });
    expect(readListing(board, false).text).toBe(`Approve (${NOTES.board})`);
  });

  it("does not call a motion about comments a decision on the matter", () => {
    const action = "Motion to provide the comments to counsel, who will continue negotiations";
    expect(read({ action })).toMatchObject({ outcome: "other", text: `${action} (${NOTES.step})` });
  });

  it("does not take waiving the first reading for a first reading", () => {
    expect(read({ title: "Text amendment on batteries (Request to Waive First Reading)" }).outcome).toBe("passed"); // prettier-ignore
  });

  it("says when one item introduces an ordinance and adopts a resolution", () => {
    const title =
      "Ordinance introduction - an ordinance on parking and resolution adopting a policy";
    expect(read({ title, action: "adopted" }).text).toBe(`adopted (${NOTES.two_acts})`);
  });

  it("knows a resolution by its opening words, whatever else they hold", () => {
    expect(read({ title: "RESOLUTION CLARIFYING THE COMMUNICATION WITH FEDERAL AGENCIES" }).outcome).toBe("passed"); // prettier-ignore
    expect(read({ title: "A resolution amending the Land Development Ordinance manual" }).outcome).toBe("passed"); // prettier-ignore
    expect(read({ title: "Resolution adopting Ordinance No. 4" }).text).toContain(NOTES.reading);
  });

  it("takes approving staff's recommendation for a vote", () => {
    expect(read({ action: "Approve staff's recommendation" }).outcome).toBe("passed");
    expect(read({ action: "Recommended by staff" }).text).toContain(NOTES.step);
  });
});

describe("one matter over several meetings", () => {
  const governing = (body: string) => body === "City Council";
  it("reports the decision, not the committee before it", () => {
    const m = readMatter(
      [item({}, { meeting_date: "2026-04-01" }), item({ action: "recommended for approval" }, { body: "Planning Commission", meeting_date: "2026-03-01" })], // prettier-ignore
      governing,
    );
    expect(m.outcome).toBe("passed");
    expect(m.item.meeting.meeting_date).toBe("2026-04-01");
  });
  it("does not call a vote final when the item came back", () => {
    const m = readMatter([item(), item({ action: "", outcome: "" }, { meeting_date: "2026-05-01" })], governing); // prettier-ignore
    expect(m).toMatchObject({ outcome: "other", text: `approved (${NOTES.back})` });
  });
  it("moves on from a tabling when a later meeting took the item up", () => {
    const on = (meeting_date: string, action: string) => item({ action }, { meeting_date });
    const last = (a: unknown, b: unknown) => readMatter([a, b], () => true).text;
    expect(last(on("2026-01-05", "Tabled"), on("2026-02-05", "Recommended for approval"))).toContain("Recommended"); // prettier-ignore
    expect(last(on("2026-03-05", "Tabled"), on("2026-02-05", "Recommended for approval"))).toContain("Tabled"); // prettier-ignore
  });

  it("does not choose between different results on one day", () => {
    expect(readMatter([item(), item({ action: "Denied" })], governing).text).toContain(NOTES.mixed);
  });
});

describe("what each topic takes", () => {
  const kind = (id: string, title: string) =>
    CANDIDATE_TOPICS.find((t: { id: string }) => t.id === id).classify(title)?.kind ?? null;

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
    ["settlements", "Authorize settlement of the lawsuit styled, Pat Sample v. City of Example, Cause No. 1", "not_said"], // prettier-ignore
    ["settlements", "Vote on Settlement Approval in Case 25LA999", "not_said"],
    ["settlements", "Resolution No. 1 - Settlement Agreement - Sample v TXI - 10 minutes", "not_said"], // prettier-ignore
    ["settlements", "Class Action Settlement of Pat Sample, et al. v. City of Example", "not_said"],
    ["settlements", "Approving a settlement in Sample v. City of Example. (Note: The Council may convene in closed session to confer with legal counsel.)", "not_said"], // prettier-ignore
    ["settlements", "Settlement of a claim of inverse condemnation, Sample v. City of Example", "not_said"], // prettier-ignore
    ["settlements", "Settlement of Sample v. Example Police Association and City of Example", "not_said"], // prettier-ignore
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
    ["settlements", "Settlement of Workers’ Compensation claim, Sample v. City of Example", null],
    ["settlements", "Vote on Settlement Approval in Case 23WC01234", null],
    ["settlements", "Settlement of the claim of P.S., an infant, v. City of Example", null],
    ["settlements", "Stipulation to settle tax certiorari claim, Example LLC v. Town of Sample", null], // prettier-ignore
    ["settlements", "Settlement of claim for an easement, Sample v. City of Example", null],
    ["settlements", "Execute a settlement agreement to provide settlement and full compensation for services, claim 1", null], // prettier-ignore
    ["settlements", "Pre-Litigation Settlement resolves all outstanding invoices for Example LLC", null], // prettier-ignore
    ["settlements", "Accept payment of $10 in settlement of a claim against an insurer", null],
    ["settlements", "Participation in the national opioid litigation settlement", null],
    // Nothing is settled yet.
    ["settlements", "Authorize a settlement offer of $1,500 in Sample v. Example County: make a settlement offer", null], // prettier-ignore
    ["settlements", "Consult with the Township attorney regarding trial or settlement strategy, Case No. 1", null], // prettier-ignore
    ["settlements", "Receive public report of litigation settlement agreements that became final", null], // prettier-ignore
  ])("%s: %s", (id, title, want) => {
    expect(kind(id, title)).toBe(want);
  });

  it("only gives kinds that its page can label", () => {
    for (const t of CANDIDATE_TOPICS) {
      expect(Object.keys(t.categories).length).toBeGreaterThan(1);
      expect(t.id).toMatch(/^[a-z-]+$/);
    }
    expect(new Set(CANDIDATE_TOPICS.map((t: { prefix: string }) => t.prefix)).size).toBe(6);
  });
});

describe("quotes", () => {
  it("keeps a long title's opening words and the words that matter, within the limit", () => {
    const long = `Ordinance 12 on ${"many other things ".repeat(30)}and sole source purchases ${"etc ".repeat(40)}`;
    const q = text.quoteAround(long, /sole source/);
    expect(q.length).toBeLessThanOrEqual(text.QUOTE_MAX);
    expect(q).toMatch(/^Ordinance 12 .*sole source/);
    expect(text.quoteStands(q, text.wordsOf(long))).toBe(true);
    expect(text.quoteStands(q.replace("sole", "only"), text.wordsOf(long))).toBe(false);
  });
  it("leaves out who brought or presents the item", () => {
    expect(text.withoutSponsors("AI policy (Councilmember Sample)")).toBe("AI policy ...");
    expect(text.withoutSponsors("Article 9. Parking (Doe, TMM3; Roe, et al.)")).toBe("Article 9. Parking ..."); // prettier-ignore
    expect(text.withoutSponsors("Text Amendment - Zoning Official Pat Sample")).toBe("Text Amendment ..."); // prettier-ignore
    expect(text.withoutSponsors("AI policy. This item is requested by Pat Sample, Chair.")).toBe("AI policy ..."); // prettier-ignore
    expect(text.withoutSponsors("MOTION, submitted by Councilmember Doe, WE MOVE that it stop")).toBe("... WE MOVE that it stop"); // prettier-ignore
    expect(text.withoutSponsors("Battery storage (BESS)")).toBe("Battery storage (BESS)");
  });
  it("never cuts the words that put the item on the list", () => {
    expect(rows.quoteOf("Asking for local control of siting (Wind/Solar Projects)", /solar/i)).toContain("Solar"); // prettier-ignore
    expect(rows.quoteOf("AI policy (Councilmember Sample)", /AI/)).toBe("AI policy ...");
    expect(rows.quoteOf("Site plan submitted by Sample Solar LLC", /solar/i)).toContain("Solar");
  });
  it("leaves out who presents a sole source item", () => {
    expect(text.withoutSponsors("Lease of docks. This is a sole source item. - Pat Sample")).toBe("Lease of docks. This is a sole source item. ..."); // prettier-ignore
  });
  it("reads no amount from a figure with two points, or one cut before its million", () => {
    expect(text.dollarAmounts("a pump for $78.952.80")).toEqual([]);
    expect(text.dollarAmounts("a pump for $78,952.80, and $4.5 million")).toEqual([78952.8, 4.5e6]);
    for (let n = 180; n < 300; n++) {
      const at = "Sole source agreement with Example Co. for software".padEnd(n, " and support");
      const q = text.quoteAround(`${at} not to exceed $4.5 million for five years ${"and more ".repeat(12)}`, /sole source/i); // prettier-ignore
      expect(text.dollarAmounts(q)).not.toContain(4.5);
    }
  });
  it("does not end a cut on an amount that is per year", () => {
    for (let n = 180; n < 300; n++) {
      const at = "Sole source agreement with Example Co. for software".padEnd(n, " and support");
      const q = text.quoteAround(`${at} not to exceed $75,000 per year for five years of service ${"and more ".repeat(9)}`, /sole source/i); // prettier-ignore
      expect(q).not.toMatch(/\$75,000( per)?( \.\.\.)?$/);
    }
  });
  it("shows what is bought when the title opens with the legal finding", () => {
    const long = `Under Policy No. 9, determine that a sole source is warranted ${"by the best interests of the county ".repeat(9)}and approve an agreement with Example Co. for cabling ${"at county sites ".repeat(9)}`; // prettier-ignore
    const topic = CANDIDATE_TOPICS.find((t: { prefix: string }) => t.prefix === "nb");
    const q = rows.quoteOf(long, topic.classify(long).focus, topic.subject);
    expect(q).toMatch(/sole source.*agreement with Example Co\./);
    expect(q.length).toBeLessThanOrEqual(text.QUOTE_MAX);
    expect(text.quoteStands(q, text.wordsOf(long))).toBe(true);
  });
  it("never cuts off the word not", () => {
    const long = `Approval of a purchase order for parts ${"for the highway division ".repeat(12)}per state law not suitable for competitive bids (Sole Source - only dealer) ${"in the region ".repeat(8)}`; // prettier-ignore
    const q = text.quoteAround(long, /sole source/i);
    expect(q).toContain("not suitable");
    expect(q.length).toBeLessThanOrEqual(text.QUOTE_MAX);
  });
  it("reads amounts, not addresses", () => {
    expect(text.dollarAmounts("$1.5 million, then $20,000 and $20,000")).toEqual([1500000, 20000]);
    expect(text.dollarAmounts("$500,000 K Street")).toEqual([500000]);
  });
  it("reads a quoted CSV across chunks", async () => {
    const got = [];
    for await (const r of text.readCsv(['a,b\n1,"x ', '""y"', '"\nz"\n'])) got.push(r);
    expect(got).toEqual([{ a: "1", b: 'x "y"\nz' }]);
  });
});

describe("rows", () => {
  const topic = CANDIDATE_TOPICS.find((t: { id: string }) => t.id === "government-ai");
  const title = "Resolution adopting an Artificial Intelligence (AI) policy";
  const find = (items: unknown[], over: Record<string, unknown> = {}) =>
    rows.findMatters(topic, items, { isGoverning: () => true, guard: () => null, ...over });

  it("joins one file's meetings and keeps ids over a refresh", () => {
    const items = [item({ title, matter_file: "26-1" }), item({ title, matter_file: "26-1", action: "introduced" }, { meeting_date: "2026-02-01" })]; // prettier-ignore
    const { matters } = find(items);
    expect(matters).toHaveLength(1);
    expect(matters[0].dates).toEqual(["2026-02-01", "2026-03-01"]);
    const stored = new Map([[7, { source_url: "https://example.gov/api", sha256: "a".repeat(64), words: text.answerWords(JSON.stringify({ t: title })) }]]); // prettier-ignore
    const first = rows.toRows(topic, matters, { stored, asOf: "2026-12-23" });
    expect(first.rows[0]).toMatchObject({ id: "ai-0001", category: "policy", outcome: "passed", outcome_basis: "platform", status: "shown" }); // prettier-ignore
    const again = rows.toRows(topic, matters, { stored, asOf: "2026-12-30", previous: first.rows, lastId: 9 }); // prettier-ignore
    expect(again.rows[0]).toMatchObject({ id: "ai-0001", added_on: "2026-12-23" });
    const gone = rows.toRows(topic, matters, { stored: new Map(), asOf: "2026-12-23" });
    expect(gone).toMatchObject({ rows: [], missing: [expect.anything()] });
  });
  it("joins one article listed under a body's own lead-in", () => {
    const words =
      "Resolution asking the town to adopt an Artificial Intelligence (AI) policy for staff";
    const at = (t: string) => item({ title: t, platform: "civicclerk" });
    const { matters } = find([at(`Article 17. ${words}`), at(`(WA 17) Presentation, Discussion and Possible Vote on WA 17 ${words}`), at("AI Policy"), at("Discussion: AI Policy")]); // prettier-ignore
    expect(matters).toHaveLength(3);
  });
  it("leaves out what a guard or a reader refuses", () => {
    const i = item({ title });
    expect(find([i], { guard: () => "masked_words" })).toMatchObject({ matters: [], left: { masked_words: 1 } }); // prettier-ignore
    const rulings = new Map([[rows.titleKey(i), { drop: "unclear" }]]);
    expect(find([i], { rulings }).matters).toHaveLength(0);
  });
  it("never marks a candidate publishable", () => {
    const rowsText = rows.rowsFile(topic, "2026-12-23", [], 0);
    const meta = JSON.parse(rows.metaFile(topic, { asOf: "2026-12-23", rows: [], rowsText, searched: {}, limits: [], check: { passed: true, data_sha256: "other", block: {} } })); // prettier-ignore
    expect(meta).toMatchObject({ publishable: false, accuracy: null });
  });
});

describe("the blind check", () => {
  const ids = ["ai-0001", "ai-0002"];
  it("needs one verdict for every drawn row, and a reason for a wrong one", () => {
    expect(() => check.readVerdicts("ai-0001 ok", ids)).toThrow("no verdict for ai-0002");
    expect(() => check.readVerdicts("ai-0001 wrong\nai-0002 ok", ids)).toThrow("what is wrong");
    expect(() => check.readVerdicts("ai-0003 ok", ids)).toThrow("not drawn");
  });
  it("does not keep the private name a reader reports", () => {
    const v = check.readVerdicts("ai-0001 ok\nai-0002 wrong private_name: Pat Sample", ids);
    const scored = check.scoreRound(v, { seed: 1, on: "2026-12-23", pool: 2, data_sha256: "a" });
    expect(scored.private_names_found).toBe(1);
    expect(JSON.stringify(scored)).not.toContain("Sample");
  });
  const round = (right: number, sha: string, names = 0) => ({
    seed: right,
    checked_at: "2026-12-23",
    data_sha256: sha,
    n: 60,
    right,
    private_names_found: names,
    wrong: {},
    ids: [], // prettier-ignore
  });
  it("passes at 95% of 120 rows of one file", () => {
    const pool = (...rounds: unknown[]) => check.poolChecks({ rounds }, wilson, 500).passed;
    expect(pool(round(57, "a"), round(57, "a"))).toBe(true);
    expect(pool(round(57, "a"), round(56, "a"))).toBe(false);
    // Titles show as published: a name in one does not fail the check (odw-show-and-label-2026-12-23).
    expect(pool(round(60, "a"), round(60, "a", 1))).toBe(true);
    expect(pool(round(57, "a"))).toBe(false);
    expect(pool(round(40, "a"), round(60, "b"))).toBe(false);
    expect(pool(round(60, "a"), { ...round(0, "a"), n: 0 })).toBe(false);
    expect(check.poolChecks({ rounds: [round(58, "a")] }, wilson, 60).passed).toBe(true);
  });
  it("counts a private name wherever the reader wrote it", () => {
    const v = check.readVerdicts("ai-0001 ok\nai-0002 wrong outcome: a step; private_name: Pat Sample", ids); // prettier-ignore
    const scored = check.scoreRound(v, { seed: 1, on: "2026-12-23", pool: 2, data_sha256: "a" });
    expect(scored).toMatchObject({ private_names_found: 1, wrong: { "ai-0002": "private_name" } });
  });
  it("after two rounds needs two rounds of the same rows file", () => {
    const old = [round(50, "a"), round(52, "b")];
    expect(check.poolChecks({ rounds: [...old, round(60, "c")] }, wilson).passed).toBe(false);
    const both = check.poolChecks({ rounds: [...old, round(57, "c"), round(57, "c")] }, wilson);
    expect(both).toMatchObject({ passed: true, block: { n: 120, right: 114 } });
  });
});

it("refuses a working folder inside the repository", () => {
  const tree = buildScriptTree();
  try {
    const run = (dir: string) =>
      spawnSync(process.execPath, [join(tree.scripts, "topic-candidates.mjs"), "sample", "--dir", dir], { encoding: "utf8" }); // prettier-ignore
    expect(run(join(tree.scripts, "lib")).stderr).toContain("outside the repository");
    expect(run(mkdtempSync(join(tmpdir(), "tc-"))).stderr).toContain("--topic is required");
  } finally {
    tree.cleanup();
  }
}, 60_000);
