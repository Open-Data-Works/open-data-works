// scripts/lib/trackers.mjs: the rules behind docs/research/trackers. Pure functions and committed
// files only; no network and no database. Names below are invented.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { repoMeetingName, repoText } from "../name-screen.js";

const LIB = resolve(__dirname, "../../../scripts/lib/trackers.mjs");
const HOME = resolve(__dirname, "../../../../../docs/research/trackers");
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
let t: any;
beforeAll(async () => {
  t = await import(pathToFileURL(LIB).href);
});

const topic = {
  id: "demo",
  prefix: "dm",
  title: "Demo",
  definition: "Demo",
  categories: { adopted: "Rule adopted", open: "Rule on the agenda" },
  undecided: { adopted: "open" },
  facets: {},
  limits: [],
};
const item = (over: Record<string, unknown> = {}) => ({
  item_id: "1",
  government_id: "7",
  platform: "legistar",
  matter_file: "26-1",
  title: "An ordinance on data centers",
  action: "",
  outcome: "",
  snapshot_id: "9",
  government: { name: "CITY OF EXAMPLE", state: "OH", population: "10" },
  meeting: { meeting_date: "2026-05-01", body: "Council", detail_url: "https://example.gov/1" },
  ...over,
});
function build(kept: any[], { topic: t2 = topic, ...over }: Record<string, any> = {}) {
  const body = kept.map((i) => ({ EventItemTitle: i.title }));
  return t.buildRows(t2, {
    kept,
    judgements: new Map(kept.map((i) => [Number(i.item_id), { category: "adopted" }])),
    previous: [],
    stored: () => ({
      source_url: "https://example.gov/api",
      sha256: "x",
      text: t.answerText(JSON.stringify(body)),
      votes: [],
    }),
    asOf: "2026-12-23",
    mask: repoText,
    maskBody: repoMeetingName,
    ...over,
  });
}

// The public files print names as published (screen-mode.ts), and rows.json is in a public repo.
describe("private names never reach the repository", () => {
  const NAME = "Zelmira Zquorvath"; // pr-gate: allow (invented name)
  const TITLE = `Appeal by ${NAME}, 12 Elm Street, of the ordinance on data centers that the Planning Commission adopted in May`;
  it("masks whatever the site itself shows", () => {
    expect(repoText(TITLE)).toBe("Appeal by [name withheld], [address withheld], of the ordinance on data centers that the Planning Commission adopted in May"); // prettier-ignore
    expect(repoText(null)).toBeNull();
    expect(repoMeetingName(`Appeal by ${NAME}`)).not.toContain("Zquorvath");
    expect(repoMeetingName("Jane Roe Public Library Board")).toBe("Jane Roe Public Library Board"); // pr-gate: allow (invented name)
  });
  it("keeps a name that stands beside its own office", () => {
    for (const kept of [
      "Moratorium on data centers (Jane Quorvath, Planning & Zoning Director)", // pr-gate: allow (invented name)
      "Agreement With Jane Quorvath in Official Capacity as Example County Sheriff", // pr-gate: allow (invented name)
      "Evaluation of settlement funds (Jane Quorvath, PH Strategist)", // pr-gate: allow (invented name)
    ])
      expect(repoText(kept)).toBe(kept);
    // The mask does know this name without its office.
    expect(repoText("Agreement With Jane Quorvath for data centers")).not.toContain("Quorvath"); // pr-gate: allow (invented name)
    for (const masked of [
      "Appeal by Jane Quorvath, Hollis & Sons Director", // pr-gate: allow (invented name)
      "Appeal by Jane Quorvath in her capacity as trustee of the estate", // pr-gate: allow (invented name)
      "Planning & Zoning Director report on the appeal by Jane Quorvath", // pr-gate: allow (invented name)
      "Appeal by Jane Quorvath (Mary Roe, Planning & Zoning Director)", // pr-gate: allow (invented name)
    ])
      expect(repoText(masked), masked).not.toContain("Quorvath");
  });
  it("masks a title and a motion, also one read from the stored answer", () => {
    const motion = `Approve the appeal by ${NAME}`;
    const votes = [{ name: t.answerText(JSON.stringify([{ EventItemTitle: TITLE }])), motions: [{ name: motion, result: "passed", yes: 5, no: 0 }] }]; // prettier-ignore
    const stored = () => ({ source_url: "https://example.gov/api", sha256: "x", text: t.answerText(JSON.stringify([{ EventItemTitle: TITLE }])), votes }); // prettier-ignore
    for (const i of [
      item({ title: TITLE, action: motion, outcome: "passed" }),
      item({ title: TITLE, platform: "civicclerk" }),
    ]) {
      const out = build([i], { stored });
      expect(out.rows).toHaveLength(1);
      expect(out.rows[0].quote).toContain("Appeal by [name withheld]");
      expect(JSON.stringify(out.rows)).not.toContain("Zquorvath");
      expect(JSON.stringify(out.rows)).not.toContain("Elm");
    }
  });
  it("still finds a quote in the record when an address beside the name is masked too", () => {
    const text = t.answerText(JSON.stringify([{ EventItemTitle: TITLE }]));
    expect(t.quoteInText(repoText(TITLE), text)).toBe(true);
    expect(t.quoteInText(repoText(TITLE).replace("adopted", "rejected"), text)).toBe(false);
  });
  const said = "of the ordinance on data centers that the Planning Commission adopted in May";
  const agenda = (rows: object[]) => {
    const body = JSON.stringify(rows);
    return () => ({ source_url: "https://example.gov/api", sha256: "x", text: t.answerText(body), votes: t.votesOf(body), motions: t.motionsOf(body), sections: t.sectionsOf(body) }); // prettier-ignore
  };
  it("keeps two people's appeals on one agenda apart, each with its own vote", () => {
    const two = [`Appeal by ${NAME} ${said}`, `Appeal by Quillon Vexley ${said}`]; // pr-gate: allow (invented name)
    expect(repoText(two[0]!)).toBe(repoText(two[1]!));
    const vote = (passFail: number, yes: number, no: number) => [{ motionName: "Approve", passFail, yesVotes: yes, noVotes: no }]; // prettier-ignore
    const stored = agenda([
      { agendaObjectItemName: two[0], minutesItemVotes: vote(0, 1, 4) },
      { agendaObjectItemName: two[1], minutesItemVotes: vote(1, 5, 0) },
    ]);
    const kept = two.map((title, n) => item({ item_id: String(n + 1), platform: "civicclerk", title, matter_file: "" })); // prettier-ignore
    const { rows } = build(kept, { stored });
    expect(rows.map((r: any) => r.outcome).sort()).toEqual(["failed", "passed"]);
    expect(new Set(rows.map((r: any) => r.matter_key)).size).toBe(2);
    expect(JSON.stringify(rows)).not.toMatch(/Zquorvath|Vexley/);
    // Built again, both keep their ids.
    const again = build(kept, { stored, previous: rows });
    expect(again.rows.map((r: any) => [r.id, r.outcome])).toEqual(rows.map((r: any) => [r.id, r.outcome])); // prettier-ignore
  });
  it("finds the agenda section of a masked title: a first reading is not a decision", () => {
    const title = `Appeal by ${NAME} ${said}`;
    const stored = agenda([{ agendaObjectItemName: "First Reading", children: [{ agendaObjectItemName: title }] }]); // prettier-ignore
    const { rows } = build([item({ title, action: "Approve", outcome: "passed" })], { stored });
    expect(rows[0]).toMatchObject({ outcome: "other" });
  });
  it("masks rows carried over from an earlier file, and keeps approved phrases", () => {
    const old = build([item({ title: `An ordinance on data centers near Free Standing Park ${said}` })]).rows[0]; // prettier-ignore
    const carried = { ...old, id: "dm-9", item_ids: [], quote: `Appeal by ${NAME} ${said}`, outcome_text: `Approve the appeal by ${NAME}`, detail: { site: `Appeal by ${NAME}` }, body: `Appeal by ${NAME}` }; // prettier-ignore
    const { rows } = build([], { previous: [carried] });
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain("Zquorvath");
    const known = build([], { previous: [carried], notNames: [NAME] }).rows[0];
    expect(known.quote).toContain(NAME);
  });
  it("puts an approved phrase back at the end of a sentence", () => {
    const text = t.answerText(JSON.stringify([{ a: "Signs that are Free Standing." }, { a: "Next item" }])); // prettier-ignore
    expect(() => t.unmask("By [name withheld] now", "by x now", ["[name withheld] and [name withheld]"])).toThrow(/one mask/); // prettier-ignore
    const by = (q: string) => t.unmask(q, "motion by councilmembers quorvath and voss on cameras", ["Councilmembers [name withheld]"]).text; // prettier-ignore
    expect(by("Motion by [name withheld] and Voss on cameras")).toBe("Motion by Councilmembers [name withheld] and Voss on cameras"); // prettier-ignore
    expect(by("[name withheld] and Voss on cameras")).toBe("[name withheld] and Voss on cameras");
    expect(t.unmask("Signs that are [name withheld].", text, ["Free Standing"]).text).toBe("Signs that are Free Standing."); // prettier-ignore
  });
  it("never cuts a quote inside a mask", () => {
    for (let n = 0; n < 60; n++) {
      const long = `${"data centers ".repeat(18)}${"x".repeat(n)} by [name withheld], [address withheld], ${said}`; // prettier-ignore
      expect(t.focusQuote(long, [/data centers/i])).not.toMatch(/\[(?!(name|address) withheld\])/);
    }
  });
  it("keeps the old words out of the corrections when a name was the reason", () => {
    const row = { status: "shown", outcome_text: `Approve the appeal by ${NAME}` };
    expect(JSON.stringify(t.changedFields(["outcome_text"], row, { ...row, outcome_text: "x" }, "private_name"))).not.toContain("Zquorvath"); // prettier-ignore
  });
  it("cannot build without the mask", () => {
    expect(() => build([item()], { mask: undefined })).toThrow(/needs `mask`/);
  });
});

