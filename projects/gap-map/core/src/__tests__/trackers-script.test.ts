// scripts/lib/trackers.mjs: the rules behind docs/research/trackers. Pure functions and committed
// files only; no network and no database. Names below are invented.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

const LIB = resolve(__dirname, "../../../scripts/lib/trackers.mjs");
const HOME = resolve(__dirname, "../../../../../docs/research/trackers");
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
let t: any;
beforeAll(async () => {
  t = await import(pathToFileURL(LIB).href);
});

const topic = {
  id: "demo",
  prefix: "dm",
  title: "Demo",
  definition: "Demo",
  categories: { adopted: "Rule adopted", open: "Rule on the agenda" },
  undecided: { adopted: "open" },
  facets: {},
  limits: [],
};
const item = (over: Record<string, unknown> = {}) => ({
  item_id: "1",
  government_id: "7",
  platform: "legistar",
  matter_file: "26-1",
  title: "An ordinance on data centers",
  action: "",
  outcome: "",
  snapshot_id: "9",
  government: { name: "CITY OF EXAMPLE", state: "OH", population: "10" },
  meeting: { meeting_date: "2026-05-01", body: "Council", detail_url: "https://example.gov/1" },
  ...over,
});
function build(kept: any[], { topic: t2 = topic, ...over }: Record<string, any> = {}) {
  const body = kept.map((i) => ({ EventItemTitle: i.title }));
  return t.buildRows(t2, {
    kept,
    judgements: new Map(kept.map((i) => [Number(i.item_id), { category: "adopted" }])),
    previous: [],
    stored: () => ({
      source_url: "https://example.gov/api",
      sha256: "x",
      text: t.answerText(JSON.stringify(body)),
      votes: [],
    }),
    asOf: "2026-12-23",
    ...over,
  });
}

describe("matterOutcome", () => {
  it.each([
    ["passed", "Approved", "passed"],
    ["passed", "Tabled", "other"],
    ["passed", "Denied", "failed"],
    ["passed", "Adv and Do Pass", "other"],
    ["passed", "Recommended for approval", "other"],
    ["passed", "approved for filing", "other"],
    ["failed", "Approve", "failed"],
    ["other", "Approve", null],
    ["", "Approved", null],
  ])("%s with %s is %s", (mark, action, want) => {
    expect(t.matterOutcome(mark, action)).toBe(want);
  });
});

describe("the vote that decided", () => {
  const answer = (votes: unknown[]) =>
    t.votesOf(JSON.stringify({ items: [{ agendaObjectItemName: "Data <b>center</b> rules", minutesItemVotes: votes }] })); // prettier-ignore
  const vote = (motionName: string, passFail: number, yes = 0, no = 0) => ({ motionName, passFail, yesVotes: Array(yes).fill("x"), noVotes: Array(no).fill("x") }); // prettier-ignore

  it("takes the adoption, not the amendment that came after it", () => {
    const v = answer([vote("adopt", 1, 4, 3), vote("Amendment 1", 0, 3, 4)]);
    expect(t.decidingVote(v, "Data center rules")).toEqual({ name: "adopt", result: "passed" });
  });
  it("calls a motion voted down failed, and one nobody voted on unknown", () => {
    expect(t.decidingVote(answer([vote("Approve", 0, 3, 4)]), "Data center rules").result).toBe("failed"); // prettier-ignore
    expect(t.decidingVote(answer([vote("Approve", 0)]), "Data center rules")).toBeNull();
    expect(t.decidingVote(answer([vote("Approve", -1)]), "Data center rules")).toBeNull();
  });
  it("falls back to a motion to put the item off that passed", () => {
    const v = answer([
      vote("Table this topic until we learn more", 1, 4, 1),
      vote("Bring it back", 0),
    ]);
    expect(t.decidingVote(v, "Data center rules").name).toMatch(/^Table/);
  });
  it("ignores another item's votes and a file that is not JSON", () => {
    expect(t.decidingVote(answer([vote("Approve", 1, 5)]), "Fire truck purchase")).toBeNull();
    expect(t.votesOf("%PDF-1.7")).toEqual([]);
  });
});

