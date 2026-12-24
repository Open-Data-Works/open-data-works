import { describe, expect, it } from "vitest";
import { parseCivicClerkAgenda } from "../agenda-items.js";
import { consentMotionScope, consentMotionsFor } from "../consent-motions.js";

/** For each item number, which of the motions (by place) decided it. */
const taken = (motions: string[], numbers: string[], section: string | null = null) => {
  const of = consentMotionsFor(motions, (m) => m, section, numbers);
  return Object.fromEntries(numbers.map((n) => [n, of(n).map((m) => motions.indexOf(m))]));
};

// The motions are as the platform recorded them, without the names in them.
describe("consentMotionScope", () => {
  it.each([
    ["approve Items 1-3, and 5 on the Consent Agenda", ["1", "2", "3", "5"]],
    [
      "approve the consent calendar items 5.1 -5.3 and 5.5-5.6",
      ["5.1", "5.2", "5.3", "5.5", "5.6"],
    ],
    ["approve the consent calendar items 5.1 -5..3", ["5.1", "5.2", "5.3"]],
    ["Approve Consent Agenda Items 4A through 4C", ["4.a", "4.b", "4.c"]],
    ["Approve Consent Agenda items 7a-c.", ["7.a", "7.b", "7.c"]],
    ['approve items "c" and "d"', ["c", "d"]],
    ['approve item "a. July 28, 2026 Meeting Minutes" with the revisions', ["a"]],
    ["approve item c. Ordinance 1391, an ordinance on data centers", ["c"]],
    ["remand Items 10-12 back to staff", ["10", "11", "12"]],
    ["table Item 4 on the Consent Agenda until Monday August 3, 2026", ["4"]],
    ["Consent Items 8 and 26", ["8", "26"]],
    ["approve item 8 on the Consent Agenda, excluding the grant line item", ["8"]],
    ["approve the consent calendar items 5.1 -5.2 and pull items 5.5 and 5.6.", ["5.1", "5.2"]],
    ["approve Consent Agenda item numbers 1, 3-4, including all sub-items", ["1", "3", "4"]],
  ])("names its items: %s", (motion, names) => {
    expect(consentMotionScope(motion)).toMatchObject({ kind: "named", names });
  });

  it.each([
    ["approve the Consent Agenda, including all subitems", []],
    ["approve the items on the Consent Agenda, less items F and G", ["f", "g"]],
    ['approve the Consent Agenda with the exception of items "d", "f", and "i"', ["d", "f", "i"]],
    ["to approve the Consent Agenda with the exception of Item 8H and 8F", ["8.h", "8.f"]],
    ["approve consent agenda as presented except for Items No. 6.7 and 6.8", ["6.7", "6.8"]],
    ["approve the Consent Agenda with item (a) pulled for a separate vote", ["a"]],
    ["approve the consent agenda with the absence of item 2", ["2"]],
    ["approve less item 9", ["9"]],
    [
      "approval of consent agenda, a member requesting item 10 F, which becomes item 11 B",
      ["10.f"],
    ],
    ["Approve the Consent Calendar including the amendments to Item 9.", []],
    ["approve consent calendar except for Ite, 10.D., 10.F. and 10.I.", ["10.d", "10.f", "10.i"]],
  ])("covers the section, but these: %s", (motion, out) => {
    const scope = consentMotionScope(motion);
    expect(scope.kind).toBe("whole");
    if (out.length === 0) expect(scope.out).toEqual([]);
    expect(scope.out).toEqual(expect.arrayContaining(out));
  });

  it.each([
    "delay any arboretum funding until 2030",
    "create a sub quorum to look into an ethics commission",
    "TO AMEND CONSENT AGENDA MOTION",
    "approve an amendment for Item 10 to include language in the resolution",
    "approve the Minutes of the Work Session held March 9, 2026",
    "change the order of business to move I. Ordinances to after the Consent Agenda",
  ])("is no motion on the section's items: %s", (motion) => {
    expect(["unread", "none"]).toContain(consentMotionScope(motion).kind);
  });
});

