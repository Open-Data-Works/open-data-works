// Small details that made the rule reader refuse a whole, fully numbered agenda, each beside the
// look-alike it must still refuse (core/src/agenda-pdf.ts). Lines are invented; the shapes are real.
import { describe, expect, it } from "vitest";
import { parseMarker, readOutline as parseAgendaPdfLines, type PdfLine } from "../agenda-pdf.js";

/** A line 5 points a character wide, its marker and title as two runs. */
const L = (y: number, x: number, text: string, page = 1): PdfLine => {
  const m = /^(\S+)\s+(.*)$/.exec(text);
  if (!m || !parseMarker(text))
    return { page, y, h: 12, parts: [{ x, w: text.length * 5, s: text }] };
  const parts = [
    { x, w: m[1]!.length * 5, s: m[1]! },
    { x: x + 18, w: m[2]!.length * 5, s: m[2]! },
  ];
  return { page, y, h: 12, parts };
};
const margin = (page = 1): PdfLine[] =>
  [40, 26].map((y) => ({ page, y, h: 12, parts: [{ x: 72, w: 468, s: `Notice text ${y} foot` }] }));
const top = [L(700, 250, "AGENDA"), L(670, 72, "1. Call to Order"), L(650, 72, "2. Roll Call")];
const end = [L(400, 72, "4. Public Comment"), L(380, 72, "5. Adjournment")];
const read = (...middle: PdfLine[]) =>
  parseAgendaPdfLines([...top, ...middle, ...end, ...margin()]);
const titles = (r: ReturnType<typeof read>) => r.items.map((i) => i.title);

describe("a marker", () => {
  it.each([
    ["VII.Adjourn", "Adjourn"],
    ["V.OLD BUSINESS", "OLD BUSINESS"],
    ["A). Vote on the grant", "Vote on the grant"],
    ["a.) Monthly report", "Monthly report"],
    ["(b). Staff comments", "Staff comments"],
  ])("%s", (line, rest) => {
    expect(parseMarker(line)?.rest).toBe(rest);
  });

  it("is not an initial or an abbreviation", () => {
    for (const t of ["I.T. Director", "V.F.W. Hall", "C.Smith", "X.Y. Lee"]) {
      expect(parseMarker(t), t).toBeNull();
    }
  });

  it("this reader does not know leaves a doubt", () => {
    const r = read(L(630, 72, "3. Mill Road plan"), L(610, 110, "1(a). Applicant presentation"));
    expect(r.doubts).toContain("stray_marker");
  });
});

describe("a number the writer got wrong", () => {
  const list = (...numbers: number[]) =>
    parseAgendaPdfLines([
      ...top,
      ...numbers.map((n, i) =>
        L(
          630 - 20 * i,
          72,
          `${n}. ${["Mill Road", "Oak Street", "Harbor", "Library", "Bridge"][i]!} contract`,
        ),
      ),
      ...margin(),
    ]);

  it("printed twice, the list goes on", () => {
    const r = list(3, 4, 4, 5, 6);
    expect(r.items).toHaveLength(7);
    expect(r.doubts).toEqual([]);
  });

  it("left out, with every line between read", () => {
    expect(list(3, 4, 6, 7).doubts).toEqual([]);
  });

  it("is a doubt when a line between was not read, when two are left out, or a second time", () => {
    const r = parseAgendaPdfLines([
      ...top,
      L(630, 72, "3. Review plan A"),
      L(600, 110, "Mill Road contract"),
      L(570, 72, "5. Review plan B"),
      L(550, 72, "6. Adjournment"),
      ...margin(),
    ]);
    expect(r.doubts).toContain("numbering_gap");
    expect(list(3, 4, 7, 8).doubts).toContain("numbering_gap");
    expect(list(3, 5, 6, 8).doubts).toContain("numbering_gap");
  });
});