describe("matterOutcome", () => {
  it.each([
    ["passed", "Approved", "passed"],
    ["passed", "Tabled", "other"],
    ["passed", "Denied", "failed"],
    ["passed", "Adv and Do Pass", "other"],
    ["passed", "Recommended for approval", "other"],
    ["passed", "approved for filing", "other"],
    ["failed", "Approve", "failed"],
    ["other", "Approve", null],
    ["", "Approved", null],
  ])("%s with %s is %s", (mark, action, want) => {
    expect(t.matterOutcome(mark, action)).toBe(want);
  });
});

describe("the vote that decided", () => {
  const answer = (votes: unknown[]) =>
    t.votesOf(JSON.stringify({ items: [{ agendaObjectItemName: "Data <b>center</b> rules", minutesItemVotes: votes }] })); // prettier-ignore
  const vote = (motionName: string, passFail: number, yes = 0, no = 0) => ({ motionName, passFail, yesVotes: Array(yes).fill("x"), noVotes: Array(no).fill("x") }); // prettier-ignore

  it("takes the adoption, not the amendment that came after it", () => {
    const v = answer([vote("adopt", 1, 4, 3), vote("Amendment 1", 0, 3, 4)]);
    expect(t.decidingVote(v, "Data center rules")).toMatchObject({
      name: "adopt",
      result: "passed",
    });
  });
  it("calls a motion voted down failed, and one nobody voted on unknown", () => {
    expect(t.decidingVote(answer([vote("Approve", 0, 3, 4)]), "Data center rules").result).toBe("failed"); // prettier-ignore
    expect(t.decidingVote(answer([vote("Approve", 0)]), "Data center rules")).toBeNull();
    expect(t.decidingVote(answer([vote("Approve", -1)]), "Data center rules")).toBeNull();
  });
  it("falls back to a motion to put the item off that passed", () => {
    const v = answer([
      vote("Table this topic until we learn more", 1, 4, 1),
      vote("Bring it back", 0),
    ]);
    expect(t.decidingVote(v, "Data center rules").name).toMatch(/^Table/);
  });
  it("ignores another item's votes and a file that is not JSON", () => {
    expect(t.decidingVote(answer([vote("Approve", 1, 5)]), "Fire truck purchase")).toBeNull();
    expect(t.votesOf("%PDF-1.7")).toEqual([]);
  });
});

describe("names", () => {
  it("masks a litigant and a firm's presenter, and keeps governments and companies", () => {
    const suit = "Jane Example v. City of Sampleton"; // pr-gate: allow (invented)
    expect(t.maskPeople(suit)).toBe("[name withheld] v. City of Sampleton");
    expect(t.maskPeople("Sample County v. Purdue Pharma LP")).toBe("Sample County v. Purdue Pharma LP"); // prettier-ignore
    const bond = "Bond issue Presented by: Jane Example, Firm"; // pr-gate: allow (invented)
    expect(t.maskPeople(bond)).toContain("Presented by: [name withheld]");
    expect(t.maskPeople("Update (Presenter: City Attorney)")).toContain("City Attorney");
  });
});

describe("quotes and amounts", () => {
  it("cuts a long title to the limit around the words searched for, exact but for the cut", () => {
    const title = `${"Consent item about roads and other matters. ".repeat(12)}A rule on data centers is adopted.`;
    const q = t.focusQuote(title, [/data center/i]);
    expect(q.length).toBeLessThanOrEqual(t.QUOTE_MAX);
    expect(q).toMatch(/data center/);
    expect(t.quoteInText(q, t.wordsOf(title))).toBe(true);
    expect(t.quoteInText("A rule on data centres", t.wordsOf(title))).toBe(false);
  });
  it("leaves out an amount taken from another named fund", () => {
    const s = "$5M from Capital Projects Fund and $2M from Opioid Settlement Fund";
    expect(t.dollarAmounts(t.ownFundText(s, "opioid"))).toEqual([2_000_000]);
    expect(t.dollarAmounts(t.ownFundText("$5M from Capital Projects Fund", "opioid"))).toEqual([5_000_000]); // prettier-ignore
  });
  it("sees two terms", () => {
    expect(t.manyTerms("for five years and then ten years")).toBe(true);
    expect(t.manyTerms("a 15-year exemption")).toBe(false);
  });
});