describe("names", () => {
  it("masks a litigant and a firm's presenter, and keeps governments and companies", () => {
    expect(t.maskPeople("Jane Example v. City of Sampleton")).toBe(
      "[name withheld] v. City of Sampleton",
    );
    expect(t.maskPeople("Sample County v. Purdue Pharma LP")).toBe("Sample County v. Purdue Pharma LP"); // prettier-ignore
    expect(t.maskPeople("Bond issue Presented by: Jane Example, Firm")).toContain("Presented by: [name withheld]"); // prettier-ignore
    expect(t.maskPeople("Update (Presenter: City Attorney)")).toContain("City Attorney");
  });
});

describe("quotes and amounts", () => {
  it("cuts a long title to the limit around the words searched for, exact but for the cut", () => {
    const title = `${"Consent item about roads and other matters. ".repeat(12)}A rule on data centers is adopted.`;
    const q = t.focusQuote(title, [/data center/i]);
    expect(q.length).toBeLessThanOrEqual(t.QUOTE_MAX);
    expect(q).toMatch(/data center/);
    expect(t.quoteInText(q, t.wordsOf(title))).toBe(true);
    expect(t.quoteInText("A rule on data centres", t.wordsOf(title))).toBe(false);
  });
  it("leaves out an amount taken from another named fund", () => {
    const s = "$5M from Capital Projects Fund and $2M from Opioid Settlement Fund";
    expect(t.dollarAmounts(t.ownFundText(s, "opioid"))).toEqual([2_000_000]);
    expect(t.dollarAmounts(t.ownFundText("$5M from Capital Projects Fund", "opioid"))).toEqual([5_000_000]); // prettier-ignore
  });
  it("sees two terms", () => {
    expect(t.manyTerms("for five years and then ten years")).toBe(true);
    expect(t.manyTerms("a 15-year exemption")).toBe(false);
  });
});

describe("buildRows", () => {
  it("makes one row of a matter's motions and reports the one that settled it", () => {
    const kept = [
      item({ item_id: "1", action: "Passed", outcome: "passed" }),
      item({ item_id: "2", action: "Suspension of the three readings", outcome: "passed" }),
    ];
    const { rows } = build(kept);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ outcome: "passed", outcome_text: "Passed", category: "adopted", item_ids: [1, 2], status: "shown" }); // prettier-ignore
  });
  it("shows a deferral over the step before it, and never as adopted", () => {
    const kept = [
      item({ item_id: "1", action: "Taken off table", outcome: "passed" }),
      item({ item_id: "2", action: "Withdrawn" }),
    ];
    expect(build(kept).rows[0]).toMatchObject({ outcome: null, outcome_text: "Withdrawn", category: "open" }); // prettier-ignore
  });
  it("keeps both words when one motion passed and another was denied", () => {
    const kept = [
      item({ item_id: "1", action: "approved", outcome: "passed" }),
      item({ item_id: "2", action: "motion failed", outcome: "failed" }),
    ];
    expect(build(kept).rows[0]).toMatchObject({ outcome: "other", outcome_text: "approved; motion failed" }); // prettier-ignore
  });
  it("keeps ids on a second run, also when the items were read again under new ids", () => {
    const first = build([item(), item({ item_id: "5", matter_file: "26-2", title: "Rule two" })]);
    const again = build([item(), item({ item_id: "5", matter_file: "26-2", title: "Rule two" })], { previous: first.rows, lastId: first.lastId }); // prettier-ignore
    expect(again.rows).toEqual(first.rows);
    const reread = build([item({ item_id: "801" })], {
      previous: first.rows,
      lastId: first.lastId,
    });
    expect(reread.rows.map((r: any) => r.id)).toContain("dm-0001");
  });
  it("says so when the motion shown failed, and shows no bare motion as a decision", () => {
    const lost = build([item({ action: "tabled", outcome: "failed" })]).rows[0];
    expect(lost).toMatchObject({ outcome: "other", outcome_text: "tabled; motion failed" });
    const unvoted = build([item({ action: "Adopt", outcome: "other" })]).rows[0];
    expect(unvoted).toMatchObject({ outcome: null, outcome_text: null, category: "open" });
    expect(build([item({ action: "None", outcome: "passed" })]).rows[0].outcome_text).toBeNull();
  });
  it("does not call a first reading an adoption", () => {
    const read = (title: string) => build([item({ title, action: "Approve", outcome: "passed" })]).rows[0]; // prettier-ignore
    const first = read("Ordinance on data centers - First Reading");
    expect(first).toMatchObject({ outcome: "other", outcome_text: "Approve (first reading)", category: "open" }); // prettier-ignore
    expect(read("Ordinance on data centers, first and final reading").outcome).toBe("passed");
  });
  it("takes a result read by hand from the running text", () => {
    const read = { ...topic, read_outcomes: { "dm-0001": { outcome: "passed", outcome_text: "Motion carried", category: "adopted" } } }; // prettier-ignore
    const old = { ...build([item()]).rows[0], item_ids: [], category: "open", status: "shown" };
    const { rows } = build([], { previous: [old], topic: read });
    expect(rows[0]).toMatchObject({ outcome: "passed", category: "adopted", title: "Rule adopted" }); // prettier-ignore
  });
  it("reads no facet from the words a topic ignores", () => {
    const facets = {
      settlement: { label: "Settlement", values: [{ value: "Acme", pattern: "acme" }] },
    };
    const title = "Rules (excluding Acme) on data centers in the city";
    const facet = (over: object) => build([item({ title })], { topic: { ...topic, facets, ...over } }).rows[0].detail; // prettier-ignore
    expect(facet({})).toEqual({ settlement: "Acme" });
    expect(facet({ facets_ignore: "\\(excluding [^)]*\\)" })).toEqual({});
  });
  it("holds a row whose quote is not in the stored record, without its quote", () => {
    const { rows } = build([item()], { stored: () => ({ text: "something else", votes: [] }) });
    expect(rows[0].status).toBe("held");
    expect(rows[0].quote).toBeNull();
  });
});