describe("what stands around the list", () => {
  it("a heading right over the next number lost nothing; one over text may have", () => {
    const next = L(600, 72, "4. New Business");
    const tail = [L(580, 90, "a. Mill Road plan"), L(560, 72, "5. Adjournment"), ...margin()];
    const old = L(630, 72, "3. Old Business");
    expect(parseAgendaPdfLines([...top, old, next, ...tail]).doubts).toEqual([]);
    expect(
      parseAgendaPdfLines([...top, old, L(615, 90, "\u2022 Oak Street"), next, ...tail]).doubts,
    ).toContain("unread_entries");
  });

  it("the meeting's name or a notice over the list is no entry; an entry is", () => {
    const over = (t: string) =>
      parseAgendaPdfLines([
        L(720, 250, "AGENDA"),
        L(700, 72, t),
        ...top.slice(1),
        L(630, 72, "3. Mill Road plan"),
        ...end,
        ...margin(),
      ]).doubts;
    expect(over("ORDINANCE COMMITTEE")).toEqual([]);
    expect(over("Public comment may be sent by mail")).toEqual([]);
    expect(over("Public Comment")).toContain("unread_entries");
    expect(over("Public Comment on the Agenda")).toContain("unread_entries");
  });

  it("the next meeting's date right under the last item is no entry; other text may be", () => {
    const under = (t: string) =>
      parseAgendaPdfLines([
        ...top,
        L(630, 72, "3. Mill Road plan"),
        L(610, 72, "4. Other Topics"),
        L(584, 72, t),
        ...margin(),
      ]).doubts;
    expect(under("Next Meeting Date: May 27")).toEqual([]);
    expect(under("Persons needing help may call the clerk")).toEqual([]);
    expect(under("Harbor grant")).toContain("unread_entries");
  });

  it("a later page's own head is skipped, whatever its words", () => {
    const r = parseAgendaPdfLines([
      ...top,
      L(630, 72, "3. Mill Road plan"),
      ...margin(),
      L(740, 72, "Public Works Board", 2),
      L(726, 72, "Agenda \u2013 August 24, 2026", 2),
      L(712, 72, "Page Two", 2),
      L(690, 72, "4. Harbor grant", 2),
      L(670, 72, "5. Adjournment", 2),
      ...margin(2),
    ]);
    expect(titles(r)).toHaveLength(5);
    expect(r.doubts).toEqual([]);
  });

  it("an approval of the agenda on top of a page is no page head", () => {
    const r = parseAgendaPdfLines([
      ...top,
      L(630, 72, "3. Mill Road plan"),
      ...margin(),
      L(740, 72, "Approval of the agenda for June 1, 2026", 2),
      L(690, 72, "4. Harbor grant", 2),
      L(670, 72, "5. Adjournment", 2),
      ...margin(2),
    ]);
    expect(r.doubts).toContain("unnumbered_entries");
  });

  it("a notice between entries is none; an entry by the hour is", () => {
    const item = L(630, 72, "3. Mill Road plan");
    expect(read(item, L(604, 72, "Commissioners may break until 4:30 pm")).doubts).toEqual([]);
    expect(read(item, L(610, 72, "Harbor grant")).doubts).toContain("unnumbered_entries");
    expect(read(item, L(610, 110, "7:00 p.m. Transit authority")).doubts).toContain(
      "unnumbered_entries",
    );
  });
});

describe("a title", () => {
  it("drops the blank a clerk fills in, never one for a number or an amount", () => {
    const title = (t: string) => read(L(630, 72, `3. ${t}`));
    expect(titles(title("Staff report _______"))[2]).toBe("Staff report");
    expect(titles(title("Update the website (____)"))[2]).toBe("Update the website");
    for (const t of [
      "Adopt Resolution 2026-____",
      "Adopt Resolution No. ______",
      "Adopt Ordinance ____",
      "Award the bid in the amount of $______",
    ]) {
      expect(title(t).doubts, t).toContain("title_shape");
    }
  });

  it.each([
    "Approval of the Meeting Agenda",
    "Exhibits Committee",
    "Committee Report \u2013 N/A",
    "iNaturalist topics",
    "Sale of a mower to a bidder; and",
    "Call to order;",
    "CALL TO ORDER | Noon",
  ])("%s is whole", (t) => {
    expect(read(L(630, 72, `3. ${t}`)).doubts).toEqual([]);
  });

  it.each(["Regular Meeting Agenda", "Exhibits", "Contract for the", "of the budget", "Mill|Road"])(
    "%s is doubted",
    (t) => {
      expect(read(L(630, 72, `3. ${t}`)).doubts).toContain("title_shape");
    },
  );

  it("may have its case number set apart, not other text", () => {
    const apart = (s: string): PdfLine => {
      const l = L(630, 72, "3. 290 Oak St.");
      return { ...l, parts: [...l.parts, { x: 400, w: 90, s }] };
    };
    expect(read(apart("COA-2026-04-0757")).doubts).toEqual([]);
    expect(read(apart("Planning office")).doubts).toContain("second_column");
  });

  it("has fields under it that are not its next line", () => {
    const item = L(630, 72, "3. Consider the contract for Mill Road");
    expect(read(item, L(616, 90, "Applicant: Acme LLC")).doubts).toEqual([]);
    expect(read(item, L(616, 90, "Oak Street phase two")).doubts).toContain("title_may_go_on");
  });
});

describe("a rule printed with an entry", () => {
  const rule = "Public Comment: speakers will be given three minutes each";
  it("leaves the entry an entry on a plain agenda", () => {
    expect(read(L(630, 72, `3. ${rule}`)).doubts).toEqual([]);
  });

  it("a list of rules is no agenda", () => {
    const r = read(
      L(630, 72, "3. Require the name and address of such persons"),
      L(610, 72, "3. Speakers must sign in before the meeting"),
    );
    expect(r.doubts).toContain("not_agenda_text");
  });
});