describe("buildRows", () => {
  it("makes one row of a matter's motions and reports the one that settled it", () => {
    const kept = [
      item({ item_id: "1", action: "Passed", outcome: "passed" }),
      item({ item_id: "2", action: "Suspension of the three readings", outcome: "passed" }),
    ];
    const { rows } = build(kept);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ outcome: "passed", outcome_text: "Passed", category: "adopted", item_ids: [1, 2], status: "shown" }); // prettier-ignore
  });
  it("shows a deferral over the step before it, and never as adopted", () => {
    const kept = [
      item({ item_id: "1", action: "Taken off table", outcome: "passed" }),
      item({ item_id: "2", action: "Withdrawn" }),
    ];
    expect(build(kept).rows[0]).toMatchObject({ outcome: "other", outcome_text: "Withdrawn", category: "open" }); // prettier-ignore
  });
  it("keeps both words when one motion passed and another was denied", () => {
    const kept = [
      item({ item_id: "1", action: "approved", outcome: "passed" }),
      item({ item_id: "2", action: "motion failed", outcome: "failed" }),
    ];
    expect(build(kept).rows[0]).toMatchObject({ outcome: "other", outcome_text: "approved; motion failed" }); // prettier-ignore
  });
  it("keeps ids on a second run, also when the items were read again under new ids", () => {
    const first = build([item(), item({ item_id: "5", matter_file: "26-2", title: "Rule two" })]);
    const again = build([item(), item({ item_id: "5", matter_file: "26-2", title: "Rule two" })], { previous: first.rows, lastId: first.lastId }); // prettier-ignore
    expect(again.rows).toEqual(first.rows);
    const reread = build([item({ item_id: "801" })], {
      previous: first.rows,
      lastId: first.lastId,
    });
    expect(reread.rows.map((r: any) => r.id)).toContain("dm-0001");
  });
  it("says so when the motion shown failed, and shows no bare motion as a decision", () => {
    const lost = build([item({ action: "tabled", outcome: "failed" })]).rows[0];
    expect(lost).toMatchObject({ outcome: "other", outcome_text: "tabled; motion failed" });
    const unvoted = build([item({ action: "Adopt", outcome: "other" })]).rows[0];
    expect(unvoted).toMatchObject({ outcome: null, outcome_text: null, category: "open" });
    expect(build([item({ action: "None", outcome: "other" })]).rows[0].outcome).toBeNull();
    expect(build([item({ action: "None", outcome: "passed" })]).rows[0].outcome_text).toBeNull();
  });
  it("does not call a first reading an adoption", () => {
    const read = (title: string) => build([item({ title, action: "Approve", outcome: "passed" })]).rows[0]; // prettier-ignore
    const first = read("Ordinance on data centers - First Reading");
    expect(first).toMatchObject({ outcome: "other", outcome_text: "Approve (first reading)", category: "open" }); // prettier-ignore
    expect(read("Ordinance on data centers, first and final reading").outcome).toBe("passed");
  });
  it("takes a result read by hand from the running text", () => {
    const read = { ...topic, read_outcomes: { "dm-0001": { on: item().meeting.meeting_date, outcome: "passed", outcome_text: "Motion carried", category: "adopted" } } }; // prettier-ignore
    const old = { ...build([item()]).rows[0], item_ids: [], category: "open", status: "shown" };
    const { rows } = build([], { previous: [old], topic: read });
    expect(rows[0]).toMatchObject({ outcome: "passed", category: "adopted", title: "Rule adopted" }); // prettier-ignore
  });
  it("reads no facet from the words a topic ignores", () => {
    const facets = {
      settlement: { label: "Settlement", values: [{ value: "Acme", pattern: "acme" }] },
    };
    const title = "Rules (excluding Acme) on data centers in the city";
    const facet = (over: object) => build([item({ title })], { topic: { ...topic, facets, ...over } }).rows[0].detail; // prettier-ignore
    expect(facet({})).toEqual({ settlement: "Acme" });
    expect(facet({ facets_ignore: "\\(excluding [^)]*\\)" })).toEqual({});
  });
  it("uses a hand reading only for the meeting it was read from", () => {
    const read = { ...topic, read_outcomes: { "dm-0001": { on: "2026-05-01", outcome: "other", outcome_text: "sent on" } } }; // prettier-ignore
    const first = build([item({ action: "Approved", outcome: "passed" })], { topic: read });
    expect(first.rows[0]).toMatchObject({ outcome: "other", outcome_text: "sent on" });
    const meeting = { ...item().meeting, meeting_date: "2026-06-01" };
    const later = item({ item_id: "2", action: "Adopted", outcome: "passed", meeting });
    const next = build([item({ action: "Approved", outcome: "passed" }), later], { topic: read, previous: first.rows }); // prettier-ignore
    expect(next.rows[0]).toMatchObject({ id: "dm-0001", outcome: "passed", outcome_text: "Adopted" }); // prettier-ignore
  });
  it("says when an approval only tells staff what to do", () => {
    const motion = (text: string) => ({ EventItemTitle: item().title, EventItemActionName: "approved", EventItemPassedFlagName: "Pass", EventItemActionText: text }); // prettier-ignore
    const read = (...texts: string[]) => {
      const body = JSON.stringify(texts.map(motion));
      const stored = () => ({ source_url: "https://example.gov/api", sha256: "x", text: t.answerText(body), votes: [], motions: t.motionsOf(body) }); // prettier-ignore
      return build([item({ action: "approved", outcome: "passed" })], { stored }).rows[0];
    };
    expect(read("moved to direct the City Attorney to draft rules")).toMatchObject({ outcome: "other", outcome_text: "approved (a direction to staff)" }); // prettier-ignore
    expect(read("moved to direct staff to return", "moved to adopt").outcome).toBe("passed");
    expect(read("moved to approve the plan and direct staff to sign it").outcome).toBe("passed");
    expect(read("moved to approve the County Attorney to draft an ordinance").outcome).toBe("other"); // prettier-ignore
  });
  it.each([
    ["Order Setting Hearing Date - Tax Abatement", "Court", "", " (sets a hearing)"],
    ["Close Public Hearing on the Creation of Zone 1", "Court", "", " (closes a hearing)"],
    ["Resolution PC26-04, Recommending Adoption of the Plan", "Council", "", " (a recommendation)"],
    ["Data center standards", "Plan Commission", "", " (a planning body's vote)"],
    ["Data center standards", "Finance Committee", "", " (a committee's vote)"],
    ["Council Bill 7078", "City Council", "First Reading", " (first reading)"],
    ["Council Bill 7078", "City Council", "First and Second Reading", null],
    ["Informational Report Regarding Cameras", "City Council", "", " (a report)"],
    ["Discussion and possible action to approve a contract", "City Council", "", null],
    ["Resolution creating Zone 1", "Redevelopment Commission", "", null],
    ["Public hearing and adoption of Ordinance 5", "City Council", "Public Hearings", null],
  ])("tells a step from a decision: %s, %s", (title, body, section, note) => {
    expect(t.stepOfItem({ title, body, section })).toBe(note);
  });
  it("finds the section an item stands under", () => {
    const body = JSON.stringify({ items: [{ agendaObjectItemName: "First Reading", childItems: [{ agendaObjectItemName: "<p>Bill 1</p>" }] }] }); // prettier-ignore
    expect(t.sectionsOf(body)).toEqual([{ name: t.wordsOf("Bill 1"), section: "First Reading" }]);
    expect(t.sectionsOf("no json")).toEqual([]);
  });
  it("says that an item was on the consent agenda, and approved only when nothing came off it", () => {
    const vote = (text: string) => ({ EventItemTitle: "Approve Consent Agenda", EventItemActionName: "approved", EventItemPassedFlagName: "Pass", EventItemActionText: text }); // prettier-ignore
    const read = (...items: object[]) => {
      const body = JSON.stringify(items);
      const stored = () => ({ source_url: "https://example.gov/api", sha256: "x", text: t.answerText(body), votes: [], motions: t.motionsOf(body), consent: t.consentItemsOf(body) }); // prettier-ignore
      return build([item({ action: null, outcome: null })], { stored }).rows[0];
    };
    const own = { EventItemTitle: item().title, EventItemMatterId: 7 };
    const head = { EventItemTitle: "CONSENT AGENDA" };
    expect(read(head, own, vote("moved to approve the consent agenda"))).toMatchObject({ outcome: "passed", outcome_text: t.BY_CONSENT }); // prettier-ignore
    expect(read(head, own, vote("moved to approve the consent agenda except item 4"))).toMatchObject({ outcome: null, outcome_text: t.ON_CONSENT }); // prettier-ignore
    expect(read(head, own)).toMatchObject({ outcome: null, outcome_text: t.ON_CONSENT });
    expect(read(head, { EventItemTitle: "NEW BUSINESS" }, own, vote("moved to approve the consent agenda")).outcome_text).toBeNull(); // prettier-ignore
  });
  it("reads a CivicClerk consent section, too", () => {
    const body = (motion: string) => JSON.stringify({ items: [{ agendaObjectItemName: "Consent Agenda", minutesItemVotes: [{ motionName: motion, passFail: 1 }], childItems: [{ agendaObjectItemName: "Bill 1", minutesItemVotes: [] }] }] }); // prettier-ignore
    expect(t.consentItemsOf(body("Approve"))).toEqual([{ name: t.wordsOf("Bill 1"), approved: true }]); // prettier-ignore
    expect(t.consentItemsOf(body("Approve with item 3 removed"))[0].approved).toBe(false);
    const late = { items: [...JSON.parse(body("Approve")).items, { agendaObjectItemName: "Items pulled from the Consent Agenda" }] }; // prettier-ignore
    expect(t.consentItemsOf(JSON.stringify(late))[0].approved).toBe(false);
  });
  it("reads which items a consent motion leaves out, and which items the portal files as consent", () => {
    const own = (over: object) => ({ EventItemTitle: "Bill 1", EventItemMatterId: 7, ...over });
    const vote = { EventItemTitle: "Consent", EventItemPassedFlagName: "Pass", EventItemActionText: "moved to approve 7.1.1 through 7.8.1, excluding 7.2.1" }; // prettier-ignore
    const read = (over: object, ...rest: object[]) => t.consentItemsOf(JSON.stringify([own(over), ...rest]))[0]?.approved; // prettier-ignore
    const typed = { EventItemMatterType: "Consent Items" };
    expect(read({ ...typed, EventItemAgendaNumber: "7.3.1" }, vote)).toBe(true);
    expect(read({ ...typed, EventItemAgendaNumber: "7.2.1" }, vote)).toBe(false);
    expect(read({ ...typed, EventItemAgendaNumber: null }, vote)).toBe(false);
    const said = (text: string, over: object) => read({ ...typed, ...over }, { ...vote, EventItemActionText: text }); // prettier-ignore
    expect(said("Item 7.2.1 was removed. Motion to approve 7.1.1 through 7.8.1", { EventItemAgendaNumber: "7.2.1" })).toBe(false); // prettier-ignore
    expect(said("approve the rest, excluding 7.2.1 through 7.2.4", { EventItemAgendaNumber: "7.2.3" })).toBe(false); // prettier-ignore
    const list = "motion to approve Items 8-11 and 13-26";
    expect(said(list, { EventItemAgendaNumber: "12." })).toBe(false);
    expect(said(list, { EventItemAgendaNumber: "18." })).toBe(true);
    expect(said("approve", { EventItemActionText: "This item was pulled" })).toBe(false);
    const lease = { EventItemTitle: "Consent to a lease assignment", EventItemMatterId: 9, EventItemPassedFlagName: "Pass" }; // prettier-ignore
    expect(read(typed, lease)).toBe(false);
    expect(read({ EventItemMatterStatus: "Consent Calendar" })).toBe(false);
    expect(read({ EventItemMatterType: "Ordinance" }, vote)).toBeUndefined();
    const head = { EventItemTitle: "CONSENT AGENDA" };
    const heard = t.consentItemsOf(JSON.stringify([head, own({ EventItemMatterType: "Presentation" })])); // prettier-ignore
    expect(heard).toEqual([]);
  });
  it("reads an item numbered under the consent vote as on it, wherever the answer lists it", () => {
    const under = { EventItemTitle: "Bill 1", EventItemMatterId: 7, EventItemAgendaNumber: "B.2" };
    const slot = { EventItemTitle: "REMOVAL OF ITEM(S) FROM CONSENT AGENDA", EventItemAgendaNumber: "A.6" }; // prettier-ignore
    const vote = { EventItemTitle: "CONSIDER APPROVAL OF CONSENT AGENDA ITEMS", EventItemAgendaNumber: "B.", EventItemActionName: "approved", EventItemPassedFlagName: "Pass", EventItemActionText: "to approve consent agenda items as presented" }; // prettier-ignore
    const read = (...items: object[]) => t.consentItemsOf(JSON.stringify(items));
    const name = t.wordsOf("Bill 1");
    expect(read(under, slot, vote)).toEqual([{ name, approved: true }]);
    // Something noted under the slot: what came off the list is then in doubt.
    expect(read(under, { ...slot, EventItemActionText: "B.4 was removed" }, vote)[0].approved).toBe(false); // prettier-ignore
    // Numbered under another part, or under the slot itself: nothing is claimed.
    expect(read({ ...under, EventItemAgendaNumber: "C.2" }, vote)).toEqual([]);
    expect(read({ ...under, EventItemAgendaNumber: "A.6" }, slot, vote)).toEqual([]);
  });
  it("leaves a field that the portal did not fill out of the result", () => {
    const { rows } = build([item({ action: "approve [AGENDA_ITEM_NAME]", outcome: "passed" })]);
    expect(rows[0].outcome_text).toBe("approve");
  });
  it("finds a consent item by a title with a masked name, and takes no side when two differ", () => {
    const items = [
      { name: t.wordsOf("Agreement with Pat Voss for services"), approved: true },
      { name: t.wordsOf("Agreement with Acme for repairs"), approved: false },
    ];
    expect(t.consentOf(items, "Agreement with [name withheld] for services").approved).toBe(true);
    expect(t.consentOf(items, "Agreement with")).toBeUndefined();
    expect(t.consentOf(items, "Another matter")).toBeUndefined();
  });
  it("takes a category, a title and a quote read by hand, but only a quote that is in the record", () => {
    const read = (over: object) => build([item()], { topic: { ...topic, read_outcomes: { "dm-0001": { on: item().meeting.meeting_date, ...over } } } }).rows[0]; // prettier-ignore
    expect(read({ category: "open" })).toMatchObject({ category: "open", title: "Rule on the agenda" }); // prettier-ignore
    expect(read({ quote: "ordinance on data centers" }).quote).toBe("ordinance on data centers");
    expect(() => read({ quote: "ordinance on airports" })).toThrow(/not in the stored copy/);
  });
  it("never reads a failed motion to deny as a denial", () => {
    const read = (flag: string | null, text: string) => {
      const body = JSON.stringify([{ EventItemTitle: item().title, EventItemActionName: "denied", EventItemPassedFlagName: flag, EventItemActionText: text }]); // prettier-ignore
      const stored = () => ({ source_url: "https://example.gov/api", sha256: "x", text: t.answerText(body), votes: [], motions: t.motionsOf(body) }); // prettier-ignore
      return build([item({ action: "denied", outcome: "failed" })], { stored }).rows[0];
    };
    expect(read("Fail", "moved that this be denied")).toMatchObject({ outcome: "other", outcome_text: "denied; the motion to deny failed" }); // prettier-ignore
    expect(read("Fail", "moved that this be approved. The motion failed").outcome).toBe("failed");
    expect(read(null, "moved that this be denied").outcome).toBe("failed");
  });
  it("mends or takes away one detail by hand, or holds the row", () => {
    const first = build([item()]).rows[0];
    const old = { ...first, detail: { term: "5 years", recipient: "Acme LLC" } };
    const by = (read: object) => build([item()], { topic: { ...topic, read_outcomes: { [first.id]: { on: first.date, ...read } } }, previous: [old] }).rows[0]; // prettier-ignore
    expect(by({ detail: { term: "35 years", recipient: null } }).detail).toEqual({ term: "35 years" }); // prettier-ignore
    expect(by({ withhold: [t.nameHash(first.quote.split(" ")[0])] }).quote).toMatch(/^\[name withheld\] /); // prettier-ignore
    expect(by({ hold: "minutes_differ" })).toMatchObject({ status: "held", hold_reason: "minutes_differ", quote: null }); // prettier-ignore
  });
  it("shows the count of a vote the portal left without a result", () => {
    const votes = t.votesOf(JSON.stringify({ items: [{ agendaObjectItemName: item().title, minutesItemVotes: [{ motionName: "Approve", passFail: -1, yesVotes: ["a", "b"], noVotes: ["c"] }] }] })); // prettier-ignore
    const text = t.wordsOf(item().title);
    const stored = () => ({ source_url: "https://example.gov/api", sha256: "x", text, votes });
    const row = build([item({ platform: "civicclerk", action: "Approve", outcome: "other" })], { stored }).rows[0]; // prettier-ignore
    expect(row).toMatchObject({ outcome: "other", outcome_text: "Approve; vote 2 to 1" });
    expect(t.unmarkedVote(votes, item().title, "Table")).toBeNull();
  });
  it("reads a clear count on a plain approval as passed, and nothing less", () => {
    const row = (yes: number, no: number, action = "Approve", over: Record<string, any> = {}) => {
      const i = item({ platform: "civicclerk", action, outcome: "other", ...over });
      const votes = t.votesOf(JSON.stringify({ agendaObjectItemName: i.title, minutesItemVotes: [{ motionName: action, passFail: -1, yesVotes: Array(yes).fill("a"), noVotes: Array(no).fill("b") }] })); // prettier-ignore
      return build([i], { stored: () => ({ source_url: null, sha256: "x", text: t.wordsOf(i.title), votes }) }).rows[0]; // prettier-ignore
    };
    expect(row(5, 0)).toMatchObject({ outcome: "passed", outcome_text: "Approve; vote 5 to 0", category: "adopted" }); // prettier-ignore
    expect(row(4, 2).outcome).toBe("passed");
    // A matter that needs two thirds can fail with a majority; two people may be a committee.
    for (const [yes, no] of [[4, 3], [8, 7], [2, 0], [1, 0], [0, 3]] as const) // prettier-ignore
      expect(row(yes, no), `${yes} to ${no}`).toMatchObject({ outcome: "other", category: "open" });
    // Only a step: another body's vote.
    for (const body of ["Planning Commission", "Finance Subcommittee", "P&Z", "Parks Advisory Board"]) // prettier-ignore
      expect(row(5, 0, "Approve", { meeting: { ...item().meeting, body } }).outcome, body).toBe("other"); // prettier-ignore
    // A step, or an approval that turns the matter down.
    for (const title of [
      "First reading of an ordinance on data centers",
      "Ordinance on data centers, 1st Reading",
      "Ordinance on data centers (Introduction)",
      "Resolution to deny a rezoning for data centers",
      "Resolution denying a permit for data centers",
      "Disapproval of the data center plan",
      "Resolution not to approve data centers",
      "Motion to table the ordinance on data centers",
      "Resolution recommending rules on data centers",
    ])
      expect(row(5, 0, "Approve", { title }).outcome, title).toBe("other");
    expect(row(5, 0, "Approve", { title: "Discuss/Approve/Disapprove data center rules" }).outcome).toBe("passed"); // prettier-ignore
  });
  it("takes only a plain approval's wording for one", () => {
    const by = (action: string, tally: string | null = "7 to 0") => t.carriedByCount({ action, tally, title: "Rules" }); // prettier-ignore
    for (const a of ["Approve", "approved", "Adopt", "Motion to approve", "Move to adopt the resolution", "approve the agenda item as presented."]) // prettier-ignore
      expect(by(a), a).toBe(true);
    for (const a of ["Rec. Approve", "Disapprove", "Approve to table", "Do not approve", "Approve Amendment 1", "Deny", "Motion to approve failed", "Approve - failed", "Rescind approval", "Oppose adoption", "Approve denying the permit", "Approve 1st reading", "Approve introduction", "Approve and forward to City Council", "Approve as recommended"]) // prettier-ignore
      expect(by(a), a).toBe(false);
    expect(by("Approve", null)).toBe(false);
  });
  it("lets a later vote by count follow an earlier result, and says both on one day", () => {
    const votes = t.votesOf(JSON.stringify({ agendaObjectItemName: item().title, minutesItemVotes: [{ motionName: "Approve", passFail: -1, yesVotes: 5, noVotes: 0 }] })); // prettier-ignore
    const stored = (i: any) => ({ source_url: null, sha256: "x", text: t.wordsOf(item().title), votes: i.item_id === "2" ? votes : [] }); // prettier-ignore
    const at = (id: string, day: string, over: object) => item({ item_id: id, platform: "civicclerk", ...over, meeting: { ...item().meeting, meeting_date: day } }); // prettier-ignore
    const failed = at("1", "2026-05-01", { action: "Motion failed", outcome: "failed" });
    const later = at("2", "2026-06-01", { action: "Approve", outcome: "other" });
    expect(build([failed, later], { stored }).rows[0]).toMatchObject({ date: "2026-06-01", outcome: "passed" }); // prettier-ignore
    const sameDay = at("2", "2026-05-01", { action: "Approve", outcome: "other" });
    expect(build([failed, sameDay], { stored }).rows[0]).toMatchObject({ outcome: "other", outcome_text: "Approve; Motion failed" }); // prettier-ignore
  });
  it("masks a withheld name in every text, also of rows and details carried over", () => {
    const withheld = [t.nameHash("Avery Sample")];
    const old = { ...build([item()]).rows[0], detail: { recipient: "Avery Sample" } };
    const item1 = build([item()], { previous: [old], withheld }).rows[0];
    expect(item1.detail.recipient).toBe("[name withheld]");
    expect(t.withholdNames("AVERY SAMPLE'S REZONING", withheld)).toBe("[name withheld]'S REZONING");
    const paper = { ...old, item_ids: [], matter_key: "x", quote: "Avery Sample's rezoning" };
    expect(build([], { previous: [paper], withheld }).rows[0].quote).toBe("[name withheld]'s rezoning"); // prettier-ignore
  });
  it("holds a row whose quote is not in the stored record, without its quote", () => {
    const { rows } = build([item()], { stored: () => ({ text: "something else", votes: [] }) });
    expect(rows[0].status).toBe("held");
    expect(rows[0].quote).toBeNull();
  });
});

