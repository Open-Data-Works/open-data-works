// The layouts the rule reader of AgendaCenter agendas refuses, and look-alikes it must still read
// (core/src/agenda-pdf.ts, AGENDA_PDF_DOUBTS). Lines are invented; the shapes are from real agendas.
import { describe, expect, it } from "vitest";
import {
  AGENDA_PDF_DOUBTS,
  groupLines,
  lineText,
  parseAgendaPdfLines,
  parseMarker,
  readAgendaPdf,
  withoutTimeColumn,
  type AgendaPdfDoubt,
  type PdfLine,
} from "../agenda-pdf.js";

/** A line 5 points a character wide, its marker and title as two runs. */
const L = (y: number, x: number, text: string, page = 1): PdfLine => {
  const m = /^(\S+)\s+(.*)$/.exec(text);
  if (!m || !parseMarker(text))
    return { page, y, h: 12, parts: [{ x, w: text.length * 5, s: text }] };
  return {
    page,
    y,
    h: 12,
    parts: [
      { x, w: m[1]!.length * 5, s: m[1]! },
      { x: x + 18, w: m[2]!.length * 5, s: m[2]! },
    ],
  };
};
/** Two foot lines that set the right margin of the page at 540. */
const margin = (page = 1): PdfLine[] =>
  [40, 26].map((y) => ({ page, y, h: 12, parts: [{ x: 72, w: 468, s: `Notice text ${y} foot` }] }));
const top = [L(700, 250, "AGENDA"), L(670, 72, "1. Call to Order"), L(650, 72, "2. Roll Call")];
const end = [L(400, 72, "4. Public Comment"), L(380, 72, "5. Adjournment")];
const read = (...middle: PdfLine[]) =>
  parseAgendaPdfLines([...top, ...middle, ...end, ...margin()]);
const titles = (...middle: PdfLine[]) => read(...middle).items.map((i) => i.title);
const long = "Consider a resolution awarding the contract for the Mill Road water main project"; // 80 chars

describe("a title over two lines", () => {
  it("joins when the next line's first word had no room left", () => {
    const r = read(L(630, 72, `3. ${long}`), L(616, 90, "Replacement Phase Two"));
    expect(r.items[2]!.title).toBe(`${long} Replacement Phase Two`);
    expect(r.doubts).toEqual([]);
  });

  it("is doubted when there was room and the line may still be the title's", () => {
    const r = read(
      L(630, 72, "3. Consider the contract for Mill Road"),
      L(616, 90, "Replacement Phase Two"),
    );
    expect(r.items[2]!.title).toBe("Consider the contract for Mill Road");
    expect(r.doubts).toContain("title_may_go_on");
  });

  it("joins a line that starts with a dash after a full line, not a list of dashes", () => {
    const full = `${long} by Acme LLC`;
    expect(titles(L(630, 72, `3. ${full}`), L(616, 90, "\u2013 Replacement Phase"))[2]).toBe(
      `${full} \u2013 Replacement Phase`,
    );
    const list = read(L(630, 72, "3. Repairs on Mill Road"), L(616, 90, "\u2013 Sidewalks"));
    expect(list.items[2]!.title).toBe("Repairs on Mill Road");
    expect(list.doubts).toEqual([]);
  });

  it("doubts a case number in brackets left under the title, not a note in brackets", () => {
    const t = L(630, 72, "3. Consider a new sign for the library");
    expect(read(t, L(616, 90, "(Application 2026-23)")).doubts).toContain("title_may_go_on");
    expect(read(t, L(616, 90, "(Copies are at the front desk)")).doubts).toEqual([]);
  });
});

describe("line reading", () => {
  it("keeps a raised ordinal with its number", () => {
    const item = (str: string, x: number, y: number, size: number, width: number) => ({
      str,
      width,
      height: size,
      transform: [size, 0, 0, size, x, y],
    });
    const lines = groupLines(1, [
      item("Minutes of May 5", 72, 600, 12, 80),
      item("th", 152, 605, 7, 6),
      item(" meeting", 158, 600, 12, 40),
    ]);
    expect(lines.map(lineText)).toEqual(["Minutes of May 5th meeting"]);
  });

  it("drops a start time printed in its own column", () => {
    const l: PdfLine = {
      page: 1,
      y: 600,
      h: 12,
      parts: [
        { x: 72, w: 10, s: "3." },
        { x: 100, w: 35, s: "6:05 PM" },
        { x: 180, w: 100, s: "Budget hearing" },
      ],
    };
    expect(lineText(withoutTimeColumn(l))).toBe("3. Budget hearing");
  });

  it("never reads a file's name as an item", () => {
    const r = read(
      L(630, 72, "3. Approval of Minutes"),
      L(610, 90, "Documents:"),
      L(596, 100, "1. MINUTES MAY 5.PDF"),
    );
    expect(r.items.map((i) => i.title)).not.toContain("MINUTES MAY 5.PDF");
    expect(r.doubts).toEqual([]);
  });
});

