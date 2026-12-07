import { describe, it, expect } from "vitest";
import {
  DIRECTORY_OUTCOMES,
  DIRECTORY_SOURCE,
  MAX_DIRECTORY_ROWS,
  countyKey,
  indexDirectoryGovernments,
  loadDirectoryRows,
  matchDirectoryRow,
  parseDirectoryRows,
  storeUploadedSnapshot,
  DirectoryLoadError,
  type DirectoryGovernment,
} from "../directory.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const gov = (
  id: string,
  name: string,
  county: string,
  gov_type = "township",
): DirectoryGovernment => ({ id, name, gov_type, state: "MI", county_name: county });

const GOVS = [
  gov("1", "TOWNSHIP OF WASHINGTON", "MACOMB"),
  gov("2", "TOWNSHIP OF WASHINGTON", "GRATIOT"),
  gov("3", "CHARTER TOWNSHIP OF CANTON", "WAYNE"),
  gov("4", "CITY OF CANTON", "WAYNE", "municipal"),
  gov("5", "TOWNSHIP OF ST JOSEPH", "BERRIEN"),
];
const index = indexDirectoryGovernments(GOVS);

describe("countyKey", () => {
  it.each([
    ["MACOMB", "macomb"],
    ["Macomb County", "macomb"],
    ["St. Joseph Co.", "stjoseph"],
    ["Saint Joseph", "stjoseph"],
    ["DE KALB", "dekalb"],
    ["DeKalb County", "dekalb"],
  ])("%s → %s", (raw, want) => expect(countyKey(raw)).toBe(want));
});

describe("matchDirectoryRow", () => {
  const row = (name: string, county: string) => ({ name, county, website: "https://x.org/" });
  it("tells same-named townships apart by county", () => {
    expect(matchDirectoryRow(row("Washington Township", "Macomb"), index)).toEqual({
      kind: "matched",
      governmentId: "1",
    });
    expect(matchDirectoryRow(row("Washington Twp", "Gratiot County"), index)).toEqual({
      kind: "matched",
      governmentId: "2",
    });
  });
  it("matches a charter township however the directory writes it", () => {
    for (const name of ["Canton Charter Township", "Charter Township of Canton", "Canton Township"])
      expect(matchDirectoryRow(row(name, "Wayne"), index)).toEqual({
        kind: "matched",
        governmentId: "3",
      });
  });
  it("reads a township listed by its board or trustees as the township", () => {
    for (const name of [
      "Washington Township Board",
      "Washington Township Trustees",
      "Washington Township Board of Trustees",
      "Washington Twp Supervisors",
      "Washington Township Information",
    ])
      expect(matchDirectoryRow(row(name, "Macomb"), index)).toEqual({
        kind: "matched",
        governmentId: "1",
      });
    // The county still decides, and an office word alone matches nothing.
    expect(matchDirectoryRow(row("Washington Township Board", "Wayne"), index)).toEqual({
      kind: "unmatched",
    });
    expect(matchDirectoryRow(row("Board", "Macomb"), index)).toEqual({ kind: "unmatched" });
  });
  it("does not confuse a township with the city of the same name", () => {
    expect(matchDirectoryRow(row("City of Canton", "Wayne"), index)).toEqual({
      kind: "matched",
      governmentId: "4",
    });
  });
  it("tries each county of a place listed in several", () =>
    expect(matchDirectoryRow(row("Washington Township", "Kent, Macomb"), index)).toEqual({
      kind: "matched",
      governmentId: "1",
    }));
  it("matches a row without a county only by a name unique in the state", () => {
    expect(matchDirectoryRow(row("Charter Township of Canton", ""), index)).toEqual({
      kind: "matched",
      governmentId: "3",
    });
    expect(matchDirectoryRow(row("Washington Township", ""), index).kind).toBe("ambiguous");
  });
  it("folds Saint/St.", () =>
    expect(matchDirectoryRow(row("Saint Joseph Township", "Berrien"), index).kind).toBe("matched"));
  it("matches a municipality by its bare name, never a township or county", () => {
    expect(matchDirectoryRow(row("Canton", "Wayne"), index)).toEqual({
      kind: "matched",
      governmentId: "4",
    });
  });
  it("matches a municipality whatever type word the directory gives it", () => {
    const alba = indexDirectoryGovernments([
      { id: "10", name: "TOWN OF ALBA", gov_type: "municipal", state: "TX", county_name: "WOOD" },
    ]);
    expect(matchDirectoryRow(row("City of Alba", "Wood, Rains"), alba)).toEqual({
      kind: "matched",
      governmentId: "10",
    });
  });
  it("leaves a township's bare name or a wrong county unmatched", () => {
    expect(matchDirectoryRow(row("Washington", "Macomb"), index).kind).toBe("unmatched");
    expect(matchDirectoryRow(row("Washington Township", "Kent"), index).kind).toBe("unmatched");
  });
  it("settles a town/township tie by the exact Census name", () => {
    const tie = indexDirectoryGovernments([
      { id: "6", name: "TOWN OF ALBION", gov_type: "municipal", state: "IN", county_name: "NOBLE" },
      {
        id: "7",
        name: "TOWNSHIP OF ALBION",
        gov_type: "township",
        state: "IN",
        county_name: "NOBLE",
      },
    ]);
    expect(matchDirectoryRow(row("Town of Albion", "Noble"), tie)).toEqual({
      kind: "matched",
      governmentId: "6",
    });
    expect(matchDirectoryRow(row("Albion Township", "Noble"), tie)).toEqual({
      kind: "matched",
      governmentId: "7",
    });
  });
  it("reports two governments with the same county and name as ambiguous", () => {
    const dup = indexDirectoryGovernments([
      gov("8", "TOWNSHIP OF UNION", "KENT"),
      gov("9", "TOWNSHIP OF UNION", "KENT"),
    ]);
    expect(matchDirectoryRow(row("Union Township", "Kent"), dup)).toEqual({
      kind: "ambiguous",
      governmentIds: ["8", "9"],
    });
  });
});

