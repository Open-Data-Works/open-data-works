import { describe, expect, it } from "vitest";
import {
  NIGHTLY_FORMATS,
  NIGHTLY_PACKS,
  buildNightlyManifest,
  nightlyZipName,
  type NightlyFileInfo,
} from "../nightly-fingerprint.js";
import {
  ZENODO_FILES,
  zenodoContentHash,
  zenodoDecision,
  zenodoMetadata,
  type ZenodoState,
} from "../zenodo.js";

const hex = (c: string) => c.repeat(64);
function manifest(content = "a", builtAt = "2026-12-14T04:50:00Z") {
  const files: NightlyFileInfo[] = NIGHTLY_PACKS.flatMap((p) =>
    NIGHTLY_FORMATS.map((format) => ({
      name: nightlyZipName(p.id, format),
      pack: p.id,
      format,
      rows: 5,
      tables: [],
      bytes: 9,
      sha256: hex("f"),
      content_sha256: hex(content),
    })),
  );
  return buildNightlyManifest({
    builtAt,
    files,
    fingerprint: {
      directory: {},
      meetings: {},
      finance: {},
      officials: {},
      links: {},
      jobs: {},
      permits: {},
      water: {},
      opioid: {},
    },
  });
}

describe("ZENODO_FILES", () => {
  it("leaves out the officials files: a deposit cannot be taken back", () => {
    expect(ZENODO_FILES.filter((n) => /officials/.test(n))).toEqual([]);
    expect(ZENODO_FILES).toContain("odw-meetings-csv.zip");
    expect(ZENODO_FILES).toContain("manifest.json");
  });
});

describe("zenodo", () => {
  it("hashes the data, not the zip or the build date", async () => {
    expect(await zenodoContentHash(manifest("a"))).toBe(
      await zenodoContentHash(manifest("a", "2027-01-01T00:00:00Z")),
    );
    expect(await zenodoContentHash(manifest("a"))).not.toBe(await zenodoContentHash(manifest("b")));
  });

  it("deposits first, skips unchanged data, deposits changed data, and waits for a build", async () => {
    const m = manifest("a");
    expect((await zenodoDecision(null, m)).deposit).toBe(true);
    const state: ZenodoState = {
      concept_doi: "10.5281/zenodo.1",
      version_doi: "10.5281/zenodo.2",
      latest_id: 2,
      record_url: "https://zenodo.org/records/2",
      deposited_at: "2026-11-01T06:00:00Z",
      build_date: "2026-10-31",
      content_hash: await zenodoContentHash(m),
    };
    const same = await zenodoDecision(state, manifest("a", "2026-12-20T04:50:00Z"));
    expect(same.deposit).toBe(false);
    expect(same.reason).toContain("10.5281/zenodo.2");
    expect((await zenodoDecision(state, manifest("b"))).deposit).toBe(true);
    expect((await zenodoDecision(state, null)).deposit).toBe(false);
  });

  it("describes the version with its build date, counts and the two licenses", () => {
    const md = zenodoMetadata(manifest(), "2026-12-14");
    expect(md).toMatchObject({
      upload_type: "dataset",
      access_right: "open",
      license: "cc-by-4.0",
      version: "2026-12-14",
      publication_date: "2026-12-14",
    });
    expect(String(md["description"])).toContain(
      "Every value traces to its source. The officials files",
    );
    expect(String(md["description"])).toContain("CC0");
    expect(String(md["description"])).toContain("5 directory rows");
  });
});