describe("a doubted layout", () => {
  const three = L(630, 72, "3. Old Business");
  const cases: Record<AgendaPdfDoubt, PdfLine[]> = {
    numbering_gap: [...top, L(630, 72, "4. Old Business"), L(610, 72, "7. Adjournment")],
    stray_marker: [...top, three, L(610, 90, "a. Fence"), L(596, 90, "7. Gate"), ...end],
    title_may_go_on: [
      ...top,
      L(630, 72, "3. Consider the contract for Mill Road"),
      L(616, 90, "Replacement Phase Two"),
      ...end,
    ],
    title_shape: [...top, L(630, 72, "3. Consider the budget (second reading"), ...end],
    second_column: [
      ...top,
      {
        ...three,
        parts: [...three.parts, { x: 400, w: 60, s: "Town Planner" }],
      },
      ...end,
    ],
    unread_entries: [
      ...top,
      three,
      L(600, 200, "PROPOSED RESOLUTIONS"),
      L(570, 60, "1. Accept the harbor grant"),
    ],
    unnumbered_entries: [...top, three, L(600, 72, "Harbor truck purchase"), ...end],
    not_agenda_text: [
      ...top,
      L(630, 72, "3. Speakers must state their name for the record"),
      ...end,
    ],
    too_few_items: [L(700, 250, "AGENDA"), L(670, 72, "1. Call to Order"), L(650, 72, "2. Budget")],
  };

  it.each(AGENDA_PDF_DOUBTS)("%s", (doubt) => {
    expect(parseAgendaPdfLines([...cases[doubt], ...margin()]).doubts).toContain(doubt);
  });

  it("is not a plain numbered agenda", () => {
    expect(read(three).doubts).toEqual([]);
  });

  it.each([
    ["a comment period with its time limit", "3. Public Comments (please limit to 3 minutes)"],
    ["a title that ends in a colon", "3. Old Business:"],
    ["a swearing-in", "3. Swearing-In"],
  ])("is not %s", (_, text) => {
    expect(read(L(630, 72, text)).doubts).toEqual([]);
  });

  it("is not a page number beside the titles", () => {
    const l = { ...three, parts: [...three.parts, { x: 500, w: 20, s: "Pg. 1-3" }] };
    expect(read(l).doubts).toEqual([]);
  });

  it("is a numbered list with no agenda word on its page: an ordinance's streets", () => {
    const r = parseAgendaPdfLines([
      L(700, 72, "The following streets are closed during the works"),
      ...["Elm Street", "Oak Street", "Pine Street", "Main Street"].map((s, i) =>
        L(670 - 20 * i, 90, `${"abcd"[i]}. ${s}`),
      ),
      ...margin(),
    ]);
    expect(r.doubts).toContain("not_agenda_text");
  });

  it("is one lettered list of several, each under its own bullet", () => {
    const r = parseAgendaPdfLines([
      L(700, 250, "Meeting agenda"),
      L(670, 72, "\u2022 Consent items"),
      L(650, 100, "a) Approval of bills"),
      L(630, 100, "b) Approval of the minutes"),
      L(610, 100, "c) Approval of a library grant"),
      L(590, 72, "\u2022 Reports from the departments"),
      L(570, 100, "a) Police report"),
      L(550, 100, "b) Fire report"),
      ...margin(),
    ]);
    expect(r.doubts).toContain("numbering_gap");
  });
});

describe("a numbered section named AGENDA", () => {
  it("is the section of the items under it", () => {
    const r = read(L(630, 72, "3. AGENDA"), L(610, 100, "a. Downtown streets review"));
    expect(r.items.find((i) => i.title.startsWith("Downtown"))?.section).toBe("AGENDA");
  });
});

describe("readAgendaPdf", () => {
  /** A one-page PDF of Helvetica lines at x = 72. */
  const pdf = (lines: string[]) => {
    const text = lines
      .map((t, i) => `BT /F1 12 Tf 72 ${700 - 24 * i} Td (${t.replace(/[()\\]/g, "\\$&")}) Tj ET`)
      .join("\n");
    return new TextEncoder().encode(
      "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n" +
        "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
        "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R" +
        "/Resources<</Font<</F1 5 0 R>>>>>>endobj\n" +
        `4 0 obj<</Length ${text.length}>>stream\n${text}\nendstream endobj\n` +
        "5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n" +
        "trailer<</Root 1 0 R>>\n%%EOF\n",
    );
  };

  it("posts the items of an agenda it has no doubt about", async () => {
    const r = await readAgendaPdf(
      pdf(["AGENDA", "1. Call to Order", "2. Approval of Minutes", "3. Adjournment"]),
    );
    expect(r.error).toBeNull();
    expect(r.items.map((i) => i.title)).toEqual([
      "Call to Order",
      "Approval of Minutes",
      "Adjournment",
    ]);
  });

  it("refuses a doubted one whole and says why", async () => {
    const r = await readAgendaPdf(
      pdf(["AGENDA", "1. Call to Order", "2. Approval of Minutes", "5. Adjournment"]),
    );
    expect(r.items).toEqual([]);
    expect(r.error).toBe("layout not read: numbering_gap");
  });
});

