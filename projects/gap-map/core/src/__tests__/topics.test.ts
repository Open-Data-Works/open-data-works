import { describe, expect, it, vi } from "vitest";
import {
  TOPICS,
  TOPIC_MIN_SAMPLE,
  TOPIC_QUOTE_MAX,
  buildTopicsFile,
  contactDetail,
  facetCounts,
  fillNames,
  filterTopicRows,
  isResidentComment,
  RESIDENT_WORDS_NOTE,
  topicRowNotes,
  outcomeWords,
  parseTopicCheck,
  parseTopicFilter,
  parseTopicMeta,
  publicText,
  publishedTopics,
  shapeTopicRows,
  statedAmounts,
  topicAccuracy,
  topicBlocker,
  topicCsv,
  topicCsvColumns,
  topicFacets,
  topicFilterQuery,
  topicNumbers,
  type TopicData,
} from "../topics.js";
import { AGENDA_TITLES_MAX, parseTitleIds } from "../agenda-titles.js";
import { parseCsv } from "../csv.js";
import { screenTitle } from "../name-screen.js";
import { sha256Hex } from "../sources.js";

// These rules are for the "names" setting, whichever one ships (screen-mode.ts).
vi.mock("../screen-mode.js", () => ({ SCREEN_MODE: "names" }));

const topicOf = (id: string) => TOPICS.find((t) => t.id === id)!;
const surveillance = topicOf("surveillance-technology");
const SHA = "a".repeat(64);

type Obj = Record<string, unknown>;
const row = (o: Obj = {}): Obj => ({
  id: "st-0001",
  topic: "surveillance-technology",
  gov_id: "100001",
  government: "CITY OF EXAMPLE",
  state: "OH",
  population: 1000,
  date: "2026-05-01",
  body: "City Council",
  platform: "legistar",
  category: "contract_new",
  title: "License plate readers: new contract or purchase",
  detail: { technology: "License plate readers" },
  outcome: "passed",
  outcome_text: "Approved",
  outcome_basis: "platform",
  amount_usd: null,
  amounts: [],
  quote: "Purchase of license plate readers",
  record_url: "https://example.legistar.com/item/1",
  source_url: "https://webapi.example.com/1",
  sha256: SHA,
  stored_copy: 1,
  item_ids: [1],
  dates: ["2026-05-01"],
  matter_key: "100001:file:1",
  evidence: "record",
  status: "shown",
  hold_reason: null,
  added_on: "2026-06-01",
  ...o,
});
const rowsJson = (rows: Obj[], o: Obj = {}) =>
  JSON.stringify({
    format: "odw-tracker-rows/1",
    topic: "surveillance-technology",
    as_of: "2026-06-01",
    rows,
    ...o,
  });
const check = (data_sha256: string, o: Obj = {}) => ({
  data_sha256,
  checked_at: "2026-06-02",
  seed: 7,
  n: 1,
  right: 1,
  private_names_found: 0,
  checks: ["the quote", "the date"],
  method: "Seeded sample read against the official record.",
  ...o,
});
const metaObj = (shown: number, accuracy: unknown, o: Obj = {}): Obj => ({
  format: "odw-tracker-meta/1",
  topic: "surveillance-technology",
  definition: "Agenda items on police use of cameras.",
  as_of: "2026-06-01",
  publishable: true,
  searched: { items: 9000, governments: 12, states: 3, population: 50000, platforms: ["Legistar"] },
  categories: { contract_new: "New contract or purchase", contract_renewal: "Renewal" },
  detail_labels: { technology: "Technology", vendor: "Company named", jobs: "Jobs" },
  counts: { rows: shown },
  accuracy,
  missed: null,
  limits: ["Only titles are searched."],
  ...o,
});
const meta = parseTopicMeta(surveillance, JSON.stringify(metaObj(1, check(SHA))));
const shape = (...rows: Obj[]) => shapeTopicRows(surveillance, meta, rowsJson(rows));
const sha = (t: string) => sha256Hex(new TextEncoder().encode(t).buffer as ArrayBuffer);
/** One topic's folder with a check made on its rows. */
const build = async (rows: Obj[], accuracy: Obj = {}, metaPart: Obj = {}) => {
  const text = rowsJson(rows);
  const shown = rows.filter((r) => r["status"] === "shown").length;
  const m = metaObj(
    shown,
    check(await sha(text), { n: shown, right: shown, ...accuracy }),
    metaPart,
  );
  return buildTopicsFile((d, f) =>
    d !== "surveillance-technology" ? null : f === "rows.json" ? text : JSON.stringify(m),
  );
};

