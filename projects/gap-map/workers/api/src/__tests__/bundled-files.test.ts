import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sha256Hex } from "@gap-map/core";

const FILE = JSON.stringify({
  source: "epa_npdes",
  governments: { "1": [["WI0000001", "ACME HOME", "ACME", 3, 1, 1]] },
  others: {},
});
const data = new TextEncoder().encode(FILE).buffer as ArrayBuffer;
const KEY = "sources/epa_npdes_built/2026-12-23/wastewater-000000000000.json";

/** A database whose list of removed records holds these permits; `down` makes it fail. */
const listing = (permits: string[] = [], down = false) =>
  ({
    prepare: () => ({
      bind: () => ({
        all: () =>
          down
            ? Promise.reject(new Error("D1 down"))
            : Promise.resolve({
                results: permits.map((p) => ({ subject_id: `permit:${p}`, ran_at: "2026-12-24" })),
              }),
      }),
    }),
  }) as unknown as D1Database;

/** The api's files with a pin for FILE, on a bucket that holds `stored`. */
async function files(stored: ArrayBuffer | null, db: D1Database = listing()) {
  vi.doMock("../data/wastewater-file.json", async () => ({
    default: { r2_key: KEY, sha256: await sha256Hex(data), bytes: data.byteLength },
  }));
  const get = vi.fn((_key: string) =>
    Promise.resolve(stored && { arrayBuffer: () => Promise.resolve(stored) }),
  );
  const { bundledFiles } = await import("../bundled-files.js");
  const read = (GAPMAP_DB: D1Database) =>
    bundledFiles({ SOURCES: { get } as unknown as R2Bucket, GAPMAP_DB });
  return { get, read, files: await read(db) };
}

describe("bundledFiles", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  it("reads the sewage plants from R2 by the pinned key", async () => {
    const r = await files(data);
    expect(r.get).toHaveBeenCalledWith(KEY);
    expect(r.files.wastewater).toMatchObject({ source: "epa_npdes" });
    expect(r.files.bridges).toMatchObject({ source: "fhwa_nbi" });
  });

  it("leaves them out, and keeps the rest, when the file is missing or not the pinned one", async () => {
    expect(Object.keys((await files(null)).files)).toEqual([
      "bridges",
      "grants",
      "turnout",
      "libraries",
      "hud",
      "electric",
      "transit",
      "property_tax",
      "pensions",
      "census_pensions",
      "california_returns",
    ]);
    vi.resetModules();
    const other = new TextEncoder().encode(FILE.replace("npdes", "npdez")).buffer as ArrayBuffer;
    expect(Object.keys((await files(other)).files)).toEqual([
      "bridges",
      "grants",
      "turnout",
      "libraries",
      "hud",
      "electric",
      "transit",
      "property_tax",
      "pensions",
      "census_pensions",
      "california_returns",
    ]);
  });

  it("masks a permit as soon as it is listed, and shows it again when lifted", async () => {
    const { read, files: before } = await files(data);
    expect(JSON.stringify(before.wastewater)).toContain("ACME");
    const listed = (await read(listing(["WI0000001"]))).wastewater;
    expect(JSON.stringify(listed)).not.toContain("ACME");
    expect(listed!.governments["1"]![0]![0]).toBe("WI0000001");
    expect(JSON.stringify((await read(listing())).wastewater)).toContain("ACME");
  });

  it("shows no sewage plants when the list of removed names cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(Object.keys((await files(data, listing([], true))).files)).toEqual([
      "bridges",
      "grants",
      "turnout",
      "libraries",
      "hud",
      "electric",
      "transit",
      "property_tax",
      "pensions",
      "census_pensions",
      "california_returns",
    ]);
  });

  it("checks every pinned file (completeness)", async () => {
    vi.doUnmock("../data/wastewater-file.json");
    const { STORED_FILES } = await import("../bundled-files.js");
    const pins = readdirSync(fileURLToPath(new URL("../data", import.meta.url).href))
      .filter((f) => f.endsWith("-file.json"))
      .map((f) => f.replace("-file.json", ""));
    expect(Object.keys(STORED_FILES).sort()).toEqual(pins.sort());
  });

  it("keeps the file with holders' names out of the repository", () => {
    expect(
      existsSync(fileURLToPath(new URL("../data/wastewater.json", import.meta.url).href)),
    ).toBe(false);
  });
});