describe("parseDirectoryRows", () => {
  it("accepts rows and keeps an optional ref", () =>
    expect(
      parseDirectoryRows([{ name: "A Township", county: "Kent", website: "a.org", ref: "p1#3" }]),
    ).toEqual({
      ok: true,
      rows: [{ name: "A Township", county: "Kent", website: "a.org", ref: "p1#3" }],
    }));
  it.each([
    ["not an array", /array/],
    [[{ name: "A", county: "Kent" }], /website/],
    [[{ name: "A", county: "Kent", website: null }], /website/],
    [Array.from({ length: MAX_DIRECTORY_ROWS + 1 }, () => ({})), /at most/],
  ])("rejects %j", (raw, message) => {
    const r = parseDirectoryRows(raw);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(message);
  });
});

type Stmt = { sql: string; binds: unknown[] };
function fakeDb(snapshotSource: string | null, existingUrls: string[] = []) {
  const stmts: Stmt[] = [];
  let next = 900;
  const db = {
    prepare: (sql: string) => {
      const stmt: Stmt = { sql, binds: [] };
      const api = {
        bind: (...b: unknown[]) => {
          stmt.binds = b;
          stmts.push(stmt);
          return api;
        },
        first: () =>
          Promise.resolve(
            sql.includes("SELECT source FROM source_snapshots")
              ? snapshotSource
                ? { source: snapshotSource }
                : null
              : sql.includes("WHERE source = ? AND sha256")
                ? null
                : sql.includes("INSERT INTO source_snapshots")
                  ? { id: 77 }
                  : null,
          ),
        all: () =>
          Promise.resolve({
            results: sql.includes("FROM governments")
              ? GOVS
              : sql.includes("INSERT INTO website_candidates")
                ? existingUrls.includes(stmt.binds[1] as string)
                  ? []
                  : [{ id: next++ }]
                : [],
          }),
      };
      return api;
    },
    batch: (list: { all: () => Promise<{ results: unknown[] }> }[]) =>
      Promise.all(list.map((s) => s.all())),
  } as unknown as D1Database;
  return { db, stmts };
}

describe("loadDirectoryRows", () => {
  const rows = [
    { name: "Washington Township", county: "Macomb", website: "washingtontwp.org", ref: "42" },
    { name: "Canton Charter Township", county: "Wayne", website: "https://www.canton-mi.org/" },
    { name: "Nowhere Township", county: "Kent", website: "https://nowhere.org/" },
    { name: "Washington Township", county: "Gratiot", website: "not a url" },
  ];

  it("proposes matched rows as directory candidates of the snapshot's state", async () => {
    const { db, stmts } = fakeDb("directory_mi_townships", ["https://www.canton-mi.org/"]);
    const r = await loadDirectoryRows(db, 77, rows, new Date("2026-10-10T00:00:00Z"));
    expect(r.counts).toEqual({
      proposed: 1,
      duplicate: 1,
      absent: 0,
      absent_duplicate: 0,
      ambiguous: 0,
      unmatched: 1,
      invalid_url: 1,
    });
    const govQuery = stmts.find((s) => s.sql.includes("FROM governments"))!;
    expect(govQuery.binds).toEqual(["MI"]);
    const insert = stmts.find((s) => s.sql.includes("INSERT INTO website_candidates"))!;
    expect(insert.binds).toEqual([
      "1",
      "http://washingtontwp.org/",
      DIRECTORY_SOURCE,
      "snapshot:77:42",
      "2026-10-10T00:00:00.000Z",
    ]);
    expect(r.samples.map((s) => s.outcome).sort()).toEqual(["invalid_url", "unmatched"]);
  });

  it("refuses a snapshot that is not a directory", async () => {
    await expect(loadDirectoryRows(fakeDb("cisa_dotgov").db, 77, rows)).rejects.toThrow(
      DirectoryLoadError,
    );
    await expect(loadDirectoryRows(fakeDb(null).db, 77, rows)).rejects.toThrow(/unknown/);
  });

  it("only emits outcomes the vocabulary lists", async () => {
    const r = await loadDirectoryRows(fakeDb("directory_mi_townships").db, 77, rows);
    for (const k of Object.keys(r.counts))
      expect(DIRECTORY_OUTCOMES as readonly string[]).toContain(k);
  });
});