describe("the topic registry", () => {
  it("holds exactly the four topics the principal approved, each with a unique address", () => {
    // A fifth topic needs its own approval ruling: add it here with that ruling.
    expect(TOPICS.map((t) => [t.id, t.approval])).toEqual([
      ["data-centers", "odw-tracker-pages-2026-12-23"],
      ["tax-incentives", "odw-tracker-pages-2026-12-23"],
      ["opioid-settlements", "odw-tracker-pages-2026-12-23"],
      ["surveillance-technology", "odw-tracker-pages-2026-12-23"],
    ]);
    expect(new Set(TOPICS.map((t) => t.slug)).size).toBe(TOPICS.length);
    for (const t of TOPICS) {
      expect(t.slug).toMatch(/^[a-z]+(-[a-z]+)*$/);
      expect(["state", "place", "q", "id", "page", "kind"]).not.toContain(t.facet);
    }
  });

  it("says what the record shows, never an allegation or a claim to be complete", () => {
    for (const t of TOPICS) {
      const words = `${t.title} ${t.summary}`;
      expect(words, t.id).not.toMatch(
        /secre|hid(e|den|ing)|alleg|corrupt|scandal|giveaway|kickback|loophole|spy|controvers|shad(y|ow)/i,
      );
      expect(words, t.id).not.toMatch(
        /\b(every|all) (local )?(government|item|deal|decision)s?\b/i,
      );
      expect(words, t.id).not.toMatch(/\d{4}-\d{2}|\b20\d\d\b/); // dates come from the data
    }
  });
});