describe("the hand check", () => {
  const verdicts = (right: number, why = "") => new Map(Array.from({ length: 60 }, (_, i) => [`dm-${i}`, { ok: i < right, why }])); // prettier-ignore
  const block = (right: number, why = "") => t.accuracyOf(verdicts(right, why), { seed: 1, on: "2026-12-23", pool: 100, interval: { low: 1, high: 2 } }); // prettier-ignore
  it("passes at 95% and counts private names", () => {
    expect(block(57).passed).toBe(true);
    expect(block(56).passed).toBe(false);
    expect(block(59, "private_name a resident").private_names_found).toBe(1);
  });
  it("holds only for the exact file that was checked", () => {
    const sha = createHash("sha256").update("rows").digest("hex");
    const checks = { accuracy: { ...block(60), data_sha256: sha } };
    expect(t.isPublishable(t.checkBlock(checks, "rows"))).toBe(true);
    expect(t.checkBlock(checks, "rows changed")).toBeNull();
    expect(t.isPublishable(null)).toBe(false);
  });
});

describe("the committed files", () => {
  const { topics } = JSON.parse(readFileSync(join(HOME, "topics.json"), "utf8"));
  it.each<string>(topics.map((x: any) => String(x.id)))(
    "%s is complete and consistent",
    (id: string) => {
      const x = topics.find((y: any) => y.id === id);
      const text = readFileSync(join(HOME, id, "rows.json"), "utf8");
      const meta = JSON.parse(readFileSync(join(HOME, id, "meta.json"), "utf8"));
      const { rows, format } = JSON.parse(text);
      expect(format).toBe(t.ROWS_FORMAT);
      expect(existsSync(join(HOME, id, "checks.json"))).toBe(true);
      expect(rows.flatMap((r: any) => t.rowProblems(r, x))).toEqual([]);
      expect(new Set(rows.map((r: any) => r.id)).size).toBe(rows.length);
      for (const r of rows) expect(["passed", "failed", "other", null]).toContain(r.outcome);
      for (const k of Object.values(x.undecided ?? {})) expect(Object.keys(x.categories)).toContain(k); // prettier-ignore
      for (const r of rows.filter((q: any) => q.status !== "shown")) expect(r.quote).toBeNull();
      const checked = t.checkBlock(JSON.parse(readFileSync(join(HOME, id, "checks.json"), "utf8")), text); // prettier-ignore
      expect(meta.publishable).toBe(t.isPublishable(checked));
    },
  );
});
