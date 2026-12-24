import { describe, expect, it } from "vitest";
import { parseAgendaPdfLines } from "../agenda-pdf.js";
import type { PdfLine } from "../agenda-pdf.js";
import { isUnnumberedAgendaId } from "../agenda-pdf-plain.js";

/** Lines down one page, 24 points apart: [left edge, text], or the text alone at the edge. */
type Row = string | [number, string];
function page(rows: readonly Row[], pitch = 24): PdfLine[] {
  return rows.map((r, i) => {
    const [x, s] = typeof r === "string" ? [72, r] : r;
    return { page: 1, y: 740 - pitch * i, h: 12, parts: [{ x, w: s.length * 5.5, s, f: "a" }] };
  });
}
const read = (...rows: Row[]) => parseAgendaPdfLines(page(rows));
const list = (...rows: Row[]) => {
  const r = read(...rows);
  return r.doubts.length > 0 || !r.recognized
    ? null
    : r.items.map((i) => [i.vendorItemId, i.section, i.title] as const);
};
const HEAD: Row[] = ["Tuesday, May 5, 2026, 7:00 PM", "AGENDA"];

describe("entries without a number", () => {
  it("plain headings with numbers only under them", () => {
    expect(
      list(
        ...HEAD,
        "CALL TO ORDER",
        "ROLL CALL",
        "APPROVAL OF MINUTES",
        "NEW BUSINESS",
        [90, "1. Mill Road contract"],
        [90, "2. Harbor grant"],
        "OLD BUSINESS",
        "PUBLIC COMMENT",
        "ADJOURNMENT",
      ),
    ).toEqual([
      ["u1", null, "CALL TO ORDER"],
      ["u2", null, "ROLL CALL"],
      ["u3", null, "APPROVAL OF MINUTES"],
      ["1", "NEW BUSINESS", "Mill Road contract"],
      ["2", "NEW BUSINESS", "Harbor grant"],
      ["u4", null, "OLD BUSINESS"],
      ["u5", null, "PUBLIC COMMENT"],
      ["u6", null, "ADJOURNMENT"],
    ]);
  });

  it("numbered headings over bullets", () => {
    expect(
      list(
        ...HEAD,
        "1. Call to Order",
        "2. Minutes of April 7",
        "3. Old Business",
        [90, "\u2022 Harbor grant"],
        [90, "\u2022 Library lease"],
        "4. New Business",
        [90, "\u2022 Nothing at this time"],
        "5. Adjournment",
      ),
    ).toEqual([
      ["1", null, "Call to Order"],
      ["2", null, "Minutes of April 7"],
      ["u1", "Old Business", "Harbor grant"],
      ["u2", "Old Business", "Library lease"],
      ["5", null, "Adjournment"],
    ]);
  });

  it("carry no number and an id that says so", () => {
    const r = read(...HEAD, "Call to Order", "Roll Call", "Approval of Minutes", "Adjournment");
    expect(r.items).toHaveLength(4);
    for (const i of r.items) {
      expect(i.itemNumber).toBeNull();
      expect(isUnnumberedAgendaId(i.vendorItemId)).toBe(true);
    }
    for (const id of ["1", "u", "u.1", "u1.a", "U1", "s1/2"]) {
      expect(isUnnumberedAgendaId(id), id).toBe(false);
    }
  });

  it("a wrapped bullet keeps its dash", () => {
    const rows = page([
      ...HEAD,
      "Call to Order",
      "New Business",
      [90, "\u2022 Office hours on Tuesday from 8:30 am \u2013"],
      [102, "4:00 pm at the hall"],
      "Public Comment",
      "Adjournment",
    ]);
    // The second line of the bullet stands close under the first.
    const moved = rows.map((l, i) => (i >= 5 ? { ...l, y: l.y + 10 } : l));
    expect(parseAgendaPdfLines(moved).items[1]?.title).toBe(
      "Office hours on Tuesday from 8:30 am \u2013 4:00 pm at the hall",
    );
  });

  it("notices, names under the roll call and the posting certificate are no entries", () => {
    const got = list(
      ...HEAD,
      "CALL TO ORDER",
      "ROLL CALL",
      "Jane Example, John Sample", // pr-gate: allow (synthetic names)
      "PUBLIC COMMENT",
      "Members of the public may speak for three minutes each on any matter.",
      "NEW BUSINESS",
      [90, "1. Mill Road contract"],
      "ADJOURNMENT",
      "I certify that this notice was posted on May 1, 2026",
    );
    expect(got?.map((i) => i[2])).toEqual([
      "CALL TO ORDER",
      "ROLL CALL",
      "PUBLIC COMMENT",
      "Mill Road contract",
      "ADJOURNMENT",
    ]);
  });
});