describe("the publish gate", () => {
  const ok = {
    data_sha256: SHA,
    file_rows: 500,
    meta: { publishable: true, check: parseTopicCheck(check(SHA, { n: 100, right: 97 })) },
  };
  const with_ = (o: Obj, file_rows = 500) =>
    topicBlocker(surveillance, {
      ...ok,
      file_rows,
      meta: { publishable: true, check: { ...ok.meta.check, ...o } },
    });

  it("passes only an approved, publishable topic with a passing check on its current file", () => {
    expect(topicBlocker(surveillance, ok)).toBeNull();
    expect(topicBlocker(undefined, ok)).toMatch(/registry/);
    expect(topicBlocker({ ...surveillance, approval: "" }, ok)).toMatch(/approval/);
    expect(topicBlocker(surveillance, { ...ok, file_rows: 0 })).toMatch(/no rows/);
    expect(topicBlocker(surveillance, { ...ok, meta: { ...ok.meta, publishable: false } })).toMatch(
      /not publishable/,
    );
    expect(topicBlocker(surveillance, { ...ok, meta: { publishable: true, check: null } })).toMatch(
      /no hand check/,
    );
    expect(topicBlocker(surveillance, { ...ok, data_sha256: "b".repeat(64) })).toMatch(/another/);
    expect(with_({ private_names_found: 1 })).toMatch(/1 private name/);
  });

  it("needs 95% right on 60 rows, or on every row when a topic shows fewer", () => {
    expect(with_({ n: TOPIC_MIN_SAMPLE, right: 57 })).toBeNull();
    expect(with_({ n: TOPIC_MIN_SAMPLE, right: 56 })).toMatch(/95% needed/);
    expect(with_({ n: 59, right: 59 })).toMatch(/only 59 rows checked \(60 needed\)/);
    expect(with_({ n: 0, right: 0 })).toMatch(/only 0/);
    expect(with_({ n: 40, right: 38 }, 40)).toBeNull();
    expect(with_({ n: 39, right: 39 }, 40)).toMatch(/only 39 rows checked \(40 needed\)/);
    expect(with_({ n: 41, right: 41 }, 40)).toMatch(/more rows than/);
  });

  it("writes only passing topics into the file, and says why each other one is out", async () => {
    const built = await build([row(), row({ id: "st-0002", status: "held" })]);
    expect(built.file.topics.map((t) => [t.id, t.rows.length, t.file_rows])).toEqual([
      ["surveillance-technology", 1, 1],
    ]);
    expect(built.left_out.map((t) => t.reason)).toEqual(["no data", "no data", "no data"]);
    expect(publishedTopics(built.file).map((p) => p.topic.slug)).toEqual([
      "police-surveillance-technology",
    ]);
    const reason = async (a: Obj, m: Obj = {}) => {
      const b = await build([row()], a, m);
      expect(b.file.topics).toEqual([]);
      return b.left_out.at(-1)!.reason;
    };
    // The file changed after its check: the old check no longer counts.
    expect(await reason({ data_sha256: SHA })).toMatch(/another data file/);
    expect(await reason({ private_names_found: 2 })).toMatch(/2 private names/);
    expect(await reason({}, { publishable: false })).toMatch(/not publishable/);
    expect(await reason({}, { accuracy: null })).toMatch(/no hand check/);
  });

  it("is asked again on the generated file: an edited or unknown topic is not published", async () => {
    const data = (await build([row()])).file.topics[0]!;
    const pub = (d: TopicData) => publishedTopics({ name_screen: "x", topics: [d] }).length;
    const m = data.meta;
    expect(pub(data)).toBe(1);
    expect(pub({ ...data, data_sha256: "d".repeat(64) })).toBe(0);
    expect(pub({ ...data, meta: { ...m, publishable: false } })).toBe(0);
    expect(pub({ ...data, meta: { ...m, check: null } })).toBe(0);
    expect(pub({ ...data, meta: { ...m, check: { ...m.check!, right: 0 } } })).toBe(0);
    expect(pub({ ...data, id: "no_bid_contracts" })).toBe(0);
    expect(pub({ ...data, rows: [] })).toBe(0);
  });

  it("refuses a malformed check or meta file with the field to fix", () => {
    expect(parseTopicCheck(check(SHA))).toEqual(check(SHA));
    for (const [o, what] of [
      [{ data_sha256: "abc" }, /data_sha256/],
      [{ checked_at: "2026-02-30" }, /checked_at/],
      [{ seed: "7" }, /seed/],
      [{ right: 101 }, /right/],
      [{ n: 1.5 }, /n and right/],
      [{ private_names_found: undefined }, /private_names_found/],
      [{ checks: [] }, /checks/],
      [{ method: " " }, /method/],
    ] as const)
      expect(() => parseTopicCheck(check(SHA, o))).toThrow(what);
    expect(() => parseTopicCheck("x")).toThrow(/object/);
    const m = (o: Obj) => () => parseTopicMeta(surveillance, JSON.stringify(metaObj(1, null, o)));
    for (const [o, what] of [
      [{ format: "x" }, /format/],
      [{ topic: "data-centers" }, /topic/],
      [{ publishable: "yes" }, /publishable/],
      [{ as_of: "Dec 1" }, /as_of/],
      [{ searched: {} }, /searched/],
      [{ categories: { a: 1 } }, /categories/],
      [{ detail_labels: {} }, /technology/],
      [{ limits: [] }, /limits/],
      [{ missed: { pct: 4 } }, /missed/],
      [{ counts: {} }, /counts/],
    ] as const)
      expect(m(o)).toThrow(what);
    expect(m({ missed: { note: "About 4 in 100." } })()).toMatchObject({
      missed: "About 4 in 100.",
    });
    expect(() => parseTopicMeta(surveillance, "nope")).toThrow(/JSON/);
  });

  it("refuses a rows file its meta file does not describe", async () => {
    await expect(build([row()], {}, { counts: { rows: 2 } })).rejects.toThrow(/counts 2/);
    await expect(build([row()], {}, { as_of: "2026-06-03" })).rejects.toThrow(/as_of/);
  });
});

