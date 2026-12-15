import { describe, it, expect } from "vitest";
import {
  NAME_SCREEN_AI_MAX_TITLES,
  checkNameScreenAi,
  cutPublicFigureFlags,
  parseNameScreenAiRequest,
  readTitlesWithAi,
  titleLines,
} from "../name-screen-ai.js";
import { AiReaderError } from "../ai-reader.js";
import { nameKeys } from "../name-screen.js";
import type { NameScreenAiFlag } from "../name-screen-ai.js";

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

describe("cutPublicFigureFlags", () => {
  const t = [
    "Resolution honoring Mayor Zork Quillfeather", // 0 // pr-gate: allow
    "Staff report by Wombat Pellington on paving", // 1 // pr-gate: allow
    "Appeal of Wombat Pellington, 14 Elm Street", // 2 // pr-gate: allow
    "City Manager Zork Quillfeather presents the budget", // 3 // pr-gate: allow
    "Council Member Wombat Pellington report", // 4 // pr-gate: allow
    "Public Works Director Zork Quillfeather update", // 5 // pr-gate: allow
    "Approve variance for Zork Quillfeather and Wombat Pellington", // 6 // pr-gate: allow
    "Mayoral race: Zork Quillfeather", // 7 // pr-gate: allow
  ];
  const flag = (index: number, name: string) => ({
    index,
    name,
    quote: t[index] as string,
    evidence: "grounded" as const,
    confidence: 0.5,
  });
  const all = [
    flag(0, "Zork Quillfeather"), // pr-gate: allow
    flag(1, "Wombat Pellington"), // pr-gate: allow
    flag(2, "Wombat Pellington"), // pr-gate: allow
    flag(3, "Zork Quillfeather"), // pr-gate: allow
    flag(4, "Wombat Pellington"), // pr-gate: allow
    flag(5, "Zork Quillfeather"), // pr-gate: allow
    flag(6, "Zork Quillfeather"), // pr-gate: allow
    flag(6, "Wombat Pellington"), // pr-gate: allow
    flag(7, "Zork Quillfeather"), // pr-gate: allow
  ];

  it("cuts a name behind a role phrase, keeps a name with no role", () => {
    const { kept, cut } = cutPublicFigureFlags(all, t);
    expect(cut.map((c) => [c.index, c.why])).toEqual([
      [0, "role"],
      [1, "role"],
      [3, "role"],
      [4, "role"],
      [5, "role"],
    ]);
    expect(kept.map((f) => f.index)).toEqual([2, 6, 6, 7]);
  });

  it("cuts a name on the government's roster, whatever the title says", () => {
    const roster = new Set(["wombat pellington"]); // pr-gate: allow
    const officials = t.map(() => roster);
    const { kept, cut } = cutPublicFigureFlags(all, t, officials);
    expect(cut.filter((c) => c.why === "roster").map((c) => c.index)).toEqual([1, 2, 4, 6]); // roster wins over role
    expect(kept.map((f) => [f.index, f.name])).toEqual([
      [6, "Zork Quillfeather"], // pr-gate: allow
      [7, "Zork Quillfeather"], // pr-gate: allow
    ]);
  });

  it("does not cut a private person described by a private or ambiguous role", () => {
    const priv = [
      "Liquor license, Joe's Bar, manager Zed Quill", // 0 // pr-gate: allow
      "Rezoning 14 Elm; applicant representative Zed Quill", // 1 // pr-gate: allow
      "Public comment: presentation by Zed Quill on his property", // 2 // pr-gate: allow
      "Appeal of the Zoning Administrator, Zed Quill", // 3 // pr-gate: allow
      "Claim of Zed Quill vs. Officer Zed Quill", // 4 // pr-gate: allow
      "Officer Zed Quill and Claim of Zed Quill", // 5 // pr-gate: allow
    ];
    const f = priv.map((x, i) => ({ ...flag(0, "Zed Quill"), index: i, quote: x })); // pr-gate: allow
    expect(cutPublicFigureFlags(f, priv).cut).toEqual([]);
  });

  it("cuts through an honorific, a colon, a name at the end, and a Title Case office", () => {
    const x = [
      "Director Dr. Zed Quill", // pr-gate: allow
      "Mayor: Zed Quill", // pr-gate: allow
      "Zork Quillfeather and Mayor Zed Quill", // pr-gate: allow
    ]; // pr-gate: allow
    const f = [
      { ...flag(0, "Zed Quill"), index: 0 }, // pr-gate: allow
      { ...flag(0, "Zed Quill"), index: 1 }, // pr-gate: allow
      { ...flag(0, "Zed Quill"), index: 2 }, // pr-gate: allow
    ];
    expect(cutPublicFigureFlags(f, x).cut.map((c) => c.index)).toEqual([0, 1, 2]);
  });

  it("folds curly apostrophes and dashes on both the title and the roster side", () => {
    const x = ["Mayor Pat O’Brien-Quill proclamation", "Appeal of Pat O’Brien"]; // pr-gate: allow
    const f = [
      { ...flag(0, "Pat O'Brien-Quill"), index: 0 }, // pr-gate: allow
      { ...flag(0, "Pat O'Brien"), index: 1 }, // pr-gate: allow
    ];
    expect(cutPublicFigureFlags([f[0] as NameScreenAiFlag], x).cut).toHaveLength(1);
    const roster = [new Set<string>(), new Set(nameKeys("Pat O’Brien"))]; // pr-gate: allow
    expect(cutPublicFigureFlags([f[1] as NameScreenAiFlag], x, roster).cut[0]?.why).toBe("roster");
  });

  it("keeps the flag when the roster belongs to another title's government", () => {
    const x = ["Appeal of Wombat Pellington", "Appeal of Wombat Pellington"]; // pr-gate: allow
    const f = [
      { ...flag(0, "Wombat Pellington"), index: 0 }, // pr-gate: allow
      { ...flag(0, "Wombat Pellington"), index: 1 }, // pr-gate: allow
    ];
    const roster = [new Set(["wombat pellington"]), undefined]; // pr-gate: allow
    const r = cutPublicFigureFlags(f, x, roster);
    expect(r.cut.map((c) => c.index)).toEqual([0]);
    expect(r.kept.map((k) => k.index)).toEqual([1]);
  });

  it("matches a roster name by first and last name, ignoring a middle initial", () => {
    const officials = t.map(() => new Set(["zork quillfeather"])); // pr-gate: allow
    const f = [{ ...flag(2, "Zork Q. Quillfeather") }]; // pr-gate: allow
    expect(cutPublicFigureFlags(f, t, officials).cut).toHaveLength(1);
  });

  it("an empty or missing roster cuts nothing by roster", () => {
    expect(cutPublicFigureFlags([flag(2, "Wombat Pellington")], t, [new Set()]).kept).toHaveLength(
      1,
    ); // pr-gate: allow
    expect(cutPublicFigureFlags([flag(2, "Wombat Pellington")], t).kept).toHaveLength(1); // pr-gate: allow
  });
});

describe("readTitlesWithAi with a roster", () => {
  it("runs the rule screen with the roster too: a roster-only rule hit is not an ai_empty", async () => {
    const ti = ["Appeal of Zork Quillfeather, 14 Elm Street"]; // pr-gate: allow
    const ai = scripted({ names: [] });
    const r = await readTitlesWithAi(ai, ti, [new Set(["zork quillfeather"])]); // pr-gate: allow
    expect(r.ruleFlagged).toBe(0);
  });

  it("returns the cut flags apart from the kept ones, and counts them", async () => {
    const ti = ["Appeal of Zork Quillfeather, 14 Elm Street", "Staff report by Wombat Pellington"]; // pr-gate: allow
    const ai = scripted({
      names: [
        { name: "Zork Quillfeather", line: 0 }, // pr-gate: allow
        { name: "Wombat Pellington", line: 1 }, // pr-gate: allow
      ],
    });
    const r = await readTitlesWithAi(ai, ti, [new Set(["zork quillfeather"]), undefined]); // pr-gate: allow
    expect(r.flags).toHaveLength(0);
    expect(r.cut.map((c) => c.why)).toEqual(["roster", "role"]);
  });
});
