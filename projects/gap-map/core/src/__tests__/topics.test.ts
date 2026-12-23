import { describe, expect, it } from "vitest";
import {
  TOPICS,
  TOPIC_MIN_SAMPLE,
  buildTopicsFile,
  facetCounts,
  filterTopicRows,
  parseTopicCheck,
  parseTopicFilter,
  publicText,
  publishedTopics,
  shapeTopicRows,
  statedAmount,
  topicAccuracy,
  topicBlocker,
  topicCsv,
  topicCsvColumns,
  topicFilterQuery,
  topicNumbers,
  type TrackerTopic,
} from "../topics.js";
import { parseCsv } from "../csv.js";
import { screenTitle } from "../name-screen.js";
import { sha256Hex } from "../sources.js";

const surveillance = TOPICS.find((t) => t.id === "surveillance_tech")!;
const datacenter = TOPICS.find((t) => t.id === "datacenter")!;
const tax = TOPICS.find((t) => t.id === "tax_incentives")!;

const HEAD = "row_id,state,government,gov_id,tech,cls,date,body,outcome,amount,evidence,quote";
const row = (o: Record<string, string> = {}) => {
  const r: Record<string, string> = {
    row_id: "st-0001",
    state: "OH",
    government: "CITY OF EXAMPLE",
    gov_id: "100001",
    tech: "alpr",
    cls: "contract_new",
    date: "2026-05-01",
    body: "City Council",
    outcome: "passed",
    amount: "",
    evidence: "https://example.legistar.com/item/1",
    quote: "Purchase of license plate readers",
    ...o,
  };
  return HEAD.split(",")
    .map((k) => `"${(r[k] ?? "").replace(/"/g, '""')}"`)
    .join(",");
};
const csv = (...rows: string[]) => `${[HEAD, ...rows].join("\n")}\n`;
const sha = (t: string) => sha256Hex(new TextEncoder().encode(t).buffer as ArrayBuffer);
const check = (data_sha256: string, o: Record<string, unknown> = {}) => ({
  data_sha256,
  read_at: "2026-06-01",
  checked_at: "2026-06-02",
  seed: 7,
  n: 100,
  right: 97,
  method: "Seeded sample read against the official record.",
  ...o,
});

