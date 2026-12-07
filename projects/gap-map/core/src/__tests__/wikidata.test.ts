import { describe, it, expect } from "vitest";
import {
  WikidataLoadError,
  loadWikidataSnapshot,
  normalizeFips,
  parseWikidataCsv,
} from "../wikidata.js";
import { WIKIDATA_QUERY } from "../sources.js";

describe("normalizeFips", () => {
  it.each([
    ["50-48400", "", "5048400"],
    ["2974626", "", "2974626"],
    ["", "01001", "01001"],
    ["12-345", "", null],
    ["", "", null],
  ])("p774=%j p882=%j → %j", (p774, p882, want) => expect(normalizeFips(p774, p882)).toBe(want));
});

describe("parseWikidataCsv", () => {
  it("keeps one row per item and website with a usable FIPS code", () => {
    const rows = parseWikidataCsv(
      [
        "item,website,p774,p882",
        "http://www.wikidata.org/entity/Q127187,https://newfanevt.com,50-48400,",
        "http://www.wikidata.org/entity/Q127187,https://newfanevt.com,5048400,", // same pair twice
        "http://www.wikidata.org/entity/Q1,https://autauga.gov,,01001",
        "http://www.wikidata.org/entity/Q2,ftp://nope,,01003", // not a web URL
        "http://www.wikidata.org/entity/Q3,https://x.gov,12-3,", // malformed code
      ].join("\n"),
    );
    expect(rows).toEqual([
      { qid: "Q127187", website: "https://newfanevt.com", fips: "5048400" },
      { qid: "Q1", website: "https://autauga.gov", fips: "01001" },
    ]);
  });

  it("asks Wikidata for a stable order, so an unchanged answer is not stored twice", () => {
    expect(WIKIDATA_QUERY).toMatch(/ORDER BY \?item \?website/);
  });
});

describe("loadWikidataSnapshot", () => {
  const FILE = [
    "item,website,p774,p882",
    "http://www.wikidata.org/entity/Q1,https://autauga.gov,,01001",
    "http://www.wikidata.org/entity/Q2,https://newfanevt.com,50-48400,",
    "http://www.wikidata.org/entity/Q3,https://x.fl.us,12-11285,",
  ].join("\n");

  function fakes(source = "wikidata") {
    const batches: { sql: string; binds: unknown[] }[][] = [];
    const db = {
      prepare: (sql: string) => ({
        bind: (...binds: unknown[]) => ({
          sql,
          binds,
          first: () => Promise.resolve({ source, r2_key: "sources/wikidata/x.csv" }),
          run: () => Promise.resolve({ meta: { changes: 1 } }),
        }),
      }),
      batch: (stmts: { sql: string; binds: unknown[] }[]) => {
        batches.push(stmts);
        return Promise.resolve(
          stmts.map((s) =>
            s.sql.includes("COUNT(DISTINCT")
              ? { results: [{ n: 3 }], meta: { changes: 0 } }
              : { results: [], meta: { changes: s.sql.includes("website_candidates") ? 2 : 0 } },
          ),
        );
      },
    } as unknown as D1Database;
    const bucket = {
      get: () => Promise.resolve({ text: () => Promise.resolve(FILE) }),
    } as unknown as R2Bucket;
    return { db, bucket, batches };
  }

  it("shapes slices, then proposes FIPS matches once at the end", async () => {
    const { db, bucket, batches } = fakes();
    const first = await loadWikidataSnapshot(db, bucket, 3, { offset: 0, limit: 2 });
    expect(first).toMatchObject({ total: 3, processed: 2, nextOffset: 2, candidatesAdded: 0 });
    expect(batches).toHaveLength(1);
    expect(batches[0]![0]!.binds).toEqual([
      3,
      "Q1",
      "01001",
      "https://autauga.gov",
      3,
      "Q2",
      "5048400",
      "https://newfanevt.com",
    ]);

    const last = await loadWikidataSnapshot(db, bucket, 3, { offset: 2, limit: 2, now: "t" });
    expect(last).toMatchObject({ processed: 1, nextOffset: null, matched: 3, candidatesAdded: 4 });
    const match = batches[2]!;
    expect(match).toHaveLength(3);
    // Guard against the D1 planner trap: governments must stay the outer table.
    for (const s of match) expect(s.sql).toContain("FROM governments g CROSS JOIN src_wikidata w");
    expect(match[0]!.sql).toContain("g.fips_state || g.fips_place");
    expect(match[1]!.sql).toContain("g.fips_state || g.fips_county");
  });

  it("refuses a snapshot from another source", async () => {
    const { db, bucket } = fakes("cisa_dotgov");
    await expect(loadWikidataSnapshot(db, bucket, 1)).rejects.toBeInstanceOf(WikidataLoadError);
  });
});
