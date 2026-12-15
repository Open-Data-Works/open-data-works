import { describe, it, expect } from "vitest";
import {
  NAME_SCREEN_AI_MAX_TITLES,
  checkNameScreenAi,
  parseNameScreenAiRequest,
  readTitlesWithAi,
  titleLines,
} from "../name-screen-ai.js";
import { AiReaderError } from "../ai-reader.js";

// Synthetic titles only (the PR gate scans test files for real-looking names).
const titles = [
  "Appeal of Zork Quillfeather, 14 Elm Street", // 0 // pr-gate: allow
  "Approve contract with Acme Paving LLC", // 1
  "In memory of Wombat Pellington", // 2 // pr-gate: allow
  "Disapprove the budget", // 3
];
const lines = titleLines(titles);
const scripted = (response: unknown, usage = { prompt_tokens: 1000, completion_tokens: 40 }) => ({
  run: async () => ({ response, usage }),
});

describe("checkNameScreenAi", () => {
  it("keeps grounded names, bands them by rule agreement, drops the rest and counts why", () => {
    const { flags, rejected } = checkNameScreenAi(
      {
        names: [
          { name: "Zork Quillfeather", line: 0 }, // pr-gate: allow
          { name: "Wombat Pellington", line: 2 }, // pr-gate: allow
          { name: "Invented Person", line: 1 }, // not printed there
          { name: "Wombat Pellington", line: 2 }, // duplicate // pr-gate: allow
          { name: "prove", line: 3 }, // cut word of "Disapprove"
          { name: "Zork Quillfeather", line: 99 }, // no such line // pr-gate: allow
          { name: "ab", line: 0 }, // too short
          { name: "X", line: "0" }, // malformed
          "nope",
        ],
      },
      lines,
      new Map([[0, "Appeal of [name withheld], 14 Elm Street"]]),
    );
    expect(flags.map((f) => [f.index, f.name, f.evidence])).toEqual([
      [0, "Zork Quillfeather", "agreed"], // pr-gate: allow
      [2, "Wombat Pellington", "grounded"], // pr-gate: allow
    ]);
    expect(flags[0]!.quote).toBe(titles[0]);
    expect(rejected).toEqual({
      name_not_grounded: 3,
      duplicate: 1,
      name_too_short: 1,
      malformed: 2,
    });
  });

  it("agreed needs the rule screen to have masked this name, not another in the title", () => {
    const l = titleLines(["Appeal of Zork Quillfeather re Wombat Pellington"]); // pr-gate: allow
    const masked = new Map([[0, "Appeal of [name withheld] re Wombat Pellington"]]); // pr-gate: allow
    const { flags } = checkNameScreenAi(
      {
        names: [
          { name: "Zork Quillfeather", line: 0 }, // pr-gate: allow
          { name: "Wombat Pellington", line: 0 }, // pr-gate: allow
        ],
      },
      l,
      masked,
    );
    expect(flags.map((f) => [f.name, f.evidence])).toEqual([
      ["Zork Quillfeather", "agreed"], // pr-gate: allow
      ["Wombat Pellington", "grounded"], // pr-gate: allow
    ]);
  });

  it("folds quotes and whitespace but keeps case", () => {
    const l = titleLines(["Petition of  Mary O’Quux"]); // pr-gate: allow
    expect(
      checkNameScreenAi({ names: [{ name: "Mary O'Quux", line: 0 }] }, l, new Map()).flags, // pr-gate: allow
    ).toHaveLength(1);
    expect(
      checkNameScreenAi({ names: [{ name: "mary o'quux", line: 0 }] }, l, new Map()).flags, // pr-gate: allow
    ).toHaveLength(0);
  });

  it("treats a missing or non-array names field as an empty answer", () => {
    expect(checkNameScreenAi({}, lines, new Map()).flags).toEqual([]);
    expect(checkNameScreenAi({ names: "x" }, lines, new Map()).flags).toEqual([]);
  });
});