describe("consentMotionsFor", () => {
  it("gives each item the motion that names it, and none to one no motion covers", () => {
    expect(
      taken(
        ["approve Items 1-2 on the Consent Agenda", "approve Item 4 on the Consent Agenda"],
        ["1", "2", "3", "4"],
      ),
    ).toEqual({ "1": [0], "2": [0], "3": [], "4": [1] });
  });

  it("splits a section into the motion on the rest and the motions on the items taken out", () => {
    expect(
      taken(
        ["approve the items on the Consent Agenda, less items B and C", "approve item c"],
        ["V.1.a", "V.1.b", "V.1.c"],
        "V.1",
      ),
    ).toEqual({ "V.1.a": [0], "V.1.b": [], "V.1.c": [1] });
  });

  it("reads a number by its place under the section, not by a deeper number", () => {
    expect(
      taken(
        ["approve the Consent Agenda less item 1", "approve item 1"],
        ["8.1", "8.1.2", "8.2", "8.2.1"],
        "8",
      ),
    ).toEqual({ "8.1": [1], "8.1.2": [1], "8.2": [0], "8.2.1": [0] });
  });

  it("puts a section's only motion on the items its words cover", () => {
    expect(taken(["Approval of Consent Agenda"], ["1", "2"])).toEqual({ "1": [0], "2": [0] });
    expect(taken(["approve Consent Agenda items 3 and 4"], ["A", "B"])).toEqual({ A: [], B: [] });
    expect(taken(["approve the consent agenda less item 2"], ["1", "2"])).toEqual({
      "1": [0],
      "2": [],
    });
  });

  it("gives an unnumbered item only a motion that leaves nothing out", () => {
    const of = (motions: string[]) => consentMotionsFor(motions, (m) => m, null, ["1", "2"])(null);
    expect(of(["Approve", "Approve Consent Item 2"])).toEqual(["Approve"]);
    expect(of(["approve the consent agenda less item 2", "approve item 2"])).toEqual([]);
  });

  // Found by an independent review: each gave an item a result that was not its own.
  const rows = ["1", "2", "3", "4", "5", "6", "7"];
  const rest = (...gone: string[]) =>
    Object.fromEntries(rows.map((n) => [n, gone.includes(n) ? [] : [0]]));
  it.each([
    ["approve the Consent Agenda except item 2 and item 4", rest("2", "4")],
    [
      "approve the Consent Agenda with the exception of item 3, Trucks, and item 7, Bonds",
      rest(...rows),
    ],
    ["approve the Consent Agenda with the exception of #3", rest("3")],
    ["approve the Consent Agenda except No. 3", rest("3")],
    ["approve the Consent Agenda except 3 and 7", rest("3", "7")],
    ["approve the Consent Agenda, items 1-6 except 3", rest("3", "7")],
    ["approve Consent Agenda items 1-6 except 3", rest("3", "7")],
    ["approve the Consent Agenda, tabling item 3", rest("3")],
    ["approve the Consent Agenda and move item 3 to the regular agenda", rest("3")],
    ["approve the Consent Agenda, deleting item 3", rest("3")],
    ["approve the Consent Agenda, omitting item 3", rest("3")],
    ["approve the Consent Agenda but not item 3", rest("3")],
    ["approve the Consent Agenda with item 3 tabled", rest("3")],
    ["approve the Consent Agenda, item 3 to be voted on separately", rest("3")],
    ["approve the Consent Agenda, item 3 for individual vote", rest("3")],
    ["approve the Consent Agenda, items 1-6", rest("7")],
    ["approve Item 3 for a separate vote", rest(...rows)],
    ["pass consent agenda with Resolution 2026-21 removed", rest(...rows)],
    // Second round of the review: a list left out, whatever stands around it.
    ["approve the Consent Agenda except 3-5", rest("3", "4", "5")],
    ["approve the Consent Agenda less 3 through 5", rest("3", "4", "5")],
    ["approve the Consent Agenda less items 3-5 per staff request", rest(...rows)],
    ["approve Consent Agenda items 1-6; item 3 was tabled", rest("3", "7")],
    ["approve Consent Agenda items 1-6, item 3 to be considered separately", rest(...rows)],
    ["approve Consent Agenda items 1-6, not 3", rest(...rows)],
    ["approve the Consent Agenda, items 1-6, item 3 pulled", rest(...rows)],
    ["approve the Consent Agenda, items 1-6, 3 being pulled", rest(...rows)],
    ["approve Consent Agenda items 1-6 but 3", rest(...rows)],
    ["approve Consent Agenda items 1-6 with the exception of the third", rest(...rows)],
    ["Excluding item 3, approve the Consent Agenda", rest(...rows)],
    ["reject item 3 and approve the Consent Agenda", rest(...rows)],
    ["approve the Consent Agenda less item 3 and Resolution 2026-15", rest(...rows)],
    ["approve the Consent Agenda except items 3, Lease, 5", rest(...rows)],
    ["approve all but item 3 on the Consent Agenda", rest(...rows)],
    ["approve the Consent Agenda, item 3 not included", rest(...rows)],
    ["approve the Consent Agenda with 3 to come back next month", rest(...rows)],
    ["approve the Consent Agenda and refer the lease to committee", rest(...rows)],
    ["approve the first four items on the Consent Agenda", rest(...rows)],
    ["approve removing item 3 from the Consent Agenda", rest(...rows)],
    ["", rest(...rows)],
    ["approve the Consent Agenda with the exception of the lease agreement", rest(...rows)],
    ["remove item 3 from the Consent Agenda", rest(...rows)],
    ["approve the Consent Agenda, a member recused on item 3", rest(...rows)],
    ["approve the Consent Agenda without objection", rest()],
    ["approve consent items 1 thru 2 and items 4 thru 5", rest("3", "6", "7")],
    ["approve consent items 1 (minutes), 2 (bills), 5 (bids)", rest(...rows)],
    ["approve consent items 1/2/3", rest("4", "5", "6", "7")],
  ])("only what is read for certain: %s", (motion, want) => {
    expect(taken([motion], rows)).toEqual(want);
  });

  it.each([
    // A year or a quantity after a number is no range and no second item.
    [
      "approve Items 1-2 and 4-6 on the Consent Agenda",
      "approve Item 3 - 2026 Paving Program",
      { "3": [1], "5": [0] },
    ],
    [
      "approve Items 1-2 and 4-6 on the Consent Agenda",
      "approve Item 3 - 5 year lease",
      { "3": [], "4": [0], "5": [0] },
    ],
    [
      "approve Items 1, 3-6 on the Consent Agenda",
      "approve Consent Item 2, 5 year lease",
      { "2": [], "5": [] },
    ],
    // "removed" is about the fee, not an item.
    [
      "approve the Consent Agenda less item 2",
      "approve Consent Item 2 with the late fee removed",
      { "1": [0], "2": [1] },
    ],
    [
      "pull item 3 from the Consent Agenda",
      "approve the remaining consent items",
      { "1": [1], "3": [] },
    ],
    ["consider item 3 separately", "approve the Consent Agenda", { "1": [1], "3": [] }],
    // It cannot be told whether the bare motion is on item 3 or on the rest.
    ["approve the Consent Agenda except item 3", "Approve", { "1": [], "3": [] }],
    ["Approve", "Approve Consent Item 3", { "1": [0], "3": [1] }],
    [
      "pull Resolution 2026-15 from the Consent Agenda",
      "approve the Consent Agenda",
      { "1": [], "3": [] },
    ],
    [
      "remove #3 from the Consent Agenda",
      "approve the remaining Consent Agenda",
      { "1": [1], "3": [] },
    ],
    [
      "pull item 3 from the Consent Agenda",
      "approve Consent Agenda items 1-6",
      { "1": [1], "3": [] },
    ],
    ["approve the Consent Agenda", "deny Resolution 2026-15", { "1": [], "3": [] }],
    ["approve Consent Item 2026-15", "approve item 3", { "1": [], "3": [1] }],
    // Third round: words after a list that were not read.
    [
      "approve the Consent Agenda",
      "table items 3 and 4 pending legal review",
      { "1": [], "4": [] },
    ],
    [
      "approve the Consent Agenda",
      "table items 3-5 pending legal review",
      { "1": [], "4": [], "5": [] },
    ],
    ["approve the Consent Agenda", "deny item 3 and Resolution 2026-15", { "1": [], "3": [1] }],
    ["Approve", "deny Consent Items 3 - 5 without prejudice", { "1": [], "4": [], "5": [] }],
    ["approve the Consent Agenda", "approve item 3, and hear 4 later", { "4": [] }],
    ["approve the Consent Agenda", "approve item 3 moved to the regular agenda", { "3": [] }],
    [
      "pull item 3 and the lease agreement from the Consent Agenda",
      "approve the Consent Agenda",
      { "1": [], "3": [] },
    ],
    [
      "change the order of business to move item 3 from the Consent Agenda",
      "approve the Consent Agenda",
      { "1": [], "3": [] },
    ],
    [
      "amend to remove item 3 from the Consent Agenda",
      "approve Consent Agenda items 1-6",
      { "1": [], "3": [] },
    ],
    ["approve pulling item 3", "approve Consent Agenda items 1-6", { "3": [] }],
    [
      "approve the Consent Agenda less item 3",
      "pull item 4 at the request of staff",
      { "1": [], "4": [] },
    ],
    ["approve the Consent Agenda less item 3", "pull the lease agreement", { "1": [], "3": [] }],
    ["approve the Consent Agenda less item 3", "deny 4 as presented", { "1": [], "4": [] }],
    [
      "move Resolution 2026-15 to an action item",
      "approve the Consent Agenda less item 3",
      { "1": [1], "3": [] },
    ],
    [
      "approve the Consent Agenda",
      "approve item 3 of the Consent Agenda being moved to the next one",
      { "3": [] },
    ],
    ["hold item 3 until May", "approve Consent Agenda items 1-6", { "3": [] }],
    // What was left out says which item the other motion is on.
    ["approve the Consent Agenda less item 3", "adopt Resolution 2026-15", { "1": [0], "3": [] }],
  ])("%s / %s", (one, two, want) => {
    expect(taken([one, two], rows)).toMatchObject(want);
  });

  it.each([
    ["VI", ["VI.1", "VI.2"], "VI.2", "approve the Consent Agenda less item VI.2", "deny item VI.2"],
    ["5", ["5.a", "5.b"], "5.b", "approve the Consent Agenda less item 5(b)", "approve item 5(b)"],
    ["B", ["B1", "B2"], "B2", "approve the Consent Agenda less item B2", "approve item B2"],
    ["5", ["5.1", "5.3"], "5.3", "approve the Consent Agenda except 5.3", "approve item 5.3"],
  ])("section %s numbered %j: item %s apart", (section, numbers, apart, one, two) => {
    const got = taken([one, two], numbers, section);
    expect(got[apart]).toEqual([1]);
    expect(got[numbers[0]!]).toEqual([0]);
  });

  it("leaves out an item numbered as its section is", () => {
    const numbers = ["5.1", "5.2", "5.5"];
    expect(taken(["approve the Consent Agenda less items 2 and 5"], numbers, "5")).toEqual({
      "5.1": [0],
      "5.2": [],
      "5.5": [],
    });
  });

  it("takes a motion on the section's own number as on the section", () => {
    const motion = "Approve Item 5, Consent Agenda";
    expect(taken([motion], ["5.1", "5.2"], "5")).toEqual({ "5.1": [0], "5.2": [0] });
    // It may be on 5.5 only.
    expect(taken([motion], ["5.1", "5.5"], "5")).toEqual({ "5.1": [], "5.5": [] });
  });

  it("takes the remaining items only when something says which were taken off", () => {
    const of = (decidedBelow: boolean) =>
      consentMotionsFor(
        ["approve the balance of the Consent Agenda"],
        (m) => m,
        null,
        ["1"],
        decidedBelow,
      )("1");
    expect(of(true)).toHaveLength(1);
    expect(of(false)).toEqual([]);
  });

  it("keeps a part taken off its item out of the item's motion", () => {
    const numbers = ["3.a", "3.b"];
    expect(taken(["approve Consent Item 3 except 3.b"], numbers)).toEqual({
      "3.a": [0],
      "3.b": [],
    });
    expect(taken(["approve item 3 of the Consent Agenda except 3.b"], numbers)["3.b"]).toEqual([]);
    expect(taken(["pull item 3.b", "approve Consent Items 1-5"], numbers)).toEqual({
      "3.a": [1],
      "3.b": [],
    });
  });

  it("reads a long list and hostile text at once", () => {
    const start = Date.now();
    consentMotionScope(`approve items ${"1-200, ".repeat(5000)}`);
    consentMotionScope(`approve item ${" ".repeat(50000)}x ${"item ".repeat(20000)}`);
    expect(Date.now() - start).toBeLessThan(1000);
  });
});

