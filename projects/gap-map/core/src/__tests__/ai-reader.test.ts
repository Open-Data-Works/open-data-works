import { describe, expect, it } from "vitest";
import {
  AI_CONFIDENCE,
  AI_READER_MODELS,
  AiReaderError,
  AiSpendLedger,
  aiCostUsd,
  aiMaxCallUsd,
  aiReaderVersion,
  fitSourceLines,
  formatSourceLines,
  groundValue,
  groundingText,
  isAiEvidence,
  isAiReaderModel,
  isAiReaderVersion,
  runAiJson,
  extractJsonObject,
  withSchema,
  type AiEvidence,
  type AiSourceLine,
} from "../ai-reader.js";
import {
  AI_READER_GATE,
  drawAiCheckSample,
  scoreAiCheck,
  type AiVerdict,
} from "../ai-reader-check.js";

const MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast" as const;

const lines = (...texts: [number, string][]): AiSourceLine[] =>
  texts.map(([page, text], id) => ({ id, page, text }));

describe("prices and spend", () => {
  it("costs a call from the list price", () => {
    // 10k in at $0.293/M + 1k out at $2.253/M
    expect(aiCostUsd(MODEL, { prompt_tokens: 10_000, completion_tokens: 1_000 })).toBeCloseTo(
      0.00293 + 0.002253,
      9,
    );
  });

  it("the worst case is a full context in and max tokens out", () => {
    expect(aiMaxCallUsd(MODEL, 6000)).toBeCloseTo(
      (AI_READER_MODELS[MODEL].contextTokens * 0.293 + 6000 * 2.253) / 1e6,
      9,
    );
  });

  it("only listed Workers AI models are readers", () => {
    expect(isAiReaderModel(MODEL)).toBe(true);
    expect(isAiReaderModel("claude-opus")).toBe(false);
    expect(isAiReaderModel("toString")).toBe(false);
  });

  it("a ledger refuses the call that could cross the budget", () => {
    const l = new AiSpendLedger(0.05);
    expect(l.reserve(0.02)).toBe(true);
    l.settle(0.02, 0.01);
    expect(l.spentUsd).toBeCloseTo(0.01, 12);
    expect(l.reservedUsd).toBe(0);
    expect(l.calls).toBe(1);
    expect(l.reserve(0.04)).toBe(true);
    expect(l.reserve(0.001)).toBe(false); // 0.01 spent + 0.04 reserved
    l.settle(0.04, 0); // refused before any model call: nothing billed
    expect(l.reserve(0.04)).toBe(true);
    expect(() => new AiSpendLedger(-1)).toThrow(RangeError);
    expect(() => new AiSpendLedger(Number.NaN)).toThrow(RangeError);
    const held = l.reservedUsd;
    expect(() => l.settle(0.04, -0.01)).toThrow(RangeError);
    expect(l.reservedUsd).toBeCloseTo(held - 0.04, 12); // released, counted at the worst case
    expect(() => l.reserve(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });

  it("concurrent calls reserve before any settles: the budget holds", async () => {
    const worst = 0.0206;
    const l = new AiSpendLedger(0.05);
    let started = 0;
    await Promise.all(
      Array.from({ length: 6 }, async () => {
        if (!l.reserve(worst)) return;
        started++;
        await Promise.resolve();
        l.settle(worst, worst); // every call costs its worst case
      }),
    );
    expect(started).toBe(2);
    expect(l.spentUsd).toBeLessThanOrEqual(0.05);
  });
});

describe("versions", () => {
  it("records reader, prompt version and model", () => {
    const v = aiReaderVersion({
      reader: "agenda-items",
      promptVersion: "2026-12-06.1",
      model: MODEL,
    });
    expect(v).toBe("ai:agenda-items/2026-12-06.1@@cf/meta/llama-3.3-70b-instruct-fp8-fast");
    expect(isAiReaderVersion(v)).toBe(true);
    expect(isAiReaderVersion("agenda-pdf/2026-12-05.2")).toBe(false);
  });

  it("refuses a version string the post check would refuse", () => {
    expect(() =>
      aiReaderVersion({ reader: "x".repeat(80), promptVersion: "1", model: MODEL }),
    ).toThrow(RangeError);
  });
});

describe("source lines", () => {
  it("numbers lines in order, drops blanks and collapses whitespace", () => {
    const r = fitSourceLines([
      { page: 1, text: "  1.   Call  to order " },
      { page: 1, text: "   " },
      { page: 2, text: "2. Adjourn" },
    ]);
    expect(r.lines).toEqual([
      { id: 0, page: 1, text: "1. Call to order" },
      { id: 1, page: 2, text: "2. Adjourn" },
    ]);
    expect(r.pagesLeftOut).toBe(0);
    expect(formatSourceLines(r.lines)).toBe("[0|p1] 1. Call to order\n[1|p2] 2. Adjourn");
  });

  it("keeps whole pages only when the text is over the cap", () => {
    const page = (p: number) =>
      Array.from({ length: 10 }, (_, i) => ({
        page: p,
        text: `p${p} line ${i} ${"x".repeat(80)}`,
      }));
    const r = fitSourceLines([...page(1), ...page(2), ...page(3)], 2500); // ~1,120 a page
    expect(new Set(r.lines.map((l) => l.page))).toEqual(new Set([1, 2]));
    expect(r.lines).toHaveLength(20);
    expect(r.pagesLeftOut).toBe(1);
  });

  it("reads nothing when the first page alone is over the cap (never half a page)", () => {
    const r = fitSourceLines([{ page: 1, text: "y".repeat(400) }], 100);
    expect(r.lines).toEqual([]);
    expect(r.pagesLeftOut).toBe(1);
  });

  it("fitting fitted lines again changes nothing (the loader fits, then the api does)", () => {
    const page = (p: number) =>
      Array.from({ length: 30 }, (_, i) => ({ page: p, text: ` p${p}  l${i} ${"w ".repeat(60)}` }));
    const once = fitSourceLines([...page(1), ...page(2), ...page(3)], 12_000);
    expect(once.pagesLeftOut).toBeGreaterThan(0);
    const twice = fitSourceLines(once.lines, 12_000);
    expect(twice.lines).toEqual(once.lines);
    expect(twice.pagesLeftOut).toBe(0);
  });

  it("cuts a very long line", () => {
    const r = fitSourceLines([{ page: 1, text: "z".repeat(5000) }]);
    expect(r.lines[0]!.text).toHaveLength(500);
  });
});

describe("groundValue: the never-invent check", () => {
  const src = lines(
    [1, "AGENDA"],
    [1, "5. Major Subdivision Sketch Plan: Williams"],
    [1, "Haven Multi-Phased Development. 7:15 PM"],
    [2, "6. Approval of the “Smith–Jones” plat"],
    [2, "7. Café zoning"],
  );

  it("finds a title running over two lines and leaves out a time column", () => {
    expect(
      groundValue(
        src,
        [1, 2],
        "Major Subdivision Sketch Plan: Williams Haven Multi-Phased Development.",
      ),
    ).toMatchObject({
      page: 1,
      lines: [1, 2],
      before: "5. ",
      after: " 7:15 PM",
      quote: "5. Major Subdivision Sketch Plan: Williams Haven Multi-Phased Development. 7:15 PM",
    });
  });

  it("folds curly quotes and dashes, keeps case and words", () => {
    expect(groundValue(src, [3], 'Approval of the "Smith-Jones" plat')).toMatchObject({
      page: 2,
      lines: [3],
    });
    expect(groundValue(src, [3], 'approval of the "Smith-Jones" plat')).toBeNull();
    expect(groundValue(src, [3], 'Approval of the "Smith-Jonas" plat')).toBeNull();
  });

  it("normalises Unicode forms (a composed and a decomposed é match)", () => {
    expect(groundValue(src, [4], "Café zoning")).toMatchObject({ page: 2, lines: [4] });
  });

  it("rejects a value that is not in the cited lines, even if it is elsewhere", () => {
    expect(groundValue(src, [1], "Approval of the")).toBeNull();
    expect(groundValue(src, [1], "Preliminary plat for Williams Haven")).toBeNull();
  });

  it("rejects gaps, unknown ids, non-integers, empty values and empty citations", () => {
    expect(groundValue(src, [1, 3], "Williams")).toBeNull();
    expect(groundValue(src, [99], "x")).toBeNull();
    expect(groundValue(src, [-1], "x")).toBeNull();
    expect(groundValue(src, [1.5], "x")).toBeNull();
    expect(groundValue(src, [1], "   ")).toBeNull();
    expect(groundValue(src, [], "AGENDA")).toBeNull();
  });

  it("accepts lines cited out of order or repeated (sorted, de-duplicated)", () => {
    expect(groundValue(src, [2, 1, 2], "Williams Haven")).toMatchObject({ page: 1, lines: [1, 2] });
  });

  it("a title running onto the next page gives the first line's page", () => {
    expect(groundValue(src, [2, 3], "Development. 7:15 PM 6.")).toMatchObject({
      page: 1,
      lines: [2, 3],
    });
  });

  it("a match must sit on word boundaries: a cut word can reverse a value", () => {
    const neg = lines([1, "5. Disapprove the claims of the estate"], [1, "6. Approve budget"]);
    expect(groundValue(neg, [0], "approve the claims")).toBeNull();
    expect(groundValue(neg, [1], "ve bud")).toBeNull();
    expect(groundValue(neg, [1], "Approve budget")).toMatchObject({ before: "6. " });
    // A value starting or ending with punctuation needs no boundary there.
    expect(groundValue(neg, [0], "5. Disapprove")).toMatchObject({ before: "" });
  });

  it("a match must start on the first cited line and end on the last", () => {
    // Cites two lines but the value is all on the second: over-cited.
    expect(groundValue(src, [0, 1], "Major Subdivision")).toBeNull();
    // Cites two lines but the value is all on the first.
    expect(groundValue(src, [1, 2], "Major Subdivision")).toBeNull();
  });

  it("accept sees the text around each word-bounded match and may refuse it", () => {
    const twice = lines([1, "3. Minutes 4. Minutes"]);
    const at4 = groundValue(twice, [0], "Minutes", (before) => before.trim() === "3. Minutes 4.");
    expect(at4).toMatchObject({ before: "3. Minutes 4. ", after: "" });
    expect(groundValue(twice, [0], "Minutes", () => false)).toBeNull();
  });

  it("groundingText collapses whitespace and folds ellipses", () => {
    expect(groundingText("  a  b… ")).toBe("a b...");
  });
});

describe("confidence bands", () => {
  it("agreed is above grounded; bands are recognised", () => {
    expect(AI_CONFIDENCE.agreed).toBeGreaterThan(AI_CONFIDENCE.grounded);
    expect(isAiEvidence("agreed")).toBe(true);
    expect(isAiEvidence("model_says_sure")).toBe(false);
  });
});

describe("runAiJson", () => {
  const ai = (out: unknown, onRun?: (m: string, i: Record<string, unknown>) => void) => ({
    run: (m: string, i: Record<string, unknown>) => {
      onRun?.(m, i);
      return Promise.resolve(out);
    },
  });

  it("puts the schema in the system prompt (no response_format), temperature 0, costs usage", async () => {
    let seen: Record<string, unknown> = {};
    const r = await runAiJson(
      ai(
        { response: { items: [] }, usage: { prompt_tokens: 1000, completion_tokens: 100 } },
        (_m, i) => {
          seen = i;
        },
      ),
      MODEL,
      "sys",
      "user",
      { type: "object" },
      500,
    );
    expect(seen.temperature).toBe(0);
    expect(seen.max_tokens).toBe(500);
    // Workers AI's json_schema mode answered {"items": []} for every agenda: never sent.
    expect(seen.response_format).toBeUndefined();
    const msgs = seen.messages as { role: string; content: string }[];
    expect(msgs[0]!.content).toBe(withSchema("sys", { type: "object" }));
    expect(msgs[0]!.content).toContain('{"type":"object"}');
    expect(msgs[1]).toEqual({ role: "user", content: "user" });
    expect(r.json).toEqual({ items: [] });
    expect(r.costUsd).toBeCloseTo(
      aiCostUsd(MODEL, { prompt_tokens: 1000, completion_tokens: 100 }),
      12,
    );
  });

  it("parses a JSON text answer, also inside a code fence or a sentence", async () => {
    for (const text of [
      '{"items":[1]}',
      '```json\n{"items":[1]}\n```',
      'Here is the answer: {"items":[1]} Hope it helps.',
    ]) {
      const r = await runAiJson(ai({ response: text }), MODEL, "s", "u", {}, 10);
      expect(r.json).toEqual({ items: [1] });
    }
  });

  it("extractJsonObject finds only an object", () => {
    expect(extractJsonObject("[1,2]")).toBeNull();
    expect(extractJsonObject("no json")).toBeNull();
    expect(extractJsonObject('x {"a": {"b": 1}} y')).toEqual({ a: { b: 1 } });
    expect(extractJsonObject("{broken")).toBeNull();
  });

  it("counts unreported usage at the worst case, never zero", async () => {
    const r = await runAiJson(ai({ response: {} }), MODEL, "s", "u", {}, 100);
    expect(r.usage).toEqual({ prompt_tokens: 24_000, completion_tokens: 100 });
    expect(r.costUsd).toBeCloseTo(aiMaxCallUsd(MODEL, 100), 12);
  });

  it("a model error, a non-JSON answer and no answer are 502s", async () => {
    const failing = { run: () => Promise.reject(new Error("JSON Mode couldn't be met")) };
    await expect(runAiJson(failing, MODEL, "s", "u", {}, 10)).rejects.toMatchObject({
      status: 502,
    });
    await expect(runAiJson(ai({ response: "nope" }), MODEL, "s", "u", {}, 10)).rejects.toThrow(
      AiReaderError,
    );
    // The model ran: the error carries what the call cost.
    await expect(
      runAiJson(
        ai({ response: "nope", usage: { prompt_tokens: 1000, completion_tokens: 10 } }),
        MODEL,
        "s",
        "u",
        {},
        10,
      ),
    ).rejects.toMatchObject({
      costUsd: aiCostUsd(MODEL, { prompt_tokens: 1000, completion_tokens: 10 }),
    });
    await expect(runAiJson(ai(null), MODEL, "s", "u", {}, 10)).rejects.toThrow(/no JSON/);
  });
});

const band = (grounded: boolean): AiEvidence => (grounded ? "grounded" : "agreed");
const verdict = (ok: boolean): AiVerdict => (ok ? "correct" : "wrong");

describe("hand check", () => {
  const values = Array.from({ length: 200 }, (_, i) => ({
    key: `m${i}`,
    evidence: band(i % 4 === 0),
  }));

  it("draws the same sample for the same seed whatever the input order", () => {
    const a = drawAiCheckSample(values, 60, 7, (v) => v.key);
    const b = drawAiCheckSample(values.slice().reverse(), 60, 7, (v) => v.key);
    expect(a.map((r) => r.value.key)).toEqual(b.map((r) => r.value.key));
    expect(a).toHaveLength(60);
    expect(a[0]!.n).toBe(1);
    expect(new Set(a.map((r) => r.value.key)).size).toBe(60);
    expect(drawAiCheckSample(values, 60, 8, (v) => v.key).map((r) => r.value.key)).not.toEqual(
      a.map((r) => r.value.key),
    );
  });

  it("scores per band and overall, leaving unreadable out", () => {
    const v = [
      ...Array.from({ length: 60 }, () => ({
        evidence: "agreed" as const,
        verdict: "correct" as const,
      })),
      ...Array.from({ length: 30 }, (_, i) => ({
        evidence: "grounded" as const,
        verdict: verdict(i < 24),
      })),
      { evidence: "grounded" as const, verdict: "unreadable" as const },
    ];
    const s = scoreAiCheck(v);
    const agreed = s.find((b) => b.evidence === "agreed")!;
    const grounded = s.find((b) => b.evidence === "grounded")!;
    const all = s.find((b) => b.evidence === "all")!;
    expect(agreed).toMatchObject({ judged: 60, correct: 60, pct: 100, passes: true });
    expect(grounded).toMatchObject({ judged: 30, correct: 24, pct: 80, passes: false });
    expect(all).toMatchObject({ judged: 90, correct: 84 });
    expect(all.wilson).not.toBeNull();
    expect(all.passes).toBe(false); // 93.3% < 95%
  });

  it("a band below the minimum judged never passes, however accurate", () => {
    const v = Array.from({ length: AI_READER_GATE.minJudged - 1 }, () => ({
      evidence: "agreed" as const,
      verdict: "correct" as const,
    }));
    expect(scoreAiCheck(v).find((b) => b.evidence === "agreed")!.passes).toBe(false);
  });

  it("exactly at the bar passes", () => {
    const v = Array.from({ length: 100 }, (_, i) => ({
      evidence: "agreed" as const,
      verdict: verdict(i < 95),
    }));
    expect(scoreAiCheck(v).find((b) => b.evidence === "agreed")!.passes).toBe(true);
  });

  it("no rows: no percentage, no interval, not passing", () => {
    expect(scoreAiCheck([]).find((b) => b.evidence === "all")).toMatchObject({
      judged: 0,
      pct: null,
      wilson: null,
      passes: false,
    });
  });
});
