import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AGENDA_AI_MAX_CALL_USD,
  AGENDA_AI_READER,
  agendaAiPost,
  checkAgendaAiItems,
  parseAgendaAiRequest,
  readAgendaWithAi,
} from "../agenda-ai.js";
import { checkAgendaPdfPost, agendaPdfPostToParsed, AgendaInputError } from "../agenda-items.js";
import { fitSourceLines, type AiSourceLine } from "../ai-reader.js";
import { lineText, parseAgendaPdfLines, type PdfLine } from "../agenda-pdf.js";

const src = (...texts: [number, string][]): AiSourceLine[] =>
  texts.map(([page, text], id) => ({ id, page, text }));

const item = (
  number: string,
  title: string,
  title_lines: number[],
  section = "",
  section_line = -1,
) => ({ number, title, title_lines, section, section_line });

const LINES = src(
  [1, "CITY OF EXAMPLE CITY COUNCIL"], // 0
  [1, "1. Call to Order 6:00 PM"], // 1
  [1, "2. CONSENT AGENDA"], // 2
  [1, "a. Approve minutes of the October 6, 2026"], // 3
  [1, "regular meeting"], // 4
  [1, "b. Approve claims"], // 5
  [2, "3. Adjourn"], // 6
);

describe("checkAgendaAiItems", () => {
  it("keeps grounded items with page, lines and section", () => {
    const { items, rejected } = checkAgendaAiItems(
      {
        items: [
          item("1", "Call to Order", [1]),
          item(
            "a",
            "Approve minutes of the October 6, 2026 regular meeting",
            [3, 4],
            "CONSENT AGENDA",
            2,
          ),
          item("b.", "Approve claims", [5], "CONSENT AGENDA", 2),
          item("3", "Adjourn", [6]),
        ],
      },
      LINES,
      [],
    );
    expect(rejected).toEqual({});
    expect(
      items.map((i) => [i.number, i.section, i.title, i.page, i.lines, i.sectionLine]),
    ).toEqual([
      ["1", null, "Call to Order", 1, [1], null],
      [
        "a",
        "CONSENT AGENDA",
        "Approve minutes of the October 6, 2026 regular meeting",
        1,
        [3, 4],
        2,
      ],
      ["b", "CONSENT AGENDA", "Approve claims", 1, [5], 2],
      ["3", null, "Adjourn", 2, [6], null],
    ]);
    expect(items.every((i) => i.evidence === "grounded" && i.confidence === 0.7)).toBe(true);
  });

  it("an item the rule reader read the same way is agreed", () => {
    const { items } = checkAgendaAiItems(
      {
        items: [item("b", "Approve claims", [5], "CONSENT AGENDA", 2), item("3", "Adjourn", [6])],
      },
      LINES,
      [
        { number: "b", section: "Consent Agenda", title: "Approve claims." },
        { number: "3", section: "CONSENT AGENDA", title: "Adjourn" }, // section differs
      ],
    );
    expect(items.map((i) => [i.title, i.evidence, i.confidence])).toEqual([
      ["Approve claims", "agreed", 0.9],
      ["Adjourn", "grounded", 0.7],
    ]);
  });

  it("never keeps an invented or repaired value", () => {
    const { items, rejected } = checkAgendaAiItems(
      {
        items: [
          item("1", "Call to Order of the meeting", [1]), // words not printed
          item("4", "Call to Order", [1]), // number not on the line
          item("1", "Call to Order", [1], "OPENING", 0), // section not on its line
          item("a", "Approve minutes", [3], "CONSENT AGENDA", 5), // cut title (and heading below)
          item("b", "Approve claims", [5], "", 2), // a section line without text
          item("3", "Adjourn", [6]),
          item("3", "Adjourn", [6]), // repeated
          { number: 3, title: "Adjourn" }, // malformed
          item("1", "Call", [1.5]),
        ],
      },
      LINES,
      [],
    );
    expect(items.map((i) => i.title)).toEqual(["Adjourn"]);
    expect(rejected).toEqual({
      title_not_grounded: 1,
      number_not_grounded: 1,
      title_cut: 1,
      section_not_grounded: 2,
      duplicate: 1,
      malformed: 2,
    });
    expect(items[0]!.quote).toBe("3. Adjourn");
  });

  it("a number and a title from different printed items are never paired", () => {
    const lines = src([1, "3. Call to order"], [1, "4. Approve budget"]);
    const { items, rejected } = checkAgendaAiItems(
      {
        items: [
          item("3", "Approve budget", [0, 1]), // 3's marker, 4's title
          item("3", "Call to order", [0]),
          item("4", "Approve budget", [1]),
        ],
      },
      lines,
      [],
    );
    expect(items.map((i) => [i.number, i.title])).toEqual([
      ["3", "Call to order"],
      ["4", "Approve budget"],
    ]);
    expect(rejected).toEqual({ number_not_grounded: 1 });
  });

  it("a title that drops words from the front of its line is refused", () => {
    const lines = src([1, "5. Disapprove the claims of the estate"], [1, "6. Not approve plan B"]);
    const { items, rejected } = checkAgendaAiItems(
      {
        items: [
          item("5", "approve the claims of the estate", [0]),
          item("6", "approve plan B", [1]),
          item("", "Disapprove the claims of the estate", [0]), // unnumbered: nothing may precede
        ],
      },
      lines,
      [],
    );
    expect(items).toEqual([]);
    expect(rejected).toEqual({ title_not_grounded: 1, number_not_grounded: 2 });
  });

  it("a marker on its own line, the title on the next, is one item", () => {
    const lines = src([1, "IV."], [1, "Item IV text is the Budget hearing"]);
    const { items } = checkAgendaAiItems(
      { items: [item("IV", "Item IV text is the Budget hearing", [0, 1])] },
      lines,
      [],
    );
    expect(items.map((i) => i.title)).toEqual(["Item IV text is the Budget hearing"]);
  });

  it("a section must be its line's whole heading", () => {
    const lines = src(
      [1, "B. CONSENT AGENDA:"],
      [1, "1. Approve claims"],
      [1, "NEW BUSINESS ITEMS"],
    );
    const ok = checkAgendaAiItems(
      { items: [item("1", "Approve claims", [1], "CONSENT AGENDA", 0)] },
      lines,
      [],
    );
    expect(ok.items[0]!.section).toBe("CONSENT AGENDA");
    const cut = checkAgendaAiItems(
      { items: [item("1", "Approve claims", [1], "CONSENT", 0)] },
      lines,
      [],
    );
    expect(cut.rejected).toEqual({ section_not_grounded: 1 });
  });

  it("a title cut mid-phrase is refused; a time or page column may follow", () => {
    const lines = src(
      [1, "4. Approve rezoning request - denial recommended"],
      [1, "5. Approve plan B"],
      [1, "6. Budget hearing 7:30 PM"],
      [1, "7. Minutes ........ 12"],
      [1, "8. Public hearing. Staff report attached"],
    );
    const { items, rejected } = checkAgendaAiItems(
      {
        items: [
          item("4", "Approve rezoning request", [0]),
          item("5", "Approve plan", [1]),
          item("6", "Budget hearing", [2]),
          item("7", "Minutes", [3]),
          item("8", "Public hearing.", [4]),
        ],
      },
      lines,
      [],
    );
    expect(items.map((i) => i.number)).toEqual(["6", "7", "8"]);
    expect(rejected).toEqual({ title_cut: 2 });
  });

  it("a section's marker is a marker, never a word", () => {
    const lines = src(
      [1, "NON-CONSENT AGENDA"],
      [1, "1. Approve claims"],
      [1, "NOT NEW BUSINESS"],
      [1, "2. Approve budget"],
      [1, "Section 2 - Consent Agenda"],
      [1, "3. Approve minutes"],
      [1, "PART II: NEW BUSINESS"],
      [1, "4. Rezoning"],
    );
    const { items, rejected } = checkAgendaAiItems(
      {
        items: [
          item("1", "Approve claims", [1], "CONSENT AGENDA", 0),
          item("2", "Approve budget", [3], "NEW BUSINESS", 2),
          item("3", "Approve minutes", [5], "Consent Agenda", 4),
          item("4", "Rezoning", [7], "NEW BUSINESS", 6),
        ],
      },
      lines,
      [],
    );
    expect(items.map((i) => [i.number, i.section])).toEqual([
      ["3", "Consent Agenda"],
      ["4", "NEW BUSINESS"],
    ]);
    expect(rejected).toEqual({ section_not_grounded: 2 });
  });

  it("numbers are matched case-sensitively and stored without punctuation", () => {
    const lines = src(
      [1, "A. Approve claims"],
      [1, "(13) Approve budget"],
      [1, "Item #8 Rezoning"],
      [1, "Agenda Item No. 9: Hearing"],
    );
    const { items, rejected } = checkAgendaAiItems(
      {
        items: [
          item("a", "Approve claims", [0]),
          item("A", "Approve claims", [0]),
          item("(13)", "Approve budget", [1]),
          item("8", "Rezoning", [2]),
          item("9", "Hearing", [3]),
        ],
      },
      lines,
      [],
    );
    expect(items.map((i) => i.number)).toEqual(["A", "13", "8", "9"]);
    expect(rejected).toEqual({ number_not_grounded: 1 });
  });

  it("a title starting with its own number keeps it", () => {
    const lines = src([1, "5. 5 Year Capital Improvement Plan"], [1, "1. 1 Main St rezoning"]);
    const { items } = checkAgendaAiItems(
      {
        items: [
          item("5", "5 Year Capital Improvement Plan", [0]),
          item("1", "1. 1 Main St rezoning", [1]),
        ],
      },
      lines,
      [],
    );
    expect(items.map((i) => i.title)).toEqual([
      "5 Year Capital Improvement Plan",
      "1 Main St rezoning",
    ]);
  });

  it("two items citing the same printed line are one item", () => {
    const lines = src([1, "IV."], [1, "Budget hearing"]);
    const { items, rejected } = checkAgendaAiItems(
      { items: [item("IV", "Budget hearing", [0, 1]), item("", "Budget hearing", [1])] },
      lines,
      [],
    );
    expect(items).toHaveLength(1);
    expect(rejected).toEqual({ duplicate: 1 });
  });

  it("a number must be a whole token of the item's first line", () => {
    const lines = src([1, "13 Minutes of November"], [1, "1.3 Budget"]);
    const { items, rejected } = checkAgendaAiItems(
      { items: [item("3", "Minutes of November", [0]), item("1.3", "Budget", [1])] },
      lines,
      [],
    );
    expect(items.map((i) => i.number)).toEqual(["1.3"]);
    expect(rejected).toEqual({ number_not_grounded: 1 });
  });

  it("a title left starting with its own marker loses it; other titles are untouched", () => {
    const lines = src([1, "3. Adjourn"], [1, "(b) Approve claims"], [1, "4 4-H Club report"]);
    const { items } = checkAgendaAiItems(
      {
        items: [
          item("3", "3. Adjourn", [0]),
          item("b", "(b) Approve claims", [1]),
          item("4", "4-H Club report", [2]),
        ],
      },
      lines,
      [],
    );
    expect(items.map((i) => i.title)).toEqual(["Adjourn", "Approve claims", "4-H Club report"]);
  });

  it("an unnumbered item keeps a null number; a numbered line needs its number", () => {
    const lines = src([1, "• Pledge of Allegiance"], [1, "1. Call to Order"]);
    const { items, rejected } = checkAgendaAiItems(
      { items: [item("", "Pledge of Allegiance", [0]), item("", "Call to Order", [1])] },
      lines,
      [],
    );
    expect(items.map((i) => [i.number, i.title])).toEqual([[null, "Pledge of Allegiance"]]);
    expect(rejected).toEqual({ number_not_grounded: 1 });
  });

  it("an answer without a list keeps nothing", () => {
    expect(checkAgendaAiItems({}, LINES, []).items).toEqual([]);
    expect(checkAgendaAiItems({ items: "x" }, LINES, []).items).toEqual([]);
  });
});