describe("one line with no place, and nothing is read", () => {
  const with_ = (...rows: Row[]) =>
    list(...HEAD, "CALL TO ORDER", "NEW BUSINESS", ...rows, "PUBLIC COMMENT", "ADJOURNMENT");
  it("reads the frame itself", () => {
    expect(with_([90, "1. Mill Road contract"])).not.toBeNull();
  });
  it.each<[string, Row[]]>([
    ["an entry by the hour", [[90, "1. Mill Road contract"], "7:15 PM Harbor hearing"]],
    ["a plain entry beside numbers", [[90, "1. Mill Road contract"], "Harbor grant for the state"]],
    ["a name alone", [[90, "Jane Example"]]], // pr-gate: allow (synthetic name)
    ["a blank to fill in", [[90, "Resolution No. ________"]]],
    ["minutes", [[90, "Motion by Example, seconded by Sample, motion carried"]]],
  ])("%s", (_, rows) => {
    expect(with_(...rows)).toBeNull();
  });

  it("the same entry twice is a script for the meeting", () => {
    expect(
      list(...HEAD, "CALL TO ORDER", "ROLL CALL", "APPROVAL OF BILLS", "ROLL CALL", "ADJOURNMENT"),
    ).toBeNull();
  });

  it("entries of two lines each", () => {
    const rows = page([
      ...HEAD,
      "CALL TO ORDER",
      "NEW BUSINESS",
      [90, "Permit for 13 Mill Road"],
      [90, "Garage in the back"],
      [90, "Permit for 15 Harbor Road"],
      [90, "Fence on the side"],
      "PUBLIC COMMENT",
      "ADJOURNMENT",
    ]);
    const moved = rows.map((l, i) => (i === 5 || i === 7 ? { ...l, y: l.y + 9 } : l));
    expect(parseAgendaPdfLines(moved).items).toEqual([]);
  });
});

