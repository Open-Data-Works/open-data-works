// The label rule as a test (scripts/lib/topic-labels.mjs), on invented titles and the committed rows.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

/** What the script's own modules give back is checked by these tests, not by the compiler. */
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
const HOME = resolve(__dirname, "../../../../../docs/research/trackers");
const LABELS = resolve(__dirname, "../../../scripts/lib/topic-labels.mjs");
const labels: any = await import(pathToFileURL(LABELS).href);
const read = (path: string): any => JSON.parse(readFileSync(join(HOME, path), "utf8"));
const TOPICS: { id: string; rules?: string }[] = read("topics.json").topics;
const problems = (topic: string, row: object, ...titles: string[]): string[] =>
  labels.labelProblems(topic, { id: "x-1", detail: {}, ...row }, titles);

describe("every label is named in the record", () => {
  it("finds a guessed kind, and takes a named one", () => {
    const row = { category: "policy" };
    expect(problems("government-ai", row, "State of AI in Example County")).toHaveLength(1);
    expect(problems("government-ai", row, "Artificial Intelligence Use Policy")).toEqual([]);
    // One of the item's titles is enough.
    expect(problems("government-ai", row, "State of AI", "AI Use Policy")).toEqual([]);
  });
  it("does not take a technology from a company's name", () => {
    const row = { category: "project", detail: { technology: "Solar" } };
    expect(problems("energy-siting", row, "Road Use Agreement with Sample Solar, LLC")).toHaveLength(1); // prettier-ignore
    expect(problems("energy-siting", row, "Road Use Agreement for a solar farm")).toEqual([]);
  });
  it("lets a label pass that itself says nothing is named", () => {
    expect(problems("government-ai", { category: "not_named" }, "AI")).toEqual([]);
  });
  it("asks the heading or the motion for a kind that was read there", () => {
    const row = { category: "position", label_from: "heading", label_words: "RESOLUTIONS" };
    expect(problems("immigration-enforcement", row, "Immigration enforcement")).toEqual([]);
    expect(problems("immigration-enforcement", { ...row, label_words: "OLD BUSINESS" }, "Resolution on ICE")).toHaveLength(1); // prettier-ignore
    expect(problems("immigration-enforcement", { ...row, label_from: "title" }, "Immigration enforcement")).toHaveLength(1); // prettier-ignore
  });
  it("throws on a topic, kind or technology it has no words for", () => {
    expect(() => problems("other", { category: "policy" }, "AI")).toThrow(/no label words/);
    expect(() => problems("government-ai", { category: "new_kind" }, "AI")).toThrow(/new_kind/);
    expect(() =>
      problems(
        "energy-siting",
        { category: "project", detail: { technology: "Tidal" } },
        "project",
      ),
    ).toThrow(/Tidal/);
  });
  it.each(TOPICS.map((t) => t.id))("has words for every kind of %s", (id) => {
    const kinds = Object.keys(read(`${id}/meta.json`).categories).sort();
    expect(Object.keys(labels.LABEL_WORDS[id].category).sort()).toEqual(kinds);
  });
  // The committed file has the quote, not the title: a cut one may have lost the word, so `build`
  // asks the same of the whole titles.
  it.each(TOPICS.filter((t) => t.rules).map((t) => t.id))(
    "holds for the committed rows of %s",
    (id) => {
      type Row = { id: string; status: string; quote: string | null };
      const rows: Row[] = read(`${id}/rows.json`).rows;
      const whole = rows.filter((r) => r.status === "shown" && r.quote && !r.quote.includes("..."));
      const guessed = whole.filter((r) => labels.labelProblems(id, r, [r.quote]).length > 0);
      expect(guessed.map((r) => r.id)).toEqual([]);
    },
  );
});
