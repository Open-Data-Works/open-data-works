import { describe, it, expect } from "vitest";
import { SOURCES, isSourceId, snapshotKey, sha256Hex, storeSourceSnapshot } from "../sources.js";
import { noRobots, noSleep } from "./polite-test.js";

function fakeDb(latest: Record<string, unknown> | null) {
  const sqls: string[] = [];
  const bound: unknown[] = [];
  let nextId = 7;
  const db = {
    prepare: (sql: string) => ({
      bind: (...values: unknown[]) => ({
        first: () => {
          sqls.push(sql);
          bound.push(...values);
          if (sql.includes("FROM source_snapshots")) return Promise.resolve(latest);
          return Promise.resolve({ id: nextId++ });
        },
      }),
    }),
  } as unknown as D1Database;
  return { db, sqls, bound };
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
  it("stores nothing the publisher's robots.txt closes, and names the rule", async () => {
    const { db, bound } = fakeDb(null);
    const { bucket, puts } = fakeBucket();
    const asked: string[] = [];
    const fetchImpl = ((url: string) => {
      asked.push(url);
      return Promise.resolve(new Response("User-agent: *\nDisallow: /sparql\n"));
    }) as unknown as typeof fetch;
    await expect(
      storeSourceSnapshot(db, bucket, "wikidata", { fetchImpl, sleep: noSleep }),
    ).rejects.toThrow("Disallow: /sparql");
    expect(asked).toEqual(["https://query.wikidata.org/robots.txt"]);
    expect(puts).toEqual([]);
    expect(bound).toEqual(expect.arrayContaining(["fetch_failed", "robots_disallowed"]));
  });

  it("stores a new download in R2 and registers it", async () => {
    const { db, sqls } = fakeDb(null);
    const { bucket, puts } = fakeBucket();
    const snap = await storeSourceSnapshot(db, bucket, "cisa_dotgov", {
      fetchImpl: okFetch,
      sleep: noSleep,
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
      sleep: noSleep,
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
      storeSourceSnapshot(db, bucket, "census_gus", {
        fetchImpl: noRobots(failing),
        sleep: noSleep,
      }),
    ).rejects.toThrow(/failed: HTTP 503/);
    // robots.txt answers so itself: the file is not asked for, and the reason says which it was.
    for (const [status, why] of [
      [503, /robots.txt keeps us out of .*: it answered 503/],
      [429, /failed: its robots.txt answered HTTP 429/],
    ] as const)
      await expect(
        storeSourceSnapshot(db, bucket, "census_gus", {
          fetchImpl: () => Promise.resolve(new Response("no", { status })),
          sleep: noSleep,
        }),
      ).rejects.toThrow(why);
    expect(puts).toHaveLength(0);
  });
});