describe("the pages' own privacy guard", () => {
  it("finds an email address, a phone number and a person's street address", () => {
    for (const t of [
      "Write to jroe@example.com",
      "From: <jmi@", // cut off by the source
      "Call (212) 555-0199",
      "Call 212-555-0199 today",
      "a resident of 12 Oak Hill Road asked",
      "who lives at 12 N. Oak Street",
      "[name withheld], 12 Oak Ave",
      "[name removed] (12 Oak Ave)",
      "[resident] - 12 Oak Ave",
      "lives at 123 5th Street",
      "resident at 45 Elm Terrace",
      "212–555–0199",
    ])
      expect(contactDetail(t), t).not.toBeNull();
  });

  it("leaves the things a reader needs: project sites, amounts, account and file numbers", () => {
    for (const t of [
      "Resolution 2026-081 for $4,959,500 with Axon Enterprise, Inc.",
      "300-312 E. Huron St brownfield plan",
      "Abatement for 1200 Main Street, Acme LLC",
      "Account 011-190-1902 (various)",
      "Ordinance No. 26-1042-A, Case 100-200-3000-1",
      "2 units @ $500 each",
      "Housing for residents of 500 Main Street",
      "A home at 100 Main Street acquired by the City",
    ]) {
      expect(contactDetail(t), t).toBeNull();
      expect(publicText(t)).toBe(t);
    }
  });

  it("shows reviewed places and firms as written, and still masks a person beside one", () => {
    const place = "Brownfield plan in the City of Ann Arbor, MI"; // pr-gate: allow (invented)
    expect(publicText(place)).toContain("[name withheld]");
    expect(publicText(place, ["Ann Arbor"])).toBe(place); // pr-gate: allow (invented)
    const both = publicText("Appeal of Jane Roe, Ann Arbor", ["Ann Arbor"]); // pr-gate: allow (invented)
    expect(both).toContain("Ann Arbor"); // pr-gate: allow (invented)
    expect(both).not.toContain("Roe");
    // Whole words only, and a reviewed word that is not in the text changes nothing.
    expect(publicText("Appeal of Jane Roe", ["Ja", "Ann Arbor"])).not.toContain("Roe"); // pr-gate: allow (invented)
  });

  it("fails the build of a topic that would publish a contact detail, in any shown field", async () => {
    for (const o of [
      { quote: "Contact jroe@example.com" },
      { title: "Call 212-555-0199" },
      { body: "Board, 212-555-0199" },
      { detail: { technology: "Drones", vendor: "x@example.com" } },
      { quote: "Appeal of Jane Roe, 12 Oak Ave" }, // pr-gate: allow
    ]) {
      const b = await build([row(o)]);
      expect(b.file.topics).toEqual([]);
      expect(b.failed).toEqual([
        { id: "surveillance-technology", reason: expect.stringContaining("st-0001: a") as string },
      ]);
    }
    // Not yet publishable: a note to fix, not a failed build.
    const early = await build([row({ quote: "jroe@example.com" })], {}, { publishable: false });
    expect(early.failed).toEqual([]);
    expect(early.notes[0]!.note).toMatch(/contact details to remove: st-0001: an email address/);
  });

  it("fails the build of a topic with a quote too long to publish", async () => {
    const quote = (n: number) => row({ quote: "a".repeat(n) });
    expect((await build([quote(TOPIC_QUOTE_MAX)])).file.topics).toHaveLength(1);
    const long = await build([quote(TOPIC_QUOTE_MAX + 1)]);
    expect(long.file.topics).toEqual([]);
    expect(long.failed[0]!.reason).toBe("quotes over 300 characters: st-0001");
    const early = await build([quote(400)], {}, { publishable: false });
    expect(early.failed).toEqual([]);
    expect(early.notes[0]!.note).toMatch(/quotes over 300/);
  });

  it("masks a private name in every shown field, and reports it", () => {
    const s = shape(
      row({
        quote: "Appeal of Jane Roe about cameras", // pr-gate: allow
        body: "Appeal of John Roe", // pr-gate: allow
        title: "Appeal of Jane Roe", // pr-gate: allow
        detail: { technology: "Drones", vendor: "Appeal of Jane Roe" }, // pr-gate: allow
      }),
    );
    expect(JSON.stringify(s.rows)).not.toContain("Roe");
    for (const t of [s.rows[0]!.quote, s.rows[0]!.body!, s.rows[0]!.title])
      expect(screenTitle(t).flagged).toBe(false);
    expect(s.masked).toEqual(["st-0001"]);
    // The source's other mark reads the same, and is not reported as a name still shown.
    const marked = shape(row({ quote: "Hearing for [name removed] on cameras" }));
    expect(marked.rows[0]!.quote).toBe("Hearing for [name withheld] on cameras");
    expect(marked.masked).toEqual([]);
  });

  it("shows a row that only reports a resident's words with a note, and the government's own without", () => {
    for (const t of [
      "Resident #1 — Expressed support for the moratorium",
      "[resident] advocated for approval of a moratorium",
      "Citizens voiced their concerns about the data center",
      "The statement expressed opposition to the project",
      "wished the board well, expressed support for the moratoriums",
      "A resident asked for a ban",
      'Hear from a citizen regarding "cameras". ([name removed])',
      "We the people want a permanent moratorium",
      "bans on such agreements. Regards, [name withheld]",
      "expressed that the company had not met anyone",
    ])
      expect(isResidentComment(t), t).toBe(true);
    for (const t of [
      "Public Comment on the surveillance technology Ordinance.",
      "Tax abatement for residential development",
      "Data center overlay district",
      "Resolution to protect residents and businesses as requested by the City Manager",
      "For the benefit of citizens of the City, as stated in Exhibit A",
    ])
      expect(isResidentComment(t), t).toBe(false);
    expect(isResidentComment("opposition to it", "Public comment opposing the project")).toBe(true);
    expect(isResidentComment("the site", "Project raised in public comment")).toBe(true);
    expect(isResidentComment("City code", "Code changes to protect residents")).toBe(false);
    const s = shape(
      row(),
      row({ id: "st-0002", quote: "A resident asked for a ban", resident_words: true }),
    );
    const notes = Object.fromEntries(s.rows.map((r) => [r.id, topicRowNotes(r)]));
    expect(notes).toEqual({ "st-0001": [], "st-0002": [RESIDENT_WORDS_NOTE] });
    expect(s).toMatchObject({ resident: ["st-0002"], file_rows: 2 });
    // Without the mark nothing is said on the page, and the build fails: a reader decides.
    const plain = shape(row({ quote: "Ban on cameras that residents opposed" }));
    expect(plain).toMatchObject({ resident: [], unmarked: ["st-0001"] });
    expect(topicRowNotes(plain.rows[0]!)).toEqual([]);
    // A reader's mark counts too, where the words alone do not show it.
    const marked = shape(row({ resident_words: true, label: "agenda_not_matched" })).rows[0]!;
    expect(topicRowNotes(marked)).toHaveLength(2);
    expect(() => shape(row({ resident_words: "yes" }))).toThrow(/resident_words/);
  });
});