describe("the hand check", () => {
  const verdicts = (right: number, why = "") => new Map(Array.from({ length: 60 }, (_, i) => [`dm-${i}`, { ok: i < right, why }])); // prettier-ignore
  const block = (right: number, why = "") => t.accuracyOf(verdicts(right, why), { seed: 1, on: "2026-12-23", pool: 100, interval: { low: 1, high: 2 } }); // prettier-ignore
  it("passes at 95% and counts private names", () => {
    expect(block(57).passed).toBe(true);
    expect(block(56).passed).toBe(false);
    expect(block(59, "private_name a resident").private_names_found).toBe(1);
  });
  it("holds only for the exact file that was checked", () => {
    const sha = createHash("sha256").update("rows").digest("hex");
    const checks = { accuracy: { ...block(60), data_sha256: sha } };
    expect(t.isPublishable(t.checkBlock(checks, "rows"))).toBe(true);
    expect(t.checkBlock(checks, "rows changed")).toBeNull();
    expect(t.isPublishable(null)).toBe(false);
  });
});

describe("the confirming round", () => {
  const round = (right: number, over = {}) => ({ seed: 1, n: 60, right, passed: right >= 57, private_names_found: 0, wrong: Object.fromEntries(Array.from({ length: 60 - right }, (_, i) => [`dm-9${i}`, "x"])), ...over }); // prettier-ignore
  const wilsonOf = () => ({ low: 1, high: 2 });
  const sha = createHash("sha256").update("rows").digest("hex");
  it("counts a row corrected later as wrong in the round that called it right", () => {
    const fixes = [{ row: "dm-1", why: "a first reading" }, { row: "dm-90", why: "x" }, { row: "dm-5", why: "x" }]; // prettier-ignore
    const again = t.restatedRound(round(59), ["dm-1", "dm-90"], fixes);
    expect(again.right).toBe(58);
    expect(Object.keys(again.wrong).sort()).toEqual(["dm-1", "dm-90"]);
  });
  it("passes on both rounds together, never on the second alone", () => {
    expect(t.pooledAccuracy(round(58), round(56), wilsonOf)).toMatchObject({ n: 120, right: 114, percent: 95, passed: true }); // prettier-ignore
    expect(t.pooledAccuracy(round(55), round(58), wilsonOf).passed).toBe(false);
    expect(t.pooledAccuracy(round(59, { private_names_found: 1 }), round(60), wilsonOf).private_names_found).toBe(1); // prettier-ignore
  });
  it("lets no topic through on one good round after more than two", () => {
    const accuracy = { ...round(60), data_sha256: sha };
    expect(t.checkBlock({ accuracy, earlier: [round(50)] }, "rows").passed).toBe(true);
    const earlier = [round(50), round(58)];
    expect(t.checkBlock({ accuracy, earlier }, "rows").passed).toBe(false);
    const pooled = { ...t.pooledAccuracy(round(59), round(60, { seed: 2 }), wilsonOf), data_sha256: sha }; // prettier-ignore
    const block = t.checkBlock({ accuracy: pooled, earlier }, "rows");
    expect(block.passed).toBe(true);
    expect(block.method).toMatch(/two rounds of 60 .*seeds 1 and 2.* two other rounds of 60: one did not pass/); // prettier-ignore
    const after = { accuracy, earlier: [...earlier, pooled] };
    expect(t.checkBlock(after, "rows").passed).toBe(true); // the next refresh starts its own count
  });
  it("lets one large round, or every row left, stand alone", () => {
    const earlier = [round(50), round(50), { ...t.pooledAccuracy(round(56), round(55), wilsonOf) }];
    const one = (n: number, pool: number) => ({ ...round(60), n, right: n, rows_to_draw_from: pool, data_sha256: sha }); // prettier-ignore
    expect(t.checkBlock({ accuracy: one(60, 300), earlier }, "rows").passed).toBe(false);
    expect(t.checkBlock({ accuracy: one(120, 300), earlier }, "rows").passed).toBe(true);
    const all = t.checkBlock({ accuracy: one(91, 91), earlier }, "rows");
    expect(all.passed).toBe(true);
    expect(all.method).toMatch(/all 91 rows that no earlier round had read.* gave 111 of 120 right/); // prettier-ignore
  });
  it("counts the figure again after later corrections, and holds for the new file only", () => {
    const accuracy = { ...t.pooledAccuracy(round(58), round(59, { seed: 2 }), wilsonOf), data_sha256: "old" }; // prettier-ignore
    const rows = [
      { row: "dm-1", why: "a step" },
      { row: "dm-7", why: "a step" },
    ];
    const how = { on: "2026-12-23", from: "old", to: sha, rows, idsOf: (seed: number) => (seed === 1 ? ["dm-1"] : ["dm-2"]) }; // prettier-ignore
    const next = t.correctedAfter({ accuracy, earlier: [] }, { ...how, countWrong: new Map([["dm-2", "disputed"]]) }, wilsonOf); // prettier-ignore
    expect(next.accuracy).toMatchObject({ right: 115, passed: true, data_sha256: sha });
    expect(t.checkBlock(next, "rows").method).toMatch(
      /corrected 2 rows.*117 right before, 115 now/,
    );
    expect(t.correctedAfter({ accuracy, earlier: [] }, { ...how, countWrong: new Map([["dm-2", "x"]]) , idsOf: () => ["dm-1", "dm-2", "dm-7"] }, wilsonOf).accuracy.passed).toBe(false); // prettier-ignore
    expect(() => t.correctedAfter({ accuracy }, { ...how, from: "other" }, wilsonOf)).toThrow(/--before/); // prettier-ignore
  });
  it("asks for the meeting a hand reading was made from, and keeps a hold when the date moves", () => {
    const read = (over: object) => build([item()], { topic: { ...topic, read_outcomes: { "dm-0001": over } } }).rows[0]; // prettier-ignore
    expect(() => read({ outcome: "passed" })).toThrow(/say "on"/);
    expect(read({ on: "2020-01-01", hold: "wrong_topic" })).toMatchObject({ status: "held" });
    const blind = { topic: { ...topic, read_outcomes: { "dm-0001": { on: item().meeting.meeting_date, quote: "Rule" } } }, stored: () => null }; // prettier-ignore
    expect(build([item()], blind).rows[0].status).toBe("held");
  });
  it("refuses a second try at a check that was made", () => {
    const made = { full_read: {}, accuracy: { seed: 5 } };
    expect(() => t.assertNewRound(made, 5)).toThrow(/one check/);
    expect(() => t.assertNewRound(made, 6)).toThrow(/one check/);
    expect(() => t.assertNewRound({ earlier: [{ seed: 5 }] }, 5)).toThrow(/seed 5/);
    expect(() => t.assertNewRound({ full_read: {}, earlier: [{ seed: 5 }] }, 6)).not.toThrow();
  });
  it("passes a full read only on 120 rows, with every wrong row dealt with", () => {
    const text = "rows";
    const data_sha256 = createHash("sha256").update(text).digest("hex");
    const accuracy = { seed: 3, n: 120, right: 119, wrong: { "dm-9": "x" }, private_names_found: 0, passed: true, rows_to_draw_from: 300, data_sha256 }; // prettier-ignore
    const checks = { full_read: { read: 300, wrong: 2, earlier: [] }, accuracy };
    const passed = (over: object) => t.checkBlock({ ...checks, ...over }, text).passed;
    expect(passed({})).toBe(false);
    expect(passed({ settled: { "dm-9": "the minutes show it" } })).toBe(true);
    expect(passed({ corrected_after: { rows: [{ row: "dm-9" }] } })).toBe(true);
    expect(passed({ accuracy: { ...accuracy, n: 60, right: 60, wrong: {} } })).toBe(false);
  });
  it("lets no new row ride on an old check, and counts a name found later", () => {
    const wilsonOf = () => ({ low: 90, high: 99 });
    const accuracy = { seed: 3, n: 120, right: 120, wrong: {}, private_names_found: 0, passed: true, data_sha256: "a" }; // prettier-ignore
    const after = (row: object) => t.correctedAfter({ full_read: {}, accuracy }, { on: "d", from: "a", to: "b", rows: [row], idsOf: () => ["dm-1"] }, wilsonOf); // prettier-ignore
    expect(() => after({ row: "dm-2", why: "new", change: "added" })).toThrow(/no check has seen/);
    expect(after({ row: "dm-1", why: "private_name shown" }).accuracy.private_names_found).toBe(1);
  });
  it("writes no old quote and no old words of a held or renamed row into the public checks", () => {
    const [was, now] = [{ quote: "old", outcome: null, status: "shown" }, { quote: "new", outcome: "other", status: "shown" }]; // prettier-ignore
    expect(t.changedFields(["quote", "outcome"], was, now, "the kind")).toEqual({ fields: ["quote", "outcome"], was: { outcome: null }, now: { outcome: "other" } }); // prettier-ignore
    expect(t.changedFields(["quote"], was, now, "ended inside a name")).toEqual({ fields: ["quote"] }); // prettier-ignore
    expect(t.changedFields(["status"], was, { ...now, status: "held" }, "wrong topic")).toEqual({ fields: ["status"] }); // prettier-ignore
  });
  it("says how many known rows are not shown, and why", () => {
    const held = (hold_reason: string, platform = "civicclerk") => ({ status: "held", hold_reason, platform }); // prettier-ignore
    expect(t.leftOut([{ status: "shown" }])).toBeNull();
    const text = t.leftOut([held("not_in_public_data"), held("not_in_public_data", "legistar"), held("wrong_topic"), held("unclear_quote")]); // prettier-ignore
    expect(text).toContain("not shown: 4 (1: the meeting's full item list");
    expect(text).toContain("1: no longer in our public files; 2: did not hold up");
  });
  it("starts again after a full read: one check, told with every earlier figure", () => {
    const wilsonOf = () => ({ low: 90, high: 99 });
    const round = (seed: number, right: number) => ({ seed, n: 60, right, wrong: {}, private_names_found: 0, passed: right > 56 }); // prettier-ignore
    const old = { earlier: [round(1, 50)], accuracy: round(2, 58), checked_ids: ["dm-1"] };
    const next = t.startFullRead(old, { on: "2026-12-23", read: 300, wrong: 20 });
    expect(next.accuracy).toBeUndefined();
    expect(next.checked_ids).toBeUndefined();
    const text = "rows";
    const data_sha256 = createHash("sha256").update(text).digest("hex");
    const checks = { ...next, accuracy: { ...round(3, 118), n: 120, passed: true, data_sha256 } };
    const block = t.checkBlock(checks, text);
    expect(block.passed).toBe(true);
    expect(block.method).toContain("Every row was read against the meeting record, by AI readers, then 120 were checked again by others, 118 right."); // prettier-ignore
    expect(block.method).toContain("50 of 60, 58 of 60 right");
    expect(() => t.startFullRead(checks, { on: "2026-12-24", read: 1, wrong: 0 })).toThrow(/one check only/); // prettier-ignore
    const how = { on: "2026-12-23", from: data_sha256, to: "new", rows: [{ row: "dm-5", why: "kind" }], idsOf: () => ["dm-5"] }; // prettier-ignore
    const after = t.correctedAfter({ ...checks, accuracy: { ...checks.accuracy, wrong: { "dm-9": "x", "dm-8": "y" } } }, how, wilsonOf); // prettier-ignore
    expect(after.accuracy).toMatchObject({ right: 117, n: 120, passed: true, data_sha256: "new" });
  });
  it("checks a whole file anew once, when the chief allows it after a rule changed the rows", () => {
    const main = { seed: 1, n: 120, right: 115 };
    const added = { accuracy: { seed: 2, n: 100, right: 94 } };
    const old = { full_read: { on: "d", read: 9, wrong: 1, earlier: [] }, earlier: [], accuracy: main, additions: [added] }; // prettier-ignore
    const how = {
      on: "2026-12-24",
      read: 9,
      wrong: 2,
      again: "a label needs the record's own word.",
    };
    const next = t.startFullRead(old, how);
    expect(next.full_read.earlier).toEqual([main, added.accuracy]);
    expect(next).toMatchObject({ additions: undefined, accuracy: undefined });
    expect(() => t.startFullRead({ ...old, ...next }, how)).toThrow(/one check only/);
    const text = "rows";
    const data_sha256 = createHash("sha256").update(text).digest("hex");
    const accuracy = { ...main, right: 118, rows_to_draw_from: 600, wrong: {}, private_names_found: 0, passed: true, data_sha256 }; // prettier-ignore
    const { method } = t.checkBlock({ ...next, accuracy }, text);
    expect(method).toContain("a label needs the record's own word.");
    expect(method).toContain("115 of 120, 94 of 100 right");
  });
  it("does not call a checked row wrong because the public files no longer carry it", () => {
    const was = { id: "dm-1", status: "shown", quote: "x" };
    const now = { id: "dm-1", status: "held", hold_reason: "not_in_public_data", quote: null };
    const rows = t.correctionsOf([was], [now], new Map([["dm-1", "gone from the files"]]));
    expect(rows).toEqual([{ row: "dm-1", why: "gone from the files", change: "withdrawn" }]);
    const accuracy = { seed: 1, n: 120, right: 118, wrong: { "dm-8": "x", "dm-9": "y" }, private_names_found: 0, passed: true, data_sha256: "a" }; // prettier-ignore
    const how = { on: "d", from: "a", to: "b", rows, idsOf: () => ["dm-1"] };
    const wilsonOf = () => ({ low: 90, high: 99 });
    expect(t.correctedAfter({ full_read: {}, accuracy }, how, wilsonOf).accuracy.right).toBe(118);
  });
  it("shows a technology or a kind of tax break only when the record names it, never from a company", () => {
    const { topics } = JSON.parse(readFileSync(join(HOME, "topics.json"), "utf8"));
    const facets = (id: string) => topics.find((x: { id: string }) => x.id === id).facets;
    const seen = facets("surveillance-technology");
    const companies = seen.vendor.values.map((v: { value: string }) => v.value);
    const products = ["Flock cameras", "Clearview AI", "ShotSpotter", "Fusus", "Peregrine", "DroneSense", "Vigilant Solutions", "BRINC", "Skydio", "Amarillo Regional Crime Center"]; // prettier-ignore
    for (const name of [...companies, ...products])
      expect(t.facetsOf(seen, `Agreement with ${name}`).technology, name).toBeUndefined();
    // A company is shown under the name the record uses, not under its owner's.
    for (const v of seen.vendor.values)
      expect(t.facetsOf(seen, `Agreement with ${v.value}`).vendor, v.value).toContain(v.value);
    expect(t.facetsOf(seen, "Fusus")).toEqual({ vendor: "Fusus" });
    expect(t.facetsOf(seen, "Flock ALPR cameras").technology).toBe("License plate readers");
    const tax = (text: string) => t.facetsOf(facets("tax-incentives"), text).instrument;
    expect(tax("Discuss an economic development incentive")).toBe("Incentive, kind not named");
    expect(tax("Economic Development Incentive Agreement")).toBe("Grant or incentive agreement");
    expect(tax("Brownfield plan for Main Street")).toBe("Brownfield plan");
    const paid = facets("opioid-settlements");
    expect(t.facetsOf(paid, "Janssen settlement").settlement).toBe("Janssen");
    expect(t.facetsOf(paid, "Purdue Pharma settlement").settlement).toBe("Purdue");
  });
  it("lets a rule keep an item as a kind, and marks the row as a resident's words", () => {
    const rule = { pattern: "hear from a citizen", keep: "open", reason: t.RESIDENT_WORDS };
    const own = { ...topic, drop_rules: [rule] };
    const i = item({ title: "Hear from a citizen on the proposed data centers in town" });
    const plan = t.planJudgements(own, [i], new Map());
    expect(plan.settled.get(1)).toMatchObject({ decision: "keep", category: "open", by: "rule" });
    // An earlier drop by the same rule does not stand.
    const drop = { ...plan.settled.get(1), decision: "drop", category: "" };
    expect(t.planJudgements(own, [i], new Map([[1, drop]])).settled.get(1).decision).toBe("keep");
    // Nor does an earlier keep as another kind, or without the resident's mark.
    const open = { ...plan.settled.get(1), reason: "old" };
    expect(t.planJudgements(own, [i], new Map([[1, open]])).settled.get(1).reason).toBe(t.RESIDENT_WORDS); // prettier-ignore
    const text = t.answerText(JSON.stringify([{ EventItemTitle: i.title }]));
    const { rows } = t.buildRows(own, { mask: repoText, maskBody: repoMeetingName, kept: [i], judgements: plan.settled, previous: [], stored: () => ({ text, sha256: "a", source_url: null }), asOf: "2026-12-24" }); // prettier-ignore
    expect(rows[0]).toMatchObject({ status: "shown", resident_words: true });
  });
  it("adds rows to a checked file with one check of their own", () => {
    const wilsonOf = () => ({ low: 90, high: 99 });
    const row = (id: string, items: number[], o: object = {}) => ({ id, status: "shown", item_ids: items, ...o }); // prettier-ignore
    const before = [row("dm-1", [1]), row("dm-2", [2]), { id: "dm-3", status: "held", item_ids: [3] }]; // prettier-ignore
    const main = { seed: 1, n: 120, right: 118, wrong: {}, private_names_found: 0, passed: true, data_sha256: "a" }; // prettier-ignore
    const checks = { full_read: { read: 2, wrong: 0, earlier: [] }, accuracy: main };
    const how = { on: "d", before, from: "a", to: "b", read: 3, wrong: 1 };
    const after = [row("dm-1", [1, 9]), row("dm-2", [2]), row("dm-3", [3])];
    const start = (rows: object[], c: object = checks, o: object = {}) => t.startAddition(c, { ...how, after: rows, ...o }); // prettier-ignore
    const open = { ...checks, ...start(after) };
    expect(open.additions[0].ids).toEqual(["dm-1", "dm-3"]);
    expect(open.accuracy.data_sha256).toBe("a");
    // Only an addition: a checked row neither changes on its own nor goes away.
    expect(() => start([row("dm-1", [1], { quote: "x" }), row("dm-2", [2])])).toThrow(/changed: dm-1/); // prettier-ignore
    expect(() => start([row("dm-1", [1]), row("dm-3", [3])])).toThrow(/gone: dm-2/);
    expect(start([row("dm-1", [1, 2])]).additions[0].ids).toEqual(["dm-1"]);
    expect(() => start(before, checks, { to: "a" })).toThrow(/no row was added/);
    expect(() => start(after, checks, { from: "z" })).toThrow(/--before/);
    expect(() => start(after, open)).toThrow(/still waiting/);
    // Every added row must have been read.
    expect(() => start(after, checks, { read: 1 })).toThrow(/every one must be read/);
    expect(() => start(after, checks, { read: 2, wrong: 3 })).toThrow(/every one must be read/);
    // A label that goes away is no change; another stored record is, and is read and checked again.
    const noted = before.map((r) => (r.id === "dm-1" ? { ...r, label: "agenda_not_matched" } : r));
    expect(start(before, checks, { before: noted })).toEqual({ accuracy: { ...main, data_sha256: "b" } }); // prettier-ignore
    expect(start([row("dm-1", [1], { sha256: "new" }), row("dm-2", [2])]).additions[0]).toMatchObject({ ids: ["dm-1"], joined: ["dm-1"] }); // prettier-ignore
    const check = (o: object) => t.checkedAddition(open, { seed: 2, n: 2, rows_to_draw_from: 2, right: 2, wrong: {}, private_names_found: 0, passed: true, data_sha256: "b", ...o }); // prettier-ignore
    expect(check({}).accuracy).toMatchObject({ data_sha256: "b", right: 118 });
    for (const bad of [{ passed: false }, { rows_to_draw_from: 200 }, { private_names_found: 1 }]) {
      expect(check(bad).accuracy).toBeUndefined();
      expect(check(bad).additions[0].accuracy.passed).toBe(false);
    }
    expect(() => check({ data_sha256: "c" })).toThrow(/not the file/);
    expect(() => t.checkedAddition(checks, main)).toThrow(/no addition/);
    // Rows that failed get one second check, and only when the chief allows it.
    const failed = { ...open, ...check({ passed: false, right: 1 }) };
    expect(() => start(after, failed)).toThrow(/--again WHY/);
    const second = { ...failed, ...start(after, failed, { again: "chief, 2026-12-23" }) };
    const twice = { ...second, ...t.checkedAddition(second, { seed: 3, n: 2, rows_to_draw_from: 2, right: 1, wrong: {}, private_names_found: 0, passed: false, data_sha256: "b" }) }; // prettier-ignore
    expect(() => start(after, twice, { again: "once more" })).toThrow(/second check: they stay out/); // prettier-ignore
    // Nor does a correction bring them in: a held row that is shown now is an added one.
    expect(t.correctionsOf(before, after.slice(1), new Map([["dm-1", "x"], ["dm-3", "y"]]))).toContainEqual({ row: "dm-3", why: "y", change: "added" }); // prettier-ignore
    expect(() => t.correctedAfter(open, { on: "d", from: "a", to: "c", rows: [], idsOf: () => [] }, wilsonOf)).toThrow(/still waiting/); // prettier-ignore
    // The page tells both results, and a wrong row of the addition must be dealt with.
    const text = "rows";
    const sha = createHash("sha256").update(text).digest("hex");
    const done = { ...open, ...check({ wrong: { "dm-3": "kind" } }), accuracy: { ...main, data_sha256: sha } }; // prettier-ignore
    expect(t.checkBlock(done, text)).toMatchObject({ passed: false, right: 118 });
    const dealt = { ...done, settled: { "dm-3": "x" } };
    expect(t.checkBlock(dealt, text).passed).toBe(true);
    expect(t.checkBlock(dealt, text).method).toContain(
      "1 rows, and 1 already shown that they add to, were added after that",
    );
    const off = { ...open, ...check({ passed: false, right: 1 }), accuracy: { ...main, data_sha256: sha } }; // prettier-ignore
    expect(t.checkBlock(off, text)).toMatchObject({ passed: true });
    expect(t.checkBlock(off, text).method).toContain("1 of 2 were right, under our bar of 95%, so what they add is not shown"); // prettier-ignore
    const fixed = { on: "d", from: "b", to: "c", rows: [{ row: "dm-3", why: "kind" }], idsOf: (s: number) => (s === 2 ? ["dm-1", "dm-3"] : ["dm-1"]) }; // prettier-ignore
    // Counted again, the added rows no longer pass: the topic is off while they show.
    const fallen = { ...open, ...t.correctedAfter({ ...open, ...check({}) }, fixed, wilsonOf) };
    expect(fallen.additions[0]).toMatchObject({ fell: true, accuracy: { passed: false, right: 1 } }); // prettier-ignore
    const showing = (status: string) => {
      const file = JSON.stringify({ rows: [{ id: "dm-3", status }] });
      const data_sha256 = createHash("sha256").update(file).digest("hex");
      const counted = { ...fallen, corrected_after: { rows: [{ row: "dm-3" }] } };
      return t.checkBlock({ ...counted, accuracy: { ...fallen.accuracy, passed: true, data_sha256 } }, file).passed; // prettier-ignore
    };
    expect(showing("shown")).toBe(false);
    expect(showing("held")).toBe(true);
  });
  it("allows a full read one second check, fixed before the draw and told with the first", () => {
    const failed = { seed: 1, n: 120, right: 111, passed: false, data_sha256: "a" };
    const checks = { full_read: { read: 300, wrong: 20, earlier: [] }, accuracy: failed, checked_ids: ["dm-1"], additions: [{ ids: ["dm-9"], fell: true, accuracy: { seed: 5, n: 120, right: 108, passed: false } }] }; // prettier-ignore
    const ask = { on: "d", seed: 2, sha: "a", why: "some labels were guesses.", seen: ["dm-9", "dm-1"] }; // prettier-ignore
    expect(() => t.assertNewRound(checks, 2)).toThrow(/one check/);
    expect(() => t.startSecondCheck(checks, { ...ask, sha: "b" })).toThrow(/corrections first/);
    expect(() => t.startSecondCheck(checks, { ...ask, seed: 1 })).toThrow(/new seed/);
    expect(() => t.startSecondCheck(checks, { ...ask, seed: 5 })).toThrow(/new seed/);
    expect(() => t.startSecondCheck(checks, { ...ask, why: "" })).toThrow(/why/);
    const sound = { ...checks, additions: [], accuracy: { ...failed, passed: true } };
    expect(() => t.startSecondCheck(sound, ask)).toThrow(/passed/);
    const fixed = { ...checks, ...t.startSecondCheck(checks, ask) };
    expect(fixed.checked_ids).toEqual(["dm-1", "dm-9"]);
    expect(() => t.assertNewRound(fixed, 3)).toThrow(/seed is fixed/);
    expect(() => t.assertNewRound(fixed, 2)).not.toThrow();
    // Not told as a second check until it was made.
    expect(t.methodOf(fixed)).not.toMatch(/second check/);
    const text = JSON.stringify({ rows: [{ id: "dm-9", status: "shown" }] });
    const data_sha256 = createHash("sha256").update(text).digest("hex");
    const made = { ...fixed, accuracy: { ...failed, seed: 2, right: 117, passed: true, wrong: {}, data_sha256 } }; // prettier-ignore
    expect(t.methodOf(made)).toMatch(/117 right\. That is the second check\. The first, counted again after its corrections, gave 111 of 120 right, and 108 of 120 for the rows added after it, and did not pass: some labels were guesses\./); // prettier-ignore
    expect(t.checkBlock(made, text)).toMatchObject({ passed: true, right: 117 });
    // A reading on incomplete packets is told, never counted, and happens once.
    const partly = { on: "d", accuracy: { seed: 2, n: 120, right: 108, wrong: { "dm-9": "x" } }, why: "part of the record was missing." }; // prettier-ignore
    const read = { ...fixed, ...t.incompleteReading(fixed, partly) };
    expect(read.accuracy.right).toBe(111);
    // Its second check failed: the whole topic may be read afresh, once, and has one check again.
    const lost = { ...read, accuracy: { ...made.accuracy, right: 112, passed: false } };
    const anew = { on: "d", read: 633, wrong: 9, afresh: "It counted 112 of 120." };
    expect(() => t.startFullRead({ ...read, accuracy: made.accuracy }, anew)).toThrow(
      /second check failed/,
    );
    const fresh = { ...lost, ...t.startFullRead(lost, anew) };
    expect(fresh.second_check).toBeUndefined();
    expect(() => t.startFullRead(fresh, anew)).toThrow(/and once/);
    const told = t.methodOf({ ...fresh, accuracy: made.accuracy });
    expect(told).toContain("It counted 112 of 120.");
    // The figures it had at first are told too.
    expect(told).toContain("on records that were not complete, gave 108 of 120.");
    fresh.before_afresh.first.first_counted = 114;
    expect(t.methodOf({ ...fresh, accuracy: made.accuracy })).toContain("The check with 111 of 120 had passed with 114 at first"); // prettier-ignore
    // A row settled under the first check is not told of the second one.
    const later = { ...read, accuracy: made.accuracy, corrected_after: { rows: [] } };
    expect(t.methodOf({ ...later, settled: { "dm-77": "x" } })).not.toContain("second look");
    expect(() => t.incompleteReading(read, partly)).toThrow(/read again once/);
    expect(() => t.incompleteReading(checks, partly)).toThrow(/no second check/);
    expect(t.methodOf({ ...read, accuracy: made.accuracy })).toContain("The first reading found 108 of 120 right, but part of the record was missing."); // prettier-ignore
    expect(() => t.assertNewRound(made, 3)).toThrow(/second check was made/);
    expect(() => t.startSecondCheck(made, { ...ask, seed: 3 })).toThrow(/had its second check/);
  });
  it("records exactly the named rows as corrected", () => {
    const [a, b] = [
      { id: "dm-1", outcome: "passed" },
      { id: "dm-2", outcome: null },
    ];
    const now = [{ ...a, outcome: "other" }];
    const why = new Map([["dm-1", "first reading"], ["dm-2", "off topic"]]); // prettier-ignore
    expect(t.correctionsOf([a, b], now, why)).toEqual([
      { row: "dm-1", why: "first reading", was: { outcome: "passed" }, now: { outcome: "other" } },
      { row: "dm-2", why: "off topic", change: "taken out" },
    ]);
    expect(() => t.correctionsOf([a, b], now, new Map([["dm-1", "x"]]))).toThrow(/dm-2/);
  });
});
describe("the committed files", () => {
  const { topics } = JSON.parse(readFileSync(join(HOME, "topics.json"), "utf8"));
  it.each<string>(topics.map((x: any) => String(x.id)))(
    "%s is complete and consistent",
    (id: string) => {
      const x = topics.find((y: any) => y.id === id);
      const text = readFileSync(join(HOME, id, "rows.json"), "utf8");
      const meta = JSON.parse(readFileSync(join(HOME, id, "meta.json"), "utf8"));
      const { rows, format } = JSON.parse(text);
      expect(format).toBe(t.ROWS_FORMAT);
      expect(existsSync(join(HOME, id, "checks.json"))).toBe(true);
      expect(rows.flatMap((r: any) => t.rowProblems(r, x))).toEqual([]);
      expect(new Set(rows.map((r: any) => r.id)).size).toBe(rows.length);
      for (const r of rows) expect(["passed", "failed", "other", null]).toContain(r.outcome);
      for (const k of Object.values(x.undecided ?? {})) expect(Object.keys(x.categories)).toContain(k); // prettier-ignore
      for (const r of rows.filter((q: any) => q.status !== "shown")) expect(r.quote).toBeNull();
      const checked = t.checkBlock(JSON.parse(readFileSync(join(HOME, id, "checks.json"), "utf8")), text); // prettier-ignore
      expect(meta.publishable).toBe(t.isPublishable(checked));
    },
  );
});