// Each was read, and wrongly, before an independent review: an entry lost without a word, or a line
// that is no entry read as one.
describe("what an independent review broke", () => {
  const top: Row[] = [...HEAD, "1. CALL TO ORDER", "2. ROLL CALL", "3. APPROVAL OF MINUTES"];
  const end: Row[] = ["6. PUBLIC COMMENT", "7. ADJOURNMENT"];
  const b = (s: string): Row => [90, `\u2022 ${s}`];
  const under = (...rows: Row[]) =>
    list(...top, "4. OLD BUSINESS", b("Mill Road contract"), ...rows, ...end);

  it("reads the frame itself", () => {
    expect(under("5. NEW BUSINESS", b("Oak Street bids"))).toHaveLength(7);
  });
  it.each<[string, Row[]]>([
    [
      "entries under a numbered one that is no group",
      ["5. TOWN MANAGER", [90, "Sewer rate increase"], [90, "Request to hire a clerk"]],
    ],
    [
      "entries under a department's name",
      ["5. NEW BUSINESS", b("Public Works"), [120, "\u2022 Salt bids"], b("Oak Street bids")],
    ],
    [
      "business that sounds like a notice",
      [
        "5. NEW BUSINESS",
        b("Oak Street bids"),
        b("All Terrain Vehicle ordinance reading and vote"),
      ],
    ],
    ["a form line filled in", ["5. NEW BUSINESS", [90, "Vote: Budget amendment for library"]]],
    ["a second by somebody", ["5. NEW BUSINESS", [90, "Motion by Example, second by Sample"]]],
    [
      "a list under a title that names many",
      ["5. NEW BUSINESS", b("Review of applications by the board"), [120, "\u2022 Garage"]],
    ],
    ["one full stop", ["5. TOWN MANAGER", [90, "Contract with a paving company."]]],
    [
      "a month that looks like a rule",
      ["5. TOWN MANAGER", [90, "Memorial Day parade route and road closures for May 25 2026"]],
    ],
    ["bullets under a comment slot", ["5. PUBLIC COMMENT", b("Three minutes each")]],
    ["how it was posted, as a bullet", ["5. NEW BUSINESS", b("Posted March 1, 2026")]],
  ])("%s", (_, rows) => {
    expect(under(...rows)).toBeNull();
  });

  it("business over the call to order", () => {
    expect(
      list(
        ...HEAD,
        "Budget review with department heads",
        ...top.slice(2),
        "4. NEW BUSINESS",
        b("Oak Street bids"),
        ...end,
      ),
    ).toBeNull();
  });

  it("business below the adjournment, or no adjournment at all", () => {
    const body: Row[] = [...top, "4. NEW BUSINESS", b("Oak Street bids")];
    expect(list(...body, "5. ADJOURNMENT")).toHaveLength(5);
    expect(list(...body, "5. ADJOURNMENT", "EXECUTIVE SESSION", b("Mill Road land"))).toBeNull();
    expect(list(...body, "STAFF REPORT", b("Background of the bids"))).toBeNull();
    expect(list(...body, "Note: items may be taken out of order")).toBeNull();
  });

  describe("plain lines under a plain heading", () => {
    const plain = (...rows: Row[]) =>
      list(...HEAD, "CALL TO ORDER", "ROLL CALL", ...rows, "ADJOURNMENT");
    it("reads the frame itself", () => {
      const rows: Row[] = ["NEW BUSINESS", [90, "Oak Street bids"], [90, "Library roof"]];
      expect(plain(...rows)).toHaveLength(5);
    });
    it.each<[string, Row[]]>([
      [
        "a short line that sounds like a notice, on a page of short lines",
        [
          "NEW BUSINESS",
          [90, "Oak Street bids"],
          [90, "The Hartford insurance renewal for town buildings"],
          [90, "Dog park"],
        ],
      ],
      [
        "the next heading in other print",
        ["NEW BUSINESS", "Oak Street bids", "Old Business", "Harbor grant"],
      ],
      [
        "headings of their own among the entries",
        ["NEW BUSINESS", [90, "PLANNING"], [90, "Oak Street variance"], [90, "HIGHWAY"]],
      ],
      [
        "an entry on two lines",
        ["NEW BUSINESS", [90, "Application 26-4, side yard"], [90, "14 Elm Street, variance"]],
      ],
      ["a page head", ["NEW BUSINESS", [90, "Oak Street bids"], [90, "Council Agenda March 3"]]],
      ["who is there", ["STAFF PRESENT", [90, "Town Clerk"]]],
    ])("%s", (_, rows) => {
      expect(plain(...rows)).toBeNull();
    });
    it("a work session over the call to order, or under the adjournment", () => {
      const body: Row[] = ["CALL TO ORDER", "ROLL CALL", "NEW BUSINESS", [90, "Oak Street bids"]];
      expect(list(...HEAD, ...body, "ADJOURNMENT")).toHaveLength(4);
      expect(list(...HEAD, "6:00 PM Work Session", ...body, "ADJOURNMENT")).toBeNull();
      expect(list(...HEAD, ...body, "ADJOURNMENT", "WORK SESSION", "Library roof")).toBeNull();
    });
  });

  it("a plain heading between numbers does not take the next number under it", () => {
    expect(
      list(
        ...top,
        "4. OLD BUSINESS",
        b("Harbor grant"),
        "NEW BUSINESS",
        b("Oak Street bids"),
        "5. PUBLIC COMMENT",
        "6. ADJOURNMENT",
      ),
    ).toBeNull();
  });
});
