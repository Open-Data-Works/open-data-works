import { describe, it, expect } from "vitest";
import { SOURCES, isSourceId, snapshotKey, sha256Hex, storeSourceSnapshot } from "../sources.js";

function fakeDb(latest: Record<string, unknown> | null) {
  const sqls: string[] = [];
  let nextId = 7;
  const db = {
    prepare: (sql: string) => ({
      bind: () => ({
        first: () => {
          sqls.push(sql);
          if (sql.includes("FROM source_snapshots")) return Promise.resolve(latest);
          return Promise.resolve({ id: nextId++ });
        },
      }),
    }),
  } as unknown as D1Database;
  return { db, sqls };
}

function fakeBucket() {
  const puts: { key: string; size: number }[] = [];
  const bucket = {
    head: (key: string) => Promise.resolve(puts.some((p) => p.key === key) ? {} : null),
    put: (key: string, data: ArrayBuffer) => {
      puts.push({ key, size: data.byteLength });
      return Promise.resolve(null);
    },
  } as unknown as R2Bucket;
  return { bucket, puts };
}

const encoded = new TextEncoder().encode("a,b\n1,2\n");
const body = new ArrayBuffer(encoded.byteLength);
new Uint8Array(body).set(encoded);
const okFetch: typeof fetch = () => Promise.resolve(new Response(body, { status: 200 }));
const fixedNow = () => new Date("2026-10-07T12:00:00Z");

describe("SOURCES registry", () => {
  it("every source has an https url, a filename and a description", () => {
    for (const [id, s] of Object.entries(SOURCES)) {
      expect(isSourceId(id)).toBe(true);
      expect(s.url).toMatch(/^https:\/\//);
      expect(s.filename).not.toBe("");
      expect(s.description).not.toBe("");
    }
    expect(isSourceId("nope")).toBe(false);
  });

  it("builds dated R2 keys", () => {
    expect(snapshotKey("census_gus", "2026-10-07T12:00:00Z", "f.zip")).toBe(
      "sources/census_gus/2026-10-07/f.zip",
    );
  });
});

describe("storeSourceSnapshot", () => {
  it("stores a new download in R2 and registers it", async () => {
    const { db, sqls } = fakeDb(null);
    const { bucket, puts } = fakeBucket();
    const snap = await storeSourceSnapshot(db, bucket, "cisa_dotgov", {
      fetchImpl: okFetch,
      now: fixedNow,
    });
    expect(snap.duplicate).toBe(false);
    expect(snap.r2Key).toBe("sources/cisa_dotgov/2026-10-07/current-full.csv");
    expect(snap.sha256).toBe(await sha256Hex(body));
    expect(puts).toEqual([{ key: snap.r2Key, size: body.byteLength }]);
    expect(sqls.some((s) => s.includes("INSERT INTO source_snapshots"))).toBe(true);
  });

  it("does not store a download identical to the newest snapshot", async () => {
    const sha = await sha256Hex(body);
    const { db } = fakeDb({
      id: 3,
      source_url: "u",
      r2_key: "k",
      sha256: sha,
      bytes: 8,
      fetched_at: "t",
    });
    const { bucket, puts } = fakeBucket();
    const snap = await storeSourceSnapshot(db, bucket, "cisa_dotgov", {
      fetchImpl: okFetch,
      now: fixedNow,
    });
    expect(snap).toMatchObject({ duplicate: true, snapshotId: 3 });
    expect(puts).toHaveLength(0);
  });

  it("throws on a failed download and stores nothing", async () => {
    const { db } = fakeDb(null);
    const { bucket, puts } = fakeBucket();
    const failing: typeof fetch = () => Promise.resolve(new Response("no", { status: 503 }));
    await expect(
      storeSourceSnapshot(db, bucket, "census_gus", { fetchImpl: failing }),
    ).rejects.toThrow(/503/);
    expect(puts).toHaveLength(0);
  });
});