describe("planJudgements", () => {
  const call = (i: any, over: object) => new Map([[Number(i.item_id), { item_id: Number(i.item_id), title_key: t.titleKey(i), hash: t.contentHash(i), decision: "keep", category: "open", by: "pilot", ...over }]]); // prettier-ignore
  const rules = { ...topic, drop_rules: [{ pattern: "data centers", reason: "r" }] };
  const decided = (p: any) => p.settled.get(1)?.decision ?? "read";
  it("lets a new rule reach an earlier call, but not one made by a reader", () => {
    const i = item();
    expect(decided(t.planJudgements(rules, [i], call(i, {})))).toBe("drop");
    expect(decided(t.planJudgements(rules, [i], call(i, { by: "hand" })))).toBe("keep");
  });
  it("keeps a reader's call on the title over a rule, also under a new item id", () => {
    const again = item({ item_id: "2" });
    expect(t.planJudgements(rules, [again], call(item(), { by: "hand" })).settled.get(2).decision).toBe("keep"); // prettier-ignore
    const now = item({ action: "Adopted", outcome: "passed" });
    expect(decided(t.planJudgements(rules, [now], call(item(), { by: "hand" })))).toBe("read");
  });
  it("reads an item again that only a removed rule had dropped", () => {
    const i = item();
    expect(decided(t.planJudgements(topic, [i], call(i, { decision: "drop", by: "rule" })))).toBe("read"); // prettier-ignore
  });
  it("reads a kept item again when its outcome changed", () => {
    const now = item({ action: "Adopted", outcome: "passed" });
    expect(decided(t.planJudgements(topic, [now], call(item(), {})))).toBe("read");
    expect(decided(t.planJudgements(topic, [now], call(item(), { decision: "drop" })))).toBe("drop"); // prettier-ignore
  });
});

