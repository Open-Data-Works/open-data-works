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
    expect(consentMotionScope(motion)).toEqual({ kind: "named", names });
  });

  it.each([
    ["Approve", []],
    ["To approve as presented", []],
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
    [
      "approve consent calendar except for Ite, 10.D., 10.F. and 10.I. (a conflict declared on Item No. 10.C)",
      ["10.d", "10.f", "10.i"],
    ],
  ])("covers the section: %s", (motion, names) => {
    const scope = consentMotionScope(motion);
    expect(scope.kind).toBe("whole");
    expect(scope.names.slice(0, Math.max(names.length, 1))).toEqual(names);
  });

  it.each([
    "delay any arboretum funding until 2030",
    "create a sub quorum to look into an ethics commission",
    "TO AMEND CONSENT AGENDA MOTION",
    "approve an amendment for Item 10 to include language in the resolution",
    "approve the Minutes of the Work Session held March 9, 2026",
    "change the order of business to move I. Ordinances to after the Consent Agenda",
  ])("is no motion on the section's items: %s", (motion) => {
    expect(consentMotionScope(motion).kind).toBe("other");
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

  it("keeps a section's only motion on every item unless it leaves the item out", () => {
    expect(taken(["roll call on the consent items"], ["1", "2"])).toEqual({ "1": [0], "2": [0] });
    expect(taken(["approve Consent Agenda items 3 and 4"], ["A", "B"])).toEqual({ A: [0], B: [0] });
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
