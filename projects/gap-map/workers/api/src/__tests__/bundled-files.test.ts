import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sha256Hex } from "@gap-map/core";

const FILE = JSON.stringify({ source: "epa_npdes", governments: {}, others: {} });
const data = new TextEncoder().encode(FILE).buffer as ArrayBuffer;
const KEY = "sources/epa_npdes_built/2026-12-23/wastewater-000000000000.json";

/** The api's files with a pin for FILE, on a bucket that holds `stored`. */
async function files(stored: ArrayBuffer | null) {
  vi.doMock("../data/wastewater-file.json", async () => ({
    default: { r2_key: KEY, sha256: await sha256Hex(data), bytes: data.byteLength },
  }));
  const get = vi.fn((_key: string) =>
    Promise.resolve(stored && { arrayBuffer: () => Promise.resolve(stored) }),
  );
  const { bundledFiles } = await import("../bundled-files.js");
  return { get, files: await bundledFiles({ SOURCES: { get } as unknown as R2Bucket }) };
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
    expect(Object.keys((await files(null)).files)).toEqual(["bridges", "grants"]);
    vi.resetModules();
    const other = new TextEncoder().encode(FILE.replace("npdes", "npdez")).buffer as ArrayBuffer;
    expect(Object.keys((await files(other)).files)).toEqual(["bridges", "grants"]);
  });

  it("keeps the file with holders' names out of the repository", () => {
    expect(
      existsSync(fileURLToPath(new URL("../data/wastewater.json", import.meta.url).href)),
    ).toBe(false);
  });
});