describe("entries the outline does not hold", () => {
  const agenda = (...lines: PdfLine[]) => parseAgendaPdfLines([...lines, ...margin()]);
  const list = [...top, L(630, 72, "3. Old Business"), ...end];

  it("reads a number with no space after it", () => {
    const close = { ...L(630, 72, ""), parts: [{ x: 72, w: 80, s: "3.New Business" }] };
    const r = agenda(...top, close, ...end);
    expect(r.items).toHaveLength(5);
    expect(r.doubts).toEqual([]);
    expect(r.items[2]!.title).toBe("New Business");
    expect(parseMarker("3.III Fence")?.stem).toBe("3.III");
  });

  it("doubts a comment period or an unknown timed entry before the list, reads known ones", () => {
    const [head, ...rest] = list;
    // It could be the list's heading: refused.
    expect(agenda(head!, L(690, 72, "PUBLIC COMMENT:"), ...rest).doubts).toEqual([
      "unread_entries",
    ]);
    const unknown = [L(690, 72, "6:30 PM Harbor fence"), L(680, 72, "6:50 PM Budget report")];
    expect(agenda(head!, ...unknown, ...rest).doubts).toEqual(["unread_entries"]);
    const timed = agenda(
      head!,
      L(690, 72, "6:30 PM Harbor report"),
      L(680, 72, "6:50 PM Budget report"),
      ...rest,
    );
    expect(timed.doubts).toEqual([]);
    expect(timed.items.slice(0, 2).map((i) => [i.itemNumber, i.title])).toEqual([
      [null, "Harbor report"],
      [null, "Budget report"],
    ]);
    expect(agenda(head!, L(690, 72, "PLEDGE OF ALLEGIANCE"), ...rest).doubts).toEqual([]);
  });

  it("doubts a heading with nothing numbered under it, unless it says none", () => {
    const at = (t: string) => [
      ...top,
      L(630, 72, t),
      L(616, 200, "The harbor fence"),
      L(600, 72, "4. Reports"),
      L(586, 90, "A. Harbor"),
      L(572, 72, "5. Adjournment"),
    ];
    expect(agenda(...at("3. New Business")).doubts).toContain("unread_entries");
  });

  it("doubts an unnumbered line right under the last item, and an item that is only a number", () => {
    const open = [...top, L(630, 72, "3. Reports of the harbor board")];
    expect(agenda(...open, L(600, 72, "Consider sale of the fire truck")).doubts).toContain(
      "unread_entries",
    );
    expect(agenda(...open, L(600, 72, "Adjourn")).doubts).toEqual([]);
    expect(
      agenda(...top, ...list.slice(3, 4), L(610, 90, "A. #109-2026"), ...end).doubts,
    ).toContain("unread_entries");
  });
});

describe("words a title must keep", () => {
  const runs = (y: number, ...parts: [number, number, string][]): PdfLine => ({
    page: 1,
    y,
    h: 12,
    parts: parts.map(([x, w, s]) => ({ x, w, s })),
  });

  it("keeps a bare number that starts a title", () => {
    const l = runs(600, [72, 10, "3."], [100, 12, "12"], [118, 100, "Elm Street variance"]);
    expect(lineText(withoutTimeColumn(l))).toBe("3. 12 Elm Street variance");
  });

  it("does not take the widest title of a page of short lines for the margin", () => {
    const r = parseAgendaPdfLines([
      ...top,
      L(630, 72, "3. Review of the library budget"),
      L(616, 90, "Discussion only"),
      ...end,
    ]);
    expect(r.items[2]!.title).toBe("Review of the library budget");
    expect(r.doubts).toContain("title_may_go_on");
  });

  it("doubts justified lines whose last words line up like a column", () => {
    const row = (y: number, n: string, t: string, w: string) =>
      runs(y, [72, 10, n], [90, 400, t], [502, 38, w]);
    const r = parseAgendaPdfLines([
      L(700, 250, "AGENDA"),
      row(670, "1.", "Approve the contract for the Mill Road water", "main"),
      row(650, "2.", "Approve the contract for the Elm Street sewer", "line"),
      row(630, "3.", "Approve the contract for the Oak Avenue storm", "pipe"),
      L(610, 72, "4. Adjournment"),
    ]);
    expect(r.doubts).toContain("second_column");
  });
});