describe("parseAgendaAiRequest", () => {
  it("accepts lines and rule items", () => {
    const r = parseAgendaAiRequest({
      lines: [{ page: 1, text: "1. A" }],
      rule_items: [{ number: "1", section: null, title: "A" }],
    });
    expect(r.lines).toEqual([{ page: 1, text: "1. A" }]);
    expect(r.ruleItems).toEqual([{ number: "1", section: null, title: "A" }]);
  });

  it("refuses missing, malformed and oversized input", () => {
    expect(() => parseAgendaAiRequest(null)).toThrow(/lines/);
    expect(() => parseAgendaAiRequest({ lines: [] })).toThrow(/lines/);
    expect(() => parseAgendaAiRequest({ lines: [{ page: 0, text: "x" }] })).toThrow(/page/);
    expect(() => parseAgendaAiRequest({ lines: [{ page: 1 }] })).toThrow(/text/);
    expect(() => parseAgendaAiRequest({ lines: [{ page: 1, text: "x".repeat(2001) }] })).toThrow(
      /text/,
    );
    let tooMany: unknown;
    try {
      parseAgendaAiRequest({ lines: Array.from({ length: 2001 }, () => ({ page: 1, text: "x" })) });
    } catch (err) {
      tooMany = err;
    }
    expect(tooMany).toMatchObject({ status: 413 });
    expect(() =>
      parseAgendaAiRequest({ lines: [{ page: 1, text: "x" }], rule_items: [{ title: 3 }] }),
    ).toThrow(/rule_items/);
  });
});