describe("the topic registry", () => {
  it("holds exactly the four topics the principal approved, each with a unique address", () => {
    // A fifth topic needs its own approval ruling: add it here with that ruling.
    expect(TOPICS.map((t) => [t.id, t.approval])).toEqual([
      ["datacenter", "odw-tracker-pages-2026-12-23"],
      ["tax_incentives", "odw-tracker-pages-2026-12-23"],
      ["opioid_settlements", "odw-tracker-pages-2026-12-23"],
      ["surveillance_tech", "odw-tracker-pages-2026-12-23"],
    ]);
    expect(new Set(TOPICS.map((t) => t.slug)).size).toBe(TOPICS.length);
    for (const t of TOPICS) expect(t.slug).toMatch(/^[a-z]+(-[a-z]+)*$/);
  });

  it("has usable facets: unique keys that do not collide with the other filters", () => {
    for (const t of TOPICS) {
      const keys = t.facets.map((f) => f.key);
      expect(new Set(keys).size).toBe(keys.length);
      for (const k of keys) expect(["state", "place", "q", "id", "page"]).not.toContain(k);
      for (const f of t.facets)
        expect(new Set(Object.values(f.values)).size).toBe(Object.keys(f.values).length);
      for (const code of t.withholdQuote) expect(t.facets[0].values).toHaveProperty(code);
    }
  });

  it("says what the record shows, never an allegation or a claim to be complete", () => {
    for (const t of TOPICS) {
      const words = [
        t.title,
        t.summary,
        t.lean,
        t.looked,
        ...t.notLooked,
        ...t.caveats,
        ...t.facets.flatMap((f) => [f.label, ...Object.values(f.values)]),
      ].join(" ");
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
  const ok = { data_sha256: "a".repeat(64), check: check("a".repeat(64)), rows: 5 };

  it("passes only an approved topic with a passing check on its current file", () => {
    expect(topicBlocker(surveillance, ok)).toBeNull();
    expect(topicBlocker(undefined, ok)).toMatch(/registry/);
    expect(topicBlocker({ ...surveillance, approval: "" }, ok)).toMatch(/approval/);
    expect(topicBlocker(surveillance, undefined)).toMatch(/no data/);
    expect(topicBlocker(surveillance, { ...ok, rows: 0 })).toMatch(/no data/);
    expect(topicBlocker(surveillance, { ...ok, check: null })).toMatch(/check\.json/);
    expect(topicBlocker(surveillance, { ...ok, data_sha256: "b".repeat(64) })).toMatch(/another/);
    const with_ = (n: number, right: number) =>
      topicBlocker(surveillance, { ...ok, check: check(ok.data_sha256, { n, right }) });
    expect(with_(TOPIC_MIN_SAMPLE, 57)).toBeNull();
    expect(with_(TOPIC_MIN_SAMPLE, 56)).toMatch(/95% needed/);
    expect(with_(TOPIC_MIN_SAMPLE - 1, 59)).toMatch(/only 59/);
    expect(with_(0, 0)).toMatch(/only 0/);
  });

  it("writes only passing topics into the file, and says why each other one is out", async () => {
    const good = csv(row());
    const files: Record<string, string> = {
      "surveillance-tech-pilot/evidence.csv": good,
      "surveillance-tech-pilot/check.json": JSON.stringify(check(await sha(good))),
      "opioid-settlements-pilot/evidence.csv": "row_id\nx\n",
      // The file changed after its check: the old check no longer counts.
      "tax-incentives-pilot/evidence.csv": "row_id\nx\n",
      "tax-incentives-pilot/check.json": JSON.stringify(check(await sha("row_id\nw\n"))),
    };
    const { file, left_out } = await buildTopicsFile((d, f) => files[`${d}/${f}`] ?? null);
    expect(file.topics.map((t) => t.id)).toEqual(["surveillance_tech"]);
    expect(left_out).toEqual([
      { id: "datacenter", reason: "no data" },
      { id: "tax_incentives", reason: "the check was made on another data file" },
      { id: "opioid_settlements", reason: "no check.json" },
    ]);
    expect(publishedTopics(file).map((p) => p.topic.slug)).toEqual([
      "police-surveillance-technology",
    ]);
  });

  it("is asked again on the generated file: an edited or unknown topic is not published", async () => {
    const good = csv(row());
    const { file } = await buildTopicsFile((d, f) =>
      d !== "surveillance-tech-pilot"
        ? null
        : f === "check.json"
          ? "{}".replace("{}", JSON.stringify(check("0".repeat(64))))
          : good,
    );
    expect(file.topics).toEqual([]);
    const data = {
      id: "surveillance_tech",
      data_sha256: "c".repeat(64),
      check: check("c".repeat(64)),
      rows: shapeTopicRows(surveillance, good),
    };
    const pub = (d: typeof data) => publishedTopics({ name_screen: "x", topics: [d] }).length;
    expect(pub(data)).toBe(1);
    expect(pub({ ...data, data_sha256: "d".repeat(64) })).toBe(0);
    expect(pub({ ...data, check: check("c".repeat(64), { right: 90 }) })).toBe(0);
    expect(pub({ ...data, id: "no_bid_contracts" })).toBe(0);
    expect(pub({ ...data, rows: [] })).toBe(0);
  });

  it("refuses a malformed check with the field to fix", () => {
    const text = (o: Record<string, unknown>) => JSON.stringify(check("a".repeat(64), o));
    expect(parseTopicCheck(text({}))).toEqual(check("a".repeat(64)));
    for (const [o, what] of [
      [{ data_sha256: "abc" }, /data_sha256/],
      [{ read_at: "Dec 1" }, /read_at/],
      [{ checked_at: "2026-02-30" }, /checked_at/],
      [{ seed: "7" }, /seed/],
      [{ right: 101 }, /right/],
      [{ n: 1.5 }, /n and right/],
      [{ method: " " }, /method/],
    ] as const)
      expect(() => parseTopicCheck(text(o))).toThrow(what);
    expect(() => parseTopicCheck("nope")).toThrow(/JSON/);
    expect(() => parseTopicCheck("null")).toThrow(/object/);
  });
});

describe("the pages' own privacy guard", () => {
  it("removes email addresses and phone numbers, and masks a private name", () => {
    const t = publicText("Appeal of Jane Roe,\n jroe@example.com, (555) 010-0199 or 555-010-0100"); // pr-gate: allow
    expect(t).not.toMatch(/Roe|example\.com|010/);
    expect(t).toContain("[name withheld]");
    expect(t).toContain("[email removed]");
    expect(t.match(/\[phone removed\]/g)).toHaveLength(2);
    // An address cut off by the source is still removed.
    expect(publicText("From: <jmi@")).toBe("From: <[email removed]>".slice(0, -1));
  });

  it("leaves the things a reader needs: amounts, file numbers, places", () => {
    for (const t of [
      "Resolution 2026-081 for $4,959,500 with Axon Enterprise, Inc.",
      "300-312 E. Huron St brownfield plan",
      "Ordinance No. 26-1042-A, Case 100-200-3000-1",
    ])
      expect(publicText(t)).toBe(t);
  });

  it("puts no flagged text in any shown field, and withholds a resident's own words", () => {
    const rows = shapeTopicRows(
      surveillance,
      csv(row({ quote: "Appeal of Jane Roe about cameras", body: "Appeal of John Roe" })), // pr-gate: allow
    );
    for (const s of [rows[0]!.quote!, rows[0]!.body!]) {
      expect(s).not.toContain("Roe");
      expect(screenTitle(s).flagged).toBe(false);
    }
    const dc = `row_id,state,government,gov_id,cls,date,evidence,quote
dc-1,GA,COUNTY OF EXAMPLE,1,asked_only,2026-05-01,https://example.org/1,Please stop this. Regards
dc-2,GA,COUNTY OF EXAMPLE,1,public_comment,2026-05-01,https://example.org/2,I live nearby
dc-3,GA,COUNTY OF EXAMPLE,1,rules,2026-05-01,https://example.org/3,Data center overlay district
`;
    const shaped = shapeTopicRows(datacenter, dc);
    expect(shaped.map((r) => r.quote)).toEqual([null, null, "Data center overlay district"]);
    expect(topicCsv(datacenter, shaped)).not.toMatch(/Regards|nearby/);
  });
});

describe("shaping an evidence file", () => {
  it("sorts newest first and keeps the link, the outcome and the place's directory id", () => {
    const rows = shapeTopicRows(
      surveillance,
      csv(row(), row({ row_id: "st-0002", date: "2026-07-01", outcome: "", body: "" })),
    );
    expect(rows.map((r) => r.id)).toEqual(["st-0002", "st-0001"]);
    expect(rows[1]).toEqual({
      id: "st-0001",
      state: "OH",
      gov_id: "100001",
      government: "City of Example",
      date: "2026-05-01",
      body: "City Council",
      facets: ["alpr", "contract_new"],
      outcome: "passed",
      amount: null,
      quote: "Purchase of license plate readers",
      url: "https://example.legistar.com/item/1",
    });
    expect(rows[0]).toMatchObject({ outcome: null, body: null });
  });

  it("fails loudly on a row the page could not show", () => {
    const bad = (o: Record<string, string>) => () => shapeTopicRows(surveillance, csv(row(o)));
    expect(bad({ tech: "balloons" })).toThrow(/tech "balloons" has no label/);
    expect(bad({ cls: "" })).toThrow(/cls "" has no label/);
    expect(bad({ evidence: "javascript:alert(1)" })).toThrow(/web address/);
    expect(bad({ evidence: "" })).toThrow(/web address/);
    expect(bad({ state: "ZZ" })).toThrow(/state/);
    expect(bad({ date: "2026-13-01" })).toThrow(/date/);
    expect(bad({ quote: " " })).toThrow(/quote/);
    expect(bad({ gov_id: "a/b" })).toThrow(/gov_id/);
    expect(bad({ government: "" })).toThrow(/government/);
    expect(bad({ row_id: "a b" })).toThrow(/row_id/);
    expect(bad({ outcome: "maybe" })).toThrow(/outcome/);
    expect(() => shapeTopicRows(surveillance, csv(row(), row()))).toThrow(/twice/);
    expect(() => shapeTopicRows(surveillance, csv(row()).replace("outcome", "result"))).toThrow(
      /no outcome column/,
    );
  });

  it("writes amounts one way and never adds them", () => {
    expect(statedAmount("49500.00")).toBe("$49,500");
    expect(statedAmount("4651.25")).toBe("$4,651.25");
    expect(statedAmount("$290,000,")).toBe("$290,000");
    expect(statedAmount("$50,175; $10,035; $50,175")).toBe("$50,175; $10,035");
    expect(statedAmount("$8.4 million")).toBe("$8.4 million");
    expect(statedAmount(" ")).toBeNull();
    expect(statedAmount(undefined)).toBeNull();
  });
});

describe("filters, counts and the download", () => {
  const rows = shapeTopicRows(
    surveillance,
    csv(
      row(),
      row({
        row_id: "st-0002",
        state: "TX",
        gov_id: "2",
        government: "COUNTY OF PEÑA",
        tech: "drone",
      }),
      row({ row_id: "st-0003", quote: "Flock Safety renewal", cls: "contract_renewal" }),
      row({ row_id: "st-0004", date: "2026-06-15", amount: "1200" }),
    ),
  );
  const data = { id: "surveillance_tech", data_sha256: "a", check: check("a"), rows };
  const find = (q: string) =>
    filterTopicRows(surveillance, rows, parseTopicFilter(surveillance, new URLSearchParams(q))).map(
      (r) => r.id,
    );

  it("filters by state, place, words, kind and id, together", () => {
    expect(find("")).toHaveLength(4);
    expect(find("state=tx")).toEqual(["st-0002"]);
    expect(find("place=pena")).toEqual(["st-0002"]);
    expect(find("q=renewal+FLOCK")).toEqual(["st-0003"]);
    expect(find("q=drones")).toEqual(["st-0002"]); // the kind's label
    expect(find("kind=alpr&action=contract_renewal")).toEqual(["st-0003"]);
    expect(find("id=st-0001")).toEqual(["st-0001"]);
    expect(find("state=VT")).toEqual([]);
    expect(find("q=%25_")).toEqual([]);
  });

  it("ignores a filter value that means nothing, and round-trips the rest", () => {
    expect(find("state=ZZ&kind=toString&action=nope")).toHaveLength(4);
    const f = parseTopicFilter(
      surveillance,
      new URLSearchParams("state=oh&q=a%26b&kind=drone&x=1"),
    );
    expect(topicFilterQuery(surveillance, f)).toBe("state=OH&q=a%26b&kind=drone");
    const blank = parseTopicFilter(tax, new URLSearchParams("kind=none"));
    expect(blank.facets).toEqual(["", null]);
    expect(topicFilterQuery(tax, blank)).toBe("kind=none");
    expect(parseTopicFilter(tax, new URLSearchParams(`q=${"x".repeat(500)}`)).q).toHaveLength(80);
  });

  it("counts items, governments and states, and meetings still to come", () => {
    expect(topicNumbers(data)).toEqual({
      items: 4,
      governments: 2,
      states: 2,
      first: "2026-05-01",
      last: "2026-06-15",
      upcoming: 1,
    });
    expect(facetCounts(data, 0)).toEqual([
      { code: "alpr", items: 3, governments: 1 },
      { code: "drone", items: 1, governments: 1 },
    ]);
    expect(topicAccuracy(check("a"))).toEqual({ pct: "97.0", low: "91.5", high: "99.0" });
  });

  it("downloads the same rows with labels, and a header when nothing matches", () => {
    const [head, ...body] = parseCsv(topicCsv(surveillance, rows));
    expect(head).toEqual(topicCsvColumns(surveillance));
    expect(body).toHaveLength(4);
    expect(body[0]).toContain("License plate readers");
    expect(body[0]).toContain("https://opendataworks.org/g/100001");
    expect(parseCsv(topicCsv(surveillance, []))).toEqual([topicCsvColumns(surveillance)]);
    const formula: TrackerTopic = surveillance;
    const risky = shapeTopicRows(formula, csv(row({ quote: "=HYPERLINK(1)" })));
    expect(topicCsv(formula, risky)).toContain("'=HYPERLINK(1)");
    expect(topicCsvColumns(datacenter)).not.toContain("recorded_outcome");
  });
});
