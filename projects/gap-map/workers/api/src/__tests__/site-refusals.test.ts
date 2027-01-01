import { REFUSAL_RETRY_DAYS } from "@gap-map/core";
import { beforeEach, describe, expect, it } from "vitest";
import { app, SiteRefusals, type Env } from "../index.js";

interface Sqlite {
  prepare(sql: string): { all(...args: unknown[]): Record<string, unknown>[] };
}
let sqlite: Sqlite;
let kept: string[];
let refusals: SiteRefusals;
let env: Env;

beforeEach(async () => {
  const path = "../../../../scripts/lib/local-d1.mjs"; // plain JS, no types
  const { localD1 } = (await import(/* @vite-ignore */ path)) as {
    localD1: () => { db: D1Database; sqlite: Sqlite };
  };
  const d1 = localD1();
  sqlite = d1.sqlite;
  kept = [];
  const bucket = { put: (key: string) => Promise.resolve(void kept.push(key)) };
  env = { GAPMAP_DB: d1.db, SOURCES: bucket as unknown as R2Bucket };
  refusals = new SiteRefusals({} as ExecutionContext, env);
});
const noted = () =>
  sqlite
    .prepare(
      "SELECT subject_id, method, status, detail FROM flow_runs WHERE flow = 'site_refusal' ORDER BY id",
    )
    .all()
    .map((r) => ({ ...r, detail: JSON.parse(String(r["detail"])) as unknown }));

describe("SiteRefusals, for our other Workers", () => {
  it("names the sites that refused either reader, until their wait is over", async () => {
    const at = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const refuse = (host: string, method: string, when: string) =>
      sqlite
        .prepare(
          `INSERT INTO flow_runs (flow, subject_id, method, status, ran_at)
           VALUES ('site_refusal', ?, ?, 'refused', ?)`,
        )
        .all(host, method, when);
    refuse("a.example", "worker", at(1));
    refuse("b.example", "outside", at(1));
    refuse("c.example", "worker", at(REFUSAL_RETRY_DAYS + 1));
    expect(await refusals.refusing()).toEqual(["a.example", "b.example"]);
  });

  it("names a portal that refused a meeting loader", async () => {
    const at = new Date(Date.now() - 86_400_000).toISOString();
    const url = "https://sample.portal.example/Calendar";
    sqlite.prepare("PRAGMA foreign_keys = OFF").all();
    sqlite
      .prepare(
        `INSERT INTO meeting_sources (id, government_id, website_candidate_id, platform, tenant,
           portal_url, last_fetched_at, last_outcome, created_at)
         VALUES (7, '1', 1, 'iqm2', 'sample', ?, ?, 'fetch_failed', ?)`,
      )
      .all(url, at, at);
    sqlite
      .prepare(
        `INSERT INTO flow_runs (flow, subject_id, status, failure_reason, detail, ran_at)
         VALUES ('meetings_load', 'meeting_source:7', 'fetch_failed', 'wall_403', ?, ?)`,
      )
      .all(JSON.stringify({ url }), at);
    expect(await refusals.refusing()).toEqual(["sample.portal.example"]);
  });

  it("writes a refusal down for every reader, and keeps a page its status does not explain", async () => {
    await refusals.note({ url: "https://www.a.example/x", status: 403 });
    await refusals.note({ url: "https://b.example/x", status: 200, body: "Just a moment" });
    await refusals.note({ url: "https://c.example/x", status: 200, byHeader: true });
    expect(noted()).toMatchObject([
      {
        subject_id: "a.example",
        method: "worker",
        status: "refused",
        detail: { http_status: 403 },
      },
      { subject_id: "b.example", detail: { http_status: 200, wall_r2_key: kept[0] } },
      { subject_id: "c.example", detail: { challenge_header: true } },
    ]);
    expect(kept).toHaveLength(1);
    expect(await refusals.refusing()).toEqual(["a.example", "b.example", "c.example"]);
  });

  it("is not on the public api", async () => {
    for (const path of ["/refusing", "/v1/refusing", "/site-refusals", "/SiteRefusals"])
      expect((await app.request(path, {}, env)).status, path).toBe(404);
  });
});