/** A model that answers from a script, recording what it was sent. */
function scriptedAi(answer: (user: string) => unknown) {
  const calls: { model: string; input: Record<string, unknown> }[] = [];
  return {
    calls,
    run(model: string, input: Record<string, unknown>) {
      calls.push({ model, input });
      const msgs = input.messages as { content: string }[];
      return Promise.resolve({
        response: answer(msgs[1]!.content),
        usage: { prompt_tokens: 3000, completion_tokens: 400 },
      });
    },
  };
}

const fixture = (name: string): PdfLine[] =>
  (
    JSON.parse(readFileSync(join(__dirname, "fixtures", "agenda-pdf", `${name}.json`), "utf8")) as {
      lines: PdfLine[];
    }
  ).lines;

describe("readAgendaWithAi + agendaAiPost on a real agenda's lines", () => {
  const pdfLines = fixture("planning-board-nc");
  const raw = pdfLines.map((l) => ({ page: l.page, text: lineText(l) }));
  const rule = parseAgendaPdfLines(pdfLines);
  const ruleItems = rule.items.map((i) => ({
    number: i.itemNumber,
    section: i.section,
    title: i.title,
  }));
  const ids = fitSourceLines(raw).lines;
  const lineOf = (prefix: string) => ids.find((l) => l.text.startsWith(prefix))!.id;

  // The model answers what a careful reader would: item 5 as printed, item 3 without the minutes
  // date (a description line), and one hallucinated item that is not on the agenda.
  const ai = scriptedAi(() => ({
    items: [
      item("1", "Call to Order.", [lineOf("1.")]),
      item("3", "Approval of Meeting Minutes.", [lineOf("3.")]),
      item("5", "Major Subdivision Sketch Plan: Williams Haven Multi-Phased Development.", [
        lineOf("5."),
      ]),
      item("11", "Closed session on litigation", [lineOf("1.")]),
    ],
  }));

  it("sends the numbered lines with the reader's model at temperature 0", async () => {
    const reading = await readAgendaWithAi(ai, raw, ruleItems);
    expect(ai.calls[0]!.model).toBe(AGENDA_AI_READER.model);
    const user = (ai.calls[0]!.input.messages as { content: string }[])[1]!.content;
    expect(user).toContain("[0|p1] NASH COUNTY PLANNING BOARD");
    expect(reading.reader).toBe(
      "ai:agenda-items/2026-12-06.2@@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    );
    expect(reading.costUsd).toBeLessThan(AGENDA_AI_MAX_CALL_USD);
    expect(reading.items.map((i) => i.number)).toEqual(["1", "3", "5"]);
    expect(reading.rejected).toEqual({ title_not_grounded: 1 });
    // The rule reader read items 1 and 5 the same: agreed. Item 3 differs (the rule reader may
    // keep a different title), so it is at most grounded.
    const five = reading.items.find((i) => i.number === "5")!;
    expect(five.evidence).toBe("agreed");
    expect(five.lines).toEqual([lineOf("5.")]);
  });

  it("becomes a post the api accepts, with provenance on every item", async () => {
    const reading = await readAgendaWithAi(ai, raw, ruleItems);
    const post = agendaAiPost({ pdf: { sha256: "a".repeat(64), bytes: 1234, pages: 34 } }, reading);
    const back = checkAgendaPdfPost(JSON.stringify(post));
    expect(back.parser).toBe(reading.reader);
    expect(back.items.every((i) => i.page === 1 && i.lines!.length >= 1 && i.evidence)).toBe(true);
    expect(back.items[0]!.id).toBe(`L${lineOf("1.")}`);
    expect(back.dropped).toBe(1);
    expect(back.ai).toMatchObject({ input_tokens: 3000, output_tokens: 400, pages_left_out: 0 });
    expect(agendaPdfPostToParsed(JSON.stringify(post)).items.map((i) => i.title)).toEqual(
      reading.items.map((i) => i.title),
    );
  });

  it("a reading with no items is an error answer, stored parse_failed", async () => {
    // No rule items: an empty answer is a real "no items" reading (a notice, minutes).
    const empty = await readAgendaWithAi(
      scriptedAi(() => ({ items: [] })),
      raw,
      [],
    );
    const post = agendaAiPost({ pdf: { sha256: "b".repeat(64), bytes: 1, pages: 1 } }, empty);
    expect(post.items).toEqual([]);
    expect(post.error).toBe("no items (ai reader)");
    expect(() => agendaPdfPostToParsed(JSON.stringify(post))).toThrow(/no items/);
  });

  it("an empty answer where the rule reader found items is ai_empty, with its cost", async () => {
    await expect(
      readAgendaWithAi(
        scriptedAi(() => ({ items: [] })),
        raw,
        ruleItems,
      ),
    ).rejects.toMatchObject({
      status: 502,
      message: expect.stringMatching(/^ai_empty/) as unknown,
      costUsd: expect.any(Number) as unknown,
    });
  });

  it("the model answers as plain text JSON (no response_format)", async () => {
    const text = scriptedAi(() =>
      JSON.stringify({ items: [item("1", "Call to Order.", [lineOf("1.")])] }),
    );
    const reading = await readAgendaWithAi(text, raw, ruleItems);
    expect(reading.items.map((i) => i.number)).toEqual(["1"]);
    expect(text.calls[0]!.input.response_format).toBeUndefined();
  });

  it("refuses an empty document without calling the model", async () => {
    const quiet = scriptedAi(() => ({ items: [] }));
    await expect(readAgendaWithAi(quiet, [{ page: 1, text: "  " }], [])).rejects.toMatchObject({
      status: 400,
    });
    expect(quiet.calls).toHaveLength(0);
  });
});

describe("checkAgendaPdfPost: the framework's fields", () => {
  const base = {
    format: "agendacenter-pdf-items/1",
    parser: "agenda-pdf/2026-12-05.2",
    pdf: { sha256: "c".repeat(64), bytes: 10, pages: 1 },
    items: [{ id: "1", number: "1", section: null, title: "A" }],
    dropped: 0,
    error: null,
  };
  const ai = { input_tokens: 1, output_tokens: 1, cost_usd: 0, pages_left_out: 0, rejected: {} };
  const aiItem = {
    ...base.items[0],
    page: 1,
    lines: [0],
    quote: "1. A",
    evidence: "grounded",
    confidence: 0.7,
  };

  it("a rule reading stays valid without them", () => {
    expect(() => checkAgendaPdfPost(JSON.stringify(base))).not.toThrow();
  });

  it("an AI reading must carry ai usage and per-item provenance", () => {
    const parser = "ai:agenda-items/1@m";
    expect(() =>
      checkAgendaPdfPost(JSON.stringify({ ...base, parser, items: [aiItem], ai })),
    ).not.toThrow();
    expect(() => checkAgendaPdfPost(JSON.stringify({ ...base, parser, items: [aiItem] }))).toThrow(
      AgendaInputError,
    );
    expect(() => checkAgendaPdfPost(JSON.stringify({ ...base, parser, ai }))).toThrow(
      /page, lines, quote, evidence and confidence/,
    );
    // ai usage, or item provenance, on a rule reading is a loader bug too
    expect(() => checkAgendaPdfPost(JSON.stringify({ ...base, ai }))).toThrow(AgendaInputError);
    expect(() => checkAgendaPdfPost(JSON.stringify({ ...base, items: [aiItem] }))).toThrow(
      /only an AI reading/,
    );
  });

  it("refuses malformed page, lines, evidence and confidence", () => {
    const parser = "ai:agenda-items/1@m";
    for (const bad of [
      { page: 0 },
      { lines: [] },
      { lines: [-1] },
      { lines: Array.from({ length: 41 }, (_, i) => i) },
      { evidence: "sure" },
      { confidence: 1.5 },
      { confidence: 0.99 }, // not the band's value
      { confidence: undefined },
      { quote: "" },
    ]) {
      expect(() =>
        checkAgendaPdfPost(JSON.stringify({ ...base, parser, ai, items: [{ ...aiItem, ...bad }] })),
      ).toThrow(AgendaInputError);
    }
  });
});