describe("loadDirectoryRows, listed without a website (real SQL)", () => {
  async function setup() {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [
      { id: "1", name: "TOWNSHIP OF WASHINGTON", state: "MI", county: "MACOMB" },
      { id: "2", name: "TOWNSHIP OF SHELBY", state: "MI", county: "MACOMB", status: "found" },
    ]);
    sqlite
      .prepare(
        `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
         VALUES (5, 'directory_mi_townships', 'x', 'k5', 's5', 1, '2026-10-10')`,
      )
      .all();
    const status = (id: string) =>
      sqlite
        .prepare(
          `SELECT COALESCE((SELECT status FROM government_websites WHERE government_id = ?1), 'unresolved') s`,
        )
        .get(id)?.s;
    return { db, sqlite, status };
  }
  const blank = [
    { name: "Washington Township", county: "Macomb", website: "", ref: "w" },
    { name: "Shelby Township", county: "Macomb", website: " " },
  ];

  it("records an absence per matched row and marks the government none_found", async () => {
    const { db, sqlite, status } = await setup();
    const r = await loadDirectoryRows(db, 5, blank, new Date("2026-10-10T00:00:00Z"));
    expect(r.counts).toMatchObject({ absent: 2, proposed: 0 });
    expect(r.contradicted).toBe(1);
    expect(r.statusChanged).toBe(1);
    expect(status("1")).toBe("none_found");
    expect(status("2")).toBe("found");
    expect(
      sqlite
        .prepare(
          `SELECT publisher, source, source_ref FROM website_absences WHERE government_id = '1'`,
        )
        .get(),
    ).toEqual({
      publisher: "directory_mi_townships",
      source: DIRECTORY_SOURCE,
      source_ref: "snapshot:5:w",
    });
  });

  it("is re-runnable: the same directory says it once", async () => {
    const { db } = await setup();
    await loadDirectoryRows(db, 5, blank);
    const again = await loadDirectoryRows(db, 5, blank);
    expect(again.counts).toMatchObject({ absent: 0, absent_duplicate: 2 });
    expect(again.statusChanged).toBe(0);
  });
});

describe("storeUploadedSnapshot", () => {
  it("stores the file raw under its source and date", async () => {
    const puts: string[] = [];
    const bucket = {
      put: (key: string) => {
        puts.push(key);
        return Promise.resolve(null);
      },
    } as unknown as R2Bucket;
    const data = new TextEncoder().encode("<html>directory</html>").buffer as ArrayBuffer;
    const r = await storeUploadedSnapshot(
      fakeDb(null).db,
      bucket,
      {
        source: "directory_mi_townships",
        sourceUrl: "https://example.org/dir",
        filename: "dir.html",
        contentType: "text/html",
      },
      data,
      new Date("2026-10-10T00:00:00Z"),
    );
    expect(r).toMatchObject({ snapshotId: 77, duplicate: false, bytes: data.byteLength });
    expect(puts).toEqual(["sources/directory_mi_townships/2026-10-10/dir.html"]);
  });

  it("never overwrites a stored file: a second file of that name that day goes beside it", async () => {
    const { db } = await migratedD1();
    const puts: string[] = [];
    const bucket = {
      put: (key: string) => {
        puts.push(key);
        return Promise.resolve(null);
      },
    } as unknown as R2Bucket;
    const input = {
      source: "directory_ga_wikipedia",
      sourceUrl: "https://example.org/dir",
      filename: "ga.json",
      contentType: "application/json",
    };
    const day = new Date("2026-10-11T08:00:00Z");
    const file = (t: string) => new TextEncoder().encode(t).buffer as ArrayBuffer;
    const first = await storeUploadedSnapshot(db, bucket, input, file("{}"), day);
    const second = await storeUploadedSnapshot(db, bucket, input, file('{"pages":[1]}'), day);
    expect(second.snapshotId).not.toBe(first.snapshotId);
    expect(first.r2Key).toBe("sources/directory_ga_wikipedia/2026-10-11/ga.json");
    expect(second.r2Key).toMatch(
      /^sources\/directory_ga_wikipedia\/2026-10-11\/[0-9a-f]{12}-ga\.json$/,
    );
    expect(new Set(puts).size).toBe(2);
  });
});