it("a CivicClerk consent section with two motions gives each item its own result and votes", () => {
  const vote = (motionName: string, passFail: number, yes: string[]) => ({
    motionName,
    passFail,
    yesVotes: yes.map((votersName) => ({ votersName })),
    noVotes: [],
    abstainVotes: [],
  });
  const row = (id: number, number: string, name: string) => ({
    id,
    agendaObjectItemOutlineNumber: number,
    agendaObjectItemName: name,
    isSection: 0,
    childItems: [],
  });
  const p = parseCivicClerkAgenda(
    JSON.stringify({
      items: [
        {
          id: 1,
          agendaObjectItemOutlineNumber: "5.",
          agendaObjectItemName: "Consent Agenda",
          isSection: 1,
          minutesItemVotes: [
            vote("approve the Consent Agenda less item b", 1, []),
            vote("table item b on the Consent Agenda until May", 1, []),
          ],
          childItems: [
            row(2, "a.", "Purchase of two road graders"),
            row(3, "b.", "Lease of the depot building"),
          ],
        },
      ],
    }),
  );
  expect(p.items.map((i) => [i.itemNumber, i.action, i.outcome])).toEqual([
    ["5.a", "approve the Consent Agenda less item b", "passed"],
    ["5.b", "table item b on the Consent Agenda until May", "passed"],
  ]);
});