describe("readTitlesWithAi", () => {
  it("returns the reading with its cost and version", async () => {
    const r = await readTitlesWithAi(
      scripted({ names: [{ name: "Wombat Pellington", line: 2 }] }), // pr-gate: allow
      titles,
    );
    expect(r.reader).toMatch(/^ai:name-screen\/.+@@cf\//);
    expect(r.flags).toHaveLength(1);
    expect(r.costUsd).toBeCloseTo((1000 * 0.293 + 40 * 2.253) / 1e6, 9);
  });

  it("errors with its cost on an empty answer where the rule screen found names (ai_empty)", async () => {
    const err = await readTitlesWithAi(scripted({ names: [] }), [
      "Appeal of John Q. Smith, variance", // pr-gate: allow
    ]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiReaderError);
    expect((err as AiReaderError).message).toMatch(/^ai_empty/);
    expect((err as AiReaderError).costUsd).toBeGreaterThan(0);
  });

  it("accepts an empty answer where the rule screen found nothing", async () => {
    const r = await readTitlesWithAi(scripted({ names: [] }), ["Approve the budget"]);
    expect(r.flags).toEqual([]);
  });

  it("errors with its cost when the answer holds no JSON", async () => {
    const err = await readTitlesWithAi(scripted("no json here"), titles).catch((e: unknown) => e);
    expect((err as AiReaderError).status).toBe(502);
    expect((err as AiReaderError).costUsd).toBeGreaterThan(0);
  });
});

describe("parseNameScreenAiRequest", () => {
  it("accepts a batch and refuses bad bodies", () => {
    expect(parseNameScreenAiRequest({ titles: ["a title"] }).titles).toEqual(["a title"]);
    for (const body of [
      null,
      {},
      { titles: [] },
      { titles: [1] },
      { titles: [" "] },
      { titles: ["x".repeat(301)] },
    ]) {
      expect(() => parseNameScreenAiRequest(body)).toThrow(AiReaderError);
    }
    const big = Array.from({ length: NAME_SCREEN_AI_MAX_TITLES + 1 }, () => "t");
    expect(() => parseNameScreenAiRequest({ titles: big })).toThrow(/1-25/);
  });
});

describe("scoreNameScreenPilot", () => {
  it("counts TP/FP/FN per screen, leaves unreadable rows out, bands the AI", async () => {
    const { scoreNameScreenPilot } = await import("../name-screen-ai.js");
    const rows = [
      { private: true, rule: true, ai: "agreed" as const },
      { private: true, rule: false, ai: "grounded" as const },
      { private: true, rule: false, ai: null },
      { private: false, rule: true, ai: null },
      { private: false, rule: false, ai: "grounded" as const },
      { private: false, rule: false, ai: null },
      { private: null, rule: true, ai: "agreed" as const },
    ];
    const s = scoreNameScreenPilot(rows);
    expect(s).toMatchObject({ judged: 6, unreadable: 1, judgedPrivate: 3 });
    expect(s.rule).toMatchObject({ tp: 1, fp: 1, fn: 2, recallPct: 33.3, precisionPct: 50 });
    expect(s.ai).toMatchObject({ tp: 2, fp: 1, fn: 1, recallPct: 66.7, precisionPct: 66.7 });
    expect(s.either).toMatchObject({ tp: 2, fp: 2, fn: 1 });
    expect(s.aiAgreed).toMatchObject({ tp: 1, fp: 0, fn: 2, precisionPct: 100 });
    expect(s.aiGrounded).toMatchObject({ tp: 1, fp: 1, fn: 2, precisionPct: 50 });
    expect(s.ai.recallWilson).not.toBeNull();
  });

  it("gives null rates on an empty denominator", async () => {
    const { nameScreenRates } = await import("../name-screen-ai.js");
    const r = nameScreenRates([{ private: false, rule: false, ai: null }], () => false);
    expect(r).toMatchObject({ tp: 0, recallPct: null, precisionPct: null, recallWilson: null });
  });
});