describe("shaping a data file", () => {
  it("shows only shown rows, newest first, with the source of each", () => {
    const s = shape(
      row({ dates: ["2026-05-01", "2026-04-01"], amounts: [1200] }),
      row({ id: "st-0002", date: "2026-07-01", outcome: null, outcome_text: null, body: null }),
      row({ id: "st-0003", status: "held", evidence: "partial", quote: null }),
    );
    expect(s.rows.map((r) => r.id)).toEqual(["st-0002", "st-0001"]);
    expect(s).toMatchObject({ file_rows: 2, matters: 1 });
    expect(s.rows[1]).toEqual({
      id: "st-0001",
      state: "OH",
      gov_id: "100001",
      government: "City of Example",
      date: "2026-05-01",
      also: ["2026-04-01"],
      body: "City Council",
      category: "contract_new",
      title: "License plate readers: new contract or purchase",
      detail: { technology: "License plate readers" },
      outcome: "passed",
      outcome_text: "Approved",
      amounts: [1200],
      quote: "Purchase of license plate readers",
      url: "https://example.legistar.com/item/1",
      source_url: "https://webapi.example.com/1",
      source_sha256: SHA,
    });
  });

  it("fails loudly on a row the page could not show", () => {
    for (const [o, what] of [
      [{ category: "balloons" }, /category "balloons"/],
      [{ category: "toString" }, /category/],
      [{ detail: { colour: "x" } }, /detail "colour"/],
      [{ record_url: "javascript:alert(1)" }, /record_url/],
      [{ source_url: "" }, /source_url/],
      [{ sha256: null }, /sha256/],
      [{ state: "ZZ" }, /state/],
      [{ date: "2026-13-01" }, /date/],
      [{ dates: null }, /dates/],
      [{ quote: " " }, /quote/],
      [{ title: "" }, /title/],
      [{ gov_id: "a/b" }, /gov_id/],
      [{ government: "" }, /government/],
      [{ id: "a b" }, /id is/],
      [{ outcome: "maybe" }, /outcome/],
      [{ amounts: ["5"] }, /amounts/],
      [{ evidence: "partial" }, /word-for-word/],
      [{ status: "draft" }, /status/],
      [{ matter_key: null }, /matter_key/],
    ] as const)
      expect(() => shape(row(o)), JSON.stringify(o)).toThrow(what);
    expect(() => shape(row(), row())).toThrow(/twice/);
    expect(() =>
      shapeTopicRows(surveillance, meta, rowsJson([], { topic: "data-centers" })),
    ).toThrow(/topic/);
  });

  it("keeps a row whose source file has no recorded address, with its hash", () => {
    expect(shape(row({ source_url: null })).rows[0]).toMatchObject({
      source_url: null,
      source_sha256: SHA,
    });
  });

  it("says passed or failed only when the record's own word agrees", () => {
    const say = (outcome: "passed" | "failed" | "other" | null, outcome_text: string | null) =>
      outcomeWords({ outcome, outcome_text });
    expect(say("passed", "Approved as Amended")).toBe(
      "Recorded outcome: passed (“Approved as Amended”)",
    );
    expect(say("passed", "PASSED")).toBe("Recorded outcome: passed");
    expect(say("failed", "Defeated")).toBe("Recorded outcome: failed (“Defeated”)");
    for (const [mark, word] of [
      ["passed", "Table"],
      ["passed", "denied"],
      ["passed", "FAILED"],
      ["passed", "Approve to postpone"],
      ["passed", "recommended for approval"],
      ["failed", "Approved"],
      ["failed", "informational only"],
    ] as const)
      expect(say(mark, word)).toBe(
        `The record says “${word}”; the portal marks the vote as ${mark}`,
      );
    expect(say("passed", "Approve; vote 7 to 0")).toBe(
      "Passed by the votes listed (“Approve; vote 7 to 0”); the portal gives no result",
    );
    expect(say("passed", "Approved; vote 7 to 0")).toMatch(/^Recorded outcome: passed/);
    expect(say("other", "Approve; vote 8 to 7")).toBe("The record says “Approve; vote 8 to 7”");
    expect(say("other", "Adopt")).toBe("The record says “Adopt”");
    expect(say(null, "Tabled Indefinitely")).toBe("The record says “Tabled Indefinitely”");
    expect(say(null, null)).toBe("No outcome recorded");
    expect(say("other", null)).toBe("The portal gives no pass or fail");
    expect(say("passed", null)).toBe("The portal marks the vote as passed");
  });

  it("writes amounts one way and never adds them", () => {
    expect(statedAmounts([49500])).toBe("$49,500");
    expect(statedAmounts([4651.25])).toBe("$4,651.25");
    expect(statedAmounts([50175, 10035, 50175])).toBe("$50,175; $10,035");
    expect(statedAmounts([])).toBeNull();
  });
});