describe("what an independent review broke", () => {
  const over = (...t: string[]) =>
    parseAgendaPdfLines([
      ...t.map((x, i) => L(760 - 24 * i, 72, x)),
      ...top.slice(1),
      L(630, 72, "3. Mill Road plan"),
      ...end,
      ...margin(),
    ]).doubts;
  it.each([
    "Public hearing on the 2027 budget will be held at 6:45",
    "Approval of minutes of the Planning Board",
    "Committee Reports to the Board",
    "CONSENT AGENDA",
  ])("an entry over the list that ends like a name: %s", (t) => {
    expect(over("AGENDA", t)).toContain("unread_entries");
  });

  const paged = (...second: string[]) =>
    parseAgendaPdfLines([
      ...top,
      L(630, 72, "3. Mill Road plan"),
      ...margin(),
      ...second.map((t, i) => L(740 - 24 * i, 72, t, 2)),
      L(620, 72, "4. Harbor grant", 2),
      L(600, 72, "5. Adjournment", 2),
      ...margin(2),
    ]);
  it.each([["CONSENT AGENDA ITEMS 5-7"], ["Oak Street variance hearing", "Page 2"]])(
    "a heading or an entry on top of a page: %s",
    (...t) => {
      expect(paged(...t).doubts).toContain("unnumbered_entries");
    },
  );

  it("a section over a page's number keeps its items", () => {
    const r = paged("NEW BUSINESS", "Page 2");
    expect(r.items.find((i) => i.title === "Harbor grant")?.section).toBe("NEW BUSINESS");
  });

  it("a note that may be an entry, and an entry under a note", () => {
    const item = L(630, 72, "3. Mill Road plan");
    const between = (...t: string[]) => read(item, ...t.map((x, i) => L(604 - 14 * i, 72, x)));
    expect(between("Note: public hearing on the harbor grant at 7:00").doubts).toContain(
      "unnumbered_entries",
    );
    const full = `Please note that parking behind the hall is closed for the season ${"now ".repeat(6)}`;
    expect(between(full.trim(), "Harbor grant for the state").doubts).toContain(
      "unnumbered_entries",
    );
    expect(between(full.trim(), "and until the spring").doubts).toEqual([]);
  });

  it("a heading over entries read as headings or files", () => {
    const after = [L(560, 72, "4. Public Comment"), L(540, 72, "5. Adjournment"), ...margin()];
    const under = (...l: PdfLine[]) =>
      parseAgendaPdfLines([...top, L(630, 72, "3. ACTION ITEMS"), ...l, ...after]).doubts;
    expect(under(L(610, 72, "MILL ROAD CONTRACT"), L(590, 72, "HARBOR GRANT"))).toContain(
      "unread_entries",
    );
    expect(under(L(610, 90, "Mill Road contract.pdf"))).toContain("unread_entries");
    // "3. ACTION ITEMS", "4. Mill Road contract": 3 is the section of 4, which 4 would not say.
    expect(under(L(610, 72, "4. Mill Road contract"))).toContain("unread_entries");
  });

  it("an entry under the last item that starts like a notice, or under the next date", () => {
    const under = (...t: string[]) =>
      parseAgendaPdfLines([
        ...top,
        L(630, 72, "3. Mill Road plan"),
        L(610, 72, "4. Other Topics"),
        ...t.map((x, i) => L(584 - 24 * i, 72, x)),
        ...margin(),
      ]).doubts;
    for (const t of [
      "Notice: hearing on Oak Street variance",
      "In accordance with Section 5, hearing on harbor grant",
      "Members of the Public Comments",
      "Next Meeting and budget workshop",
      "If any, late correspondence",
    ]) {
      expect(under(t), t).toContain("unread_entries");
    }
    expect(under("Next Meeting: June 5, 2026", "Harbor grant")).toContain("unread_entries");
    expect(under("Next Meeting: June 5, 2026", "Members:")).toEqual([]);
  });

  it("a number left out whose entry was read as a file or into a title", () => {
    const gap = (...l: PdfLine[]) =>
      parseAgendaPdfLines([
        ...top,
        ...l,
        L(570, 72, "5. Library lease"),
        L(550, 72, "6. Adjournment"),
        ...margin(),
      ]).doubts;
    const item = L(630, 72, "3. Mill Road contract");
    expect(gap(item, L(600, 90, "Harbor grant agreement.pdf"))).toContain("numbering_gap");
    expect(gap(L(630, 72, "3. Mill Road contract 4.Harbor grant"))).toContain("numbering_gap");
    expect(
      gap(L(630, 72, "3. New Business"), L(610, 90, "a. Mill Road contract 4. Harbor grant")),
    ).toContain("numbering_gap");
  });

  it("a number set apart from a title that says nothing without it", () => {
    const l = L(630, 72, "3. Resolution");
    expect(read({ ...l, parts: [...l.parts, { x: 400, w: 60, s: "R-2026-14" }] }).doubts).toContain(
      "second_column",
    );
  });

  it("a title cut at and/or, two entries joined by bars, a call-in line", () => {
    const doubts = (t: string) => read(L(630, 72, `3. ${t}`)).doubts;
    expect(doubts("Repair and/or")).toContain("title_shape");
    expect(doubts("Mill Road contract | Harbor grant | Library lease")).toContain("title_shape");
    expect(doubts("Zoom: passcode 55")).toContain("not_agenda_text");
  });
});
