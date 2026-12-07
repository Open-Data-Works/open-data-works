import { describe, it, expect } from "vitest";
import { app } from "../index.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const AUTH = { Authorization: `Bearer ${TEST_ADMIN_KEY}`, "Content-Type": "application/json" };
const KEY = "sources/datacenter_research/2026-12-02/0269e67fd02cd001.pdf";

/** D1 that answers the by-sha and by-key lookups; R2 that records multipart calls. */
function env(found: { bySha?: Record<string, unknown>; byKey?: Record<string, unknown> } = {}) {
  const calls: string[] = [];
  const db = {
    prepare: (sql: string) => ({
      bind: () => ({
        first: () =>
          Promise.resolve(
            (sql.includes("sha256 = ?")
              ? found.bySha
              : sql.includes("r2_key = ?")
                ? found.byKey
                : null) ?? null,
          ),
      }),
    }),
  } as unknown as D1Database;
  const bucket = {
    head: () => Promise.resolve(null),
    createMultipartUpload: (key: string) => {
      calls.push(`create ${key}`);
      return Promise.resolve({ uploadId: "up-1", key });
    },
    resumeMultipartUpload: (key: string, uploadId: string) => ({
      uploadPart: (n: number, data: ArrayBuffer) => {
        calls.push(`part ${key} ${uploadId} ${n} ${data.byteLength}`);
        return Promise.resolve({ partNumber: n, etag: "e1" });
      },
      abort: () => {
        calls.push(`abort ${key} ${uploadId}`);
        return Promise.resolve();
      },
    }),
  } as unknown as R2Bucket;
  return {
    env: { ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256, GAPMAP_DB: db, SOURCES: bucket },
    calls,
  };
}

const begin = {
  source: "datacenter_research",
  source_url:
    "https://washingtonmi.api.civicclerk.com/v1/Meetings/GetMeetingFileStream(fileId=3695,plainText=false)",
  filename: "0269e67fd02cd001.pdf",
  sha256: "0269e67fd02cd00172558080c0b9bdf9b2556e6115bdb0c02d3bef0ae2f95218",
  bytes: 212700,
  fetched_at: "2026-12-02T18:26:29Z",
  content_type: "application/pdf",
};
const post = (body: unknown, headers: Record<string, string> = AUTH) => ({
  method: "POST",
  headers,
  body: JSON.stringify(body),
});

describe("research archive routes", () => {
  it("requires the admin key", async () => {
    const { env: e, calls } = env();
    const res = await app.request("/admin/research-archive/begin", post(begin, {}), e);
    expect(res.status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("begins an upload keyed by the fetch date", async () => {
    const { env: e, calls } = env();
    const res = await app.request("/admin/research-archive/begin", post(begin), e);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ duplicate: false, r2Key: KEY, uploadId: "up-1" });
    expect(calls).toEqual([`create ${KEY}`]);
  });

  it("refuses a source outside the archive with 400", async () => {
    const { env: e, calls } = env();
    const res = await app.request(
      "/admin/research-archive/begin",
      post({ ...begin, source: "census_gus" }),
      e,
    );
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("datacenter_research");
    expect(calls).toEqual([]);
  });

  it("begins a tax-incentives upload named by topic, under its own source", async () => {
    const { env: e, calls } = env();
    const byTopic: Record<string, unknown> = { ...begin };
    delete byTopic["source"];
    const res = await app.request(
      "/admin/research-archive/begin",
      post({ ...byTopic, topic: "tax_incentives" }),
      e,
    );
    expect(res.status).toBe(200);
    const key = "sources/tax_incentives_research/2026-12-02/0269e67fd02cd001.pdf";
    expect(await res.json()).toEqual({ duplicate: false, r2Key: key, uploadId: "up-1" });
    // The key begin hands back is one the part, complete and abort routes take.
    const part = await app.request(
      `/admin/research-archive/part?key=${encodeURIComponent(key)}&upload_id=up-1&part=1`,
      { method: "PUT", headers: { Authorization: AUTH.Authorization }, body: new Uint8Array(3) },
      e,
    );
    expect(part.status).toBe(200);
    expect(calls).toEqual([`create ${key}`, `part ${key} up-1 1 3`]);
  });

  it("refuses an unknown topic, or a source that is not the topic's, with 400", async () => {
    const { env: e, calls } = env();
    const unknown = await app.request(
      "/admin/research-archive/begin",
      post({ ...begin, topic: "zoning" }),
      e,
    );
    expect(unknown.status).toBe(400);
    expect(await unknown.text()).toContain("energy_siting");
    const clash = await app.request(
      "/admin/research-archive/begin",
      post({ ...begin, topic: "opioid_settlements" }), // begin's source is datacenter_research
      e,
    );
    expect(clash.status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("reports a file already stored as a duplicate", async () => {
    const { env: e, calls } = env({ bySha: { id: 5, r2_key: KEY } });
    const res = await app.request("/admin/research-archive/begin", post(begin), e);
    expect(await res.json()).toEqual({ duplicate: true, snapshotId: 5, r2Key: KEY });
    expect(calls).toEqual([]);
  });

  it("answers 409 when another file holds the key", async () => {
    const { env: e, calls } = env({ byKey: { id: 6 } });
    const res = await app.request("/admin/research-archive/begin", post(begin), e);
    expect(res.status).toBe(409);
    expect(await res.text()).toContain("never replaced");
    expect(calls).toEqual([]);
  });

  it("stores a part and aborts", async () => {
    const { env: e, calls } = env();
    const q = `key=${encodeURIComponent(KEY)}&upload_id=up-1`;
    const part = await app.request(
      `/admin/research-archive/part?${q}&part=1`,
      { method: "PUT", headers: { Authorization: AUTH.Authorization }, body: new Uint8Array(10) },
      e,
    );
    expect(part.status).toBe(200);
    expect(await part.json()).toEqual({ partNumber: 1, etag: "e1" });
    const abort = await app.request(
      "/admin/research-archive/abort",
      post({ key: KEY, upload_id: "up-1" }),
      e,
    );
    expect(abort.status).toBe(200);
    expect(calls).toEqual([`part ${KEY} up-1 1 10`, `abort ${KEY} up-1`]);
  });

  it("refuses a part for a key outside the archive", async () => {
    const { env: e, calls } = env();
    const res = await app.request(
      "/admin/research-archive/part?key=sources/census_gus/2026-12-03/x.zip&upload_id=u&part=1",
      { method: "PUT", headers: { Authorization: AUTH.Authorization }, body: new Uint8Array(1) },
      e,
    );
    expect(res.status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("refuses a complete without parts", async () => {
    const { env: e } = env();
    const res = await app.request(
      "/admin/research-archive/complete",
      post({ key: KEY, upload_id: "up-1", parts: [] }),
      e,
    );
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("parts");
  });
});