describe("filters, counts and the download", () => {
  const shaped = shape(
    row(),
    row({
      id: "st-0002",
      state: "TX",
      gov_id: "2",
      government: "COUNTY OF PEÑA",
      detail: { technology: "Drones; License plate readers", vendor: "Flock Safety" },
    }),
    row({ id: "st-0003", quote: "Flock renewal", category: "contract_renewal" }),
    row({ id: "st-0004", date: "2026-06-15", amounts: [1200], detail: {}, matter_key: "other" }),
  );
  const data: TopicData = { id: surveillance.id, data_sha256: SHA, meta, ...shaped };
  const p = { topic: surveillance, data, check: meta.check! };
  const filter = (q: string) => parseTopicFilter(p, new URLSearchParams(q));
  const find = (q: string) =>
    filterTopicRows(p, filter(q))
      .map((r) => r.id)
      .sort();

  it("filters by state, place, words, kind, second facet and id, together", () => {
    expect(find("")).toHaveLength(4);
    expect(find("state=tx")).toEqual(["st-0002"]);
    expect(find("place=pena")).toEqual(["st-0002"]);
    expect(find("q=renewal+FLOCK")).toEqual(["st-0003"]);
    expect(find("q=flock+safety")).toEqual(["st-0002"]); // a detail field
    expect(find("kind=contract_renewal&technology=License+plate+readers")).toEqual(["st-0003"]);
    // A row that names two technologies is found under either.
    expect(find("technology=Drones")).toEqual(["st-0002"]);
    expect(find("technology=License+plate+readers")).toEqual(["st-0001", "st-0002", "st-0003"]);
    expect(find("technology=none")).toEqual(["st-0004"]);
    expect(find("id=st-0001")).toEqual(["st-0001"]);
    expect(find("state=VT")).toEqual([]);
    expect(find("q=%25_")).toEqual([]);
  });

  it("ignores a filter value that means nothing, and round-trips the rest", () => {
    expect(find("state=ZZ&kind=toString&technology=nope")).toHaveLength(4);
    expect(topicFilterQuery(p, filter("state=oh&q=a%26b&technology=Drones&x=1"))).toBe(
      "state=OH&q=a%26b&technology=Drones",
    );
    expect(topicFilterQuery(p, filter("technology=none"))).toBe("technology=none");
    expect(filter(`q=${"x".repeat(500)}`).q).toHaveLength(80);
  });

  it("counts items, governments and states, and meetings still to come", () => {
    expect(data.matters).toBe(2);
    expect(topicNumbers(data)).toEqual({
      items: 4,
      governments: 2,
      states: 2,
      first: "2026-05-01",
      last: "2026-06-15",
      upcoming: 1,
    });
    const [kind, tech] = topicFacets(surveillance, meta);
    expect(facetCounts(data, kind!)).toEqual([
      { value: "contract_new", items: 3, governments: 2 },
      { value: "contract_renewal", items: 1, governments: 1 },
    ]);
    expect(facetCounts(data, tech!)).toEqual([
      { value: "License plate readers", items: 3, governments: 2 },
      { value: "", items: 1, governments: 1 },
      { value: "Drones", items: 1, governments: 1 },
    ]);
    expect(topicFacets(topicOf("data-centers"), meta)).toHaveLength(1);
    expect(topicAccuracy(parseTopicCheck(check(SHA, { n: 100, right: 97 })))).toEqual({
      pct: "97.0",
      low: "91.5",
      high: "99.0",
    });
  });

  it("downloads the same rows with labels, and a header when nothing matches", () => {
    const [head, ...body] = parseCsv(topicCsv(data, data.rows));
    expect(head).toEqual(topicCsvColumns(data));
    expect(head).toContain("vendor");
    expect(head).not.toContain("jobs"); // no row has it
    expect(body).toHaveLength(4);
    expect(body[0]).toContain("New contract or purchase");
    expect(body[0]).toContain("https://opendataworks.org/g/100001");
    expect(body[0]).toContain(SHA);
    expect(parseCsv(topicCsv(data, []))).toEqual([topicCsvColumns(data)]);
    const risky = shape(row({ quote: "=HYPERLINK(1)" })).rows;
    expect(topicCsv(data, risky)).toContain("'=HYPERLINK(1)");
    // The portal gave no mark where only the listed votes settle it.
    const mark = (outcome_text: string) => {
      const [top, line] = parseCsv(topicCsv(data, shape(row({ outcome: "passed", outcome_text })).rows)); // prettier-ignore
      return line![top!.indexOf("portal_vote_mark")];
    };
    expect(mark("Approve; vote 7 to 0")).toBe("");
    expect(mark("Approved")).toBe("passed");
  });
});