describe("an item's own description", () => {
  const facets = {
    technology: { many: true, values: [{ value: "Plate readers", pattern: "plate reader" }, { value: "Drones", pattern: "drone" }] }, // prettier-ignore
    kind: { values: [{ value: "Not named", pattern: "incentive" }, { value: "Abatement", pattern: "abatement" }], vague: ["Not named"] }, // prettier-ignore
    share: { capture: "(\\d+%)" },
  };
  const own = { ...topic, facets };
  const title = "Agreement with Acme for an incentive";
  const answer = (...texts: string[]) =>
    JSON.stringify({ items: texts.map((x) => ({ agendaObjectItemName: `<p>${title}</p>`, agendaObjectItemDescription: `<b>${x}</b>` })) }); // prettier-ignore
  const run = (body: string, o: object = {}) =>
    build([item({ title })], { topic: { ...own, ...o }, stored: () => ({ source_url: null, sha256: "x", text: t.answerText(body), descriptions: t.descriptionsOf(body) }) }); // prettier-ignore

  it("is listed for a reader, and never written into the row", () => {
    const { rows, described } = run(answer("Buys plate readers with an abatement of 5%"));
    expect(rows[0].status).toBe("shown");
    expect(rows[0].detail).toEqual({ kind: "Not named" });
    expect(described.map((d: any) => [d.id, d.facet, d.value])).toEqual([["dm-0001", "technology", "Plate readers"], ["dm-0001", "kind", "Abatement"]]); // prettier-ignore
    expect(described[0].words).toContain("Buys plate readers");
  });
  it("is not listed once a person has read it, whatever they found", () => {
    const read = (detail: object) => ({
      read_outcomes: { "dm-0001": { on: "2026-05-01", detail } },
    });
    const left = (detail: object) => run(answer("Buys plate readers"), read(detail)).described;
    expect(left({ technology: null })).toEqual([]);
    expect(left({ technology: "Plate readers" })).toEqual([]);
    expect(left({ kind: "Abatement" })).toHaveLength(1);
  });
  it("is listed again when the reading was of an earlier meeting", () => {
    const old = { on: "2026-04-01", detail: { technology: "Plate readers" } };
    const { rows, described } = run(answer("Buys plate readers"), { read_outcomes: { "dm-0001": old } }); // prettier-ignore
    expect(rows[0].detail.technology).toBeUndefined();
    expect(described).toMatchObject([{ on: "2026-05-01", value: "Plate readers" }]);
  });
  it("shows every place, also after a board's name, with entities decoded", () => {
    const far = "x ".repeat(300);
    const [d] = run(answer(`The Drone Board met. ${far} Buys Acme&rsquo;s drones`)).described;
    expect(d.words).toMatch(/Drone Board.* \.\.\. .*Acme's drones/);
  });
  it("finds an item whose name has a list pasted into it", () => {
    const ds = t.descriptionsOf(JSON.stringify({ agendaObjectItemName: `${title}<ul><li>a</li></ul>`, agendaObjectItemDescription: "Drones" })); // prettier-ignore
    expect(t.descriptionOf(ds, title)).toBe("Drones");
  });
  it("renames the row when a person adds the technology", () => {
    const by = { on: "2026-05-01", detail: { technology: "Plate readers" } };
    expect(run(answer("Buys plate readers"), { read_outcomes: { "dm-0001": by } }).rows[0].title).toMatch(/^Plate readers: /); // prettier-ignore
  });
  it("is left alone when two items share the title, or the answer is not JSON", () => {
    expect(run(answer("Buys plate readers", "Buys drones")).described).toEqual([]);
    expect(run(answer("Buys plate readers", "")).described).toEqual([]);
    expect(run(answer("Buys plate readers", "Buys plate readers")).described).toHaveLength(1);
    expect(t.descriptionsOf("<html>")).toEqual([]);
    expect(t.descriptionOf(undefined, title)).toBeNull();
  });
});

describe("small readers", () => {
  it("does not take a street or a zone for thousands and millions", () => {
    expect(t.dollarAmounts("$500,000 K Street, $250,000 M-1 zoning")).toEqual([500_000, 250_000]);
    expect(t.dollarAmounts("$1.5M, $2 M and $3 million")).toEqual([1_500_000, 2_000_000, 3_000_000]); // prettier-ignore
    expect(t.dollarAmounts("$2M-$4M, $1,500K")).toEqual([2_000_000, 4_000_000, 1_500_000]);
  });
  it("does not let a private name pass under another wording", () => {
    expect(() => t.readVerdicts("dm-0001 wrong shows a private name", ["dm-0001"])).toThrow(/private_name/); // prettier-ignore
    expect(t.readVerdicts("dm-0001 wrong wrong government name", ["dm-0001"]).get("dm-0001").ok).toBe(false); // prettier-ignore
  });
});