describe("fillNames", () => {
  const M = "[name withheld]";
  it("puts back the name only when every other word is in the title in order", () => {
    expect(fillNames(`Permit for ${M}, Main St`, "Permit  for Acme LLC, Main St; cameras")).toBe("Permit for Acme LLC, Main St"); // prettier-ignore
    expect(fillNames(`${M} on cameras (${M})`, "Avery on cameras (Acme)")).toBe("Avery on cameras (Acme)"); // prettier-ignore
    expect(fillNames(`Cameras ... by ${M}`, "Cameras at the park, shown by Acme")).toBe("Cameras ... by Acme"); // prettier-ignore
  });
  it("keeps the mask when the title differs, is missing, or the name's end is not known", () => {
    for (const [q, t] of [
      [`Permit for ${M}, Main St`, "Permit to Acme, Main St"],
      [`Permit for ${M}, Main St`, ""],
      [`Permit for ${M} ... cameras`, "Permit for Acme LLC and others, cameras"],
      [`... ${M} asks for cameras`, "Then nobody asked for cameras"],
    ] as const)
      expect(fillNames(q, t)).toBe(q);
    expect(fillNames("No mask (a+b)", "x")).toBe("No mask (a+b)");
  });
  it("lets the cut take in a mask at the quote's own start or end, once the title fits", () => {
    expect(fillNames(`... ${M} asks for cameras`, "Then Acme asks for cameras")).toBe("... asks for cameras"); // prettier-ignore
    expect(fillNames(`... ${M}, appeared`, "Then Acme, appeared")).toBe("... appeared");
    const t = "First. Avery spoke. Acme asked. Birch left. Then more";
    expect(fillNames(`... ${M} spoke. ${M} asked. ${M} ...`, t)).toBe("... spoke. Acme asked. ...");
  });
  it("fills nothing but a name, however long the title grew", () => {
    for (const more of ["; call 2 people", " and nine more words that no one name would ever have"])
      expect(fillNames(`Talks - ${M}`, `Talks - Acme${more}`)).toBe(`Talks - ${M}`);
    expect(fillNames(`${M} v. Acme`, "Item 7: Avery v. Acme")).toBe(`${M} v. Acme`);
  });
  it("answers at once for many masks and a title that does not match", () => {
    const quote = `${Array(9).fill(M).join(", ")}, end`;
    const at = Date.now();
    expect(fillNames(quote, `${"Ab, ".repeat(400)}stop`)).toBe(quote);
    expect(Date.now() - at).toBeLessThan(500);
  });
  it("shapes a label and, only for a masked quote, the items to read the name from", () => {
    const [r] = shape(row({ label: "agenda_not_matched", item_ids: [5], quote: `Cameras for ${M}` })).rows; // prettier-ignore
    expect(r).toMatchObject({ label: "agenda_not_matched", items: [5] });
    expect(shape(row({ item_ids: [5] })).rows[0]).not.toHaveProperty("items");
    expect(() => shape(row({ label: "toString" }))).toThrow(/unknown label/);
  });
});

describe("parseTitleIds", () => {
  it("takes whole ids, once each, up to the cap", () => {
    expect(parseTitleIds("3,1,3")).toEqual([3, 1]);
    for (const bad of [undefined, "", "0", "1,", "1;2", "-1", "1e3", Array(AGENDA_TITLES_MAX + 1).fill("1").join(",")]) // prettier-ignore
      expect(parseTitleIds(bad)).toBeNull();
  });
});
