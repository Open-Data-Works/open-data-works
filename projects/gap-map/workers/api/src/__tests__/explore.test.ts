import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

const core = vi.hoisted(() => ({
  countMatches: vi.fn(),
  fetchExploreRows: vi.fn(),
  createExportRequest: vi.fn(),
  getExportDownload: vi.fn(),
  processNextExport: vi.fn(),
  purgeExports: vi.fn(),
}));
vi.mock("@gap-map/core", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  ...core,
}));

import { EXPLORE_INSTANT_MAX } from "@gap-map/core";
import app, { app as honoApp, type Env } from "../index.js";
import { resetSharedAnswers } from "../shared-answers.js";
import { resetPublicLimits } from "../middleware/public-limit.js";
import { redactEmails } from "../index.js";
import {
  EXPLORE_COUNT_PER_MINUTE,
  EXPLORE_DOWNLOAD_PER_MINUTE,
  EXPLORE_REQUEST_PER_MINUTE,
} from "../routes/explore.js";

const mailer = { send: vi.fn() };
const bucket = {} as R2Bucket;
const base = { GAPMAP_DB: {} as D1Database, SOURCES: {} as R2Bucket } satisfies Env;
const full: Env = { ...base, EXPORTS: bucket, EMAIL: mailer };
const get = async (path: string, env: Env = base, ip = "1.1.1.1"): Promise<Response> =>
  honoApp.request(path, { headers: { "cf-connecting-ip": ip } }, env);
const post = (body: unknown, env: Env = full, ip = "1.1.1.1") =>
  honoApp.request(
    "/v1/explore/requests",
    {
      method: "POST",
      headers: { "cf-connecting-ip": ip, "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    },
    env,
  );

beforeEach(() => {
  resetSharedAnswers();
  resetPublicLimits();
  vi.resetAllMocks();
});

describe("GET /v1/explore/options and /count", () => {
  it("serves the registries and says whether emailed exports work", async () => {
    const off = await (
      await get("/v1/explore/options")
    ).json<{ emailed_exports: boolean; states: unknown[] }>();
    expect(off.emailed_exports).toBe(false);
    expect(off.states.length).toBeGreaterThan(50);
    const on = await (await get("/v1/explore/options", full)).json<{ emailed_exports: boolean }>();
    expect(on.emailed_exports).toBe(true);
    // Needs both the bucket and the binding.
    const half = await (
      await get("/v1/explore/options", { ...base, EXPORTS: bucket })
    ).json<{ emailed_exports: boolean }>();
    expect(half.emailed_exports).toBe(false);
  });

  it("counts, with the instant flag, and refuses bad filters without touching D1", async () => {
    core.countMatches.mockResolvedValue(1234);
    const ok = await get("/v1/explore/count?state=AL&website=found");
    expect(await ok.json()).toEqual({
      count: 1234,
      instant: true,
      instant_max: EXPLORE_INSTANT_MAX,
    });
    core.countMatches.mockResolvedValue(EXPLORE_INSTANT_MAX + 1);
    expect((await (await get("/v1/explore/count")).json<{ instant: boolean }>()).instant).toBe(
      false,
    );
    core.countMatches.mockClear();
    const bad = await get("/v1/explore/count?state=ZZ");
    expect(bad.status).toBe(400);
    expect((await bad.json<{ error: string }>()).error).toContain("Unknown state");
    expect((await get("/v1/explore/count?bogus=1")).status).toBe(400);
    expect(core.countMatches).not.toHaveBeenCalled();
  });

  it("counts once for 100 parallel requests, whatever the order, sections or format", async () => {
    core.countMatches.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 20));
      return 7;
    });
    const same = ["state=AL,CO", "state=CO,AL", "state=AL,CO&format=json&sections=website"];
    const all = await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        get(`/v1/explore/count?${same[i % 3]}`, base, `9.9.9.${i}`),
      ),
    );
    for (const res of all) expect((await res.json<{ count: number }>()).count).toBe(7);
    expect(core.countMatches).toHaveBeenCalledTimes(1);
    expect(all[0]!.headers.get("cache-control")).toContain("s-maxage=300");
    await get("/v1/explore/count?state=AL");
    expect(core.countMatches).toHaveBeenCalledTimes(2);
  });

  it("has the same limit in wrangler.toml", () => {
    const toml = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../../wrangler.toml"),
      "utf8",
    );
    const limit = /name = "EXPLORE_LIMITER"[^[]*\[ratelimits\.simple\]\s*limit = (\d+)/.exec(toml);
    expect(Number(limit?.[1])).toBe(EXPLORE_COUNT_PER_MINUTE);
  });

  it("is rate limited", async () => {
    core.countMatches.mockResolvedValue(1);
    let last = 200;
    for (let i = 0; i <= EXPLORE_COUNT_PER_MINUTE; i++)
      last = (await get("/v1/explore/count", base, "8.8.8.8")).status;
    expect(last).toBe(429);
  });
});

describe("GET /v1/explore/export", () => {
  it("downloads a small result as an attachment, csv or json", async () => {
    core.fetchExploreRows.mockResolvedValue([{ id: "1", name: "Daphne" }]);
    const res = await get("/v1/explore/export?state=AL");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toMatch(
      /^attachment; filename="open-data-works-al-\d{4}-\d\d-\d\d\.csv"$/,
    );
    expect(await res.text()).toContain("Daphne");
    const j = await get("/v1/explore/export?format=json");
    expect(j.headers.get("content-type")).toContain("application/json");
    expect(JSON.parse(await j.text())).toEqual([{ id: "1", name: "Daphne" }]);
  });

  it("asks for one row past the cap and answers 413 with the true count", async () => {
    core.fetchExploreRows.mockResolvedValue(
      Array.from({ length: EXPLORE_INSTANT_MAX + 1 }, () => ({ id: "x" })),
    );
    core.countMatches.mockResolvedValue(38000);
    const res = await get("/v1/explore/export");
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ count: 38000, instant_max: EXPLORE_INSTANT_MAX });
    expect(core.fetchExploreRows.mock.calls[0]![2]).toMatchObject({
      limit: EXPLORE_INSTANT_MAX + 1,
    });
  });

  it("is 400 for invalid filters", async () => {
    expect((await get("/v1/explore/export?type=village")).status).toBe(400);
    expect(core.fetchExploreRows).not.toHaveBeenCalled();
  });
});

describe("POST /v1/explore/requests", () => {
  const good = { email: "Jane@Example.org", query: "state=AL&format=json" };

  it("is unavailable (503) without the bucket or binding, and stores nothing", async () => {
    expect((await post(good, base)).status).toBe(503);
    expect((await post(good, { ...base, EXPORTS: bucket })).status).toBe(503);
    expect(core.createExportRequest).not.toHaveBeenCalled();
  });

  it("queues a request with the normalised email and never returns the token", async () => {
    core.createExportRequest.mockResolvedValue({ ok: true, id: "secret-token", rows: 7 });
    const res = await post(good);
    expect(res.status).toBe(202);
    const body = await res.text();
    expect(body).not.toContain("secret-token");
    expect(JSON.parse(body)).toMatchObject({ ok: true, rows: 7 });
    const arg = core.createExportRequest.mock.calls[0]![1] as {
      email: string;
      filters: { format: string };
    };
    expect(arg.email).toBe("jane@example.org");
    expect(arg.filters.format).toBe("json");
  });

  it("validates the body", async () => {
    const bads = [
      "not json",
      { email: "nope", query: "" },
      { email: "a@b.org" },
      { email: "a@b.org", query: "state=ZZ" },
      { email: "a@b.org", query: "x=1" },
      "null",
    ];
    for (const [i, bad] of bads.entries())
      expect((await post(bad, full, `6.6.6.${i}`)).status).toBe(400);
    expect((await post("x".repeat(5000), full, "6.6.7.1")).status).toBe(413);
    expect(core.createExportRequest).not.toHaveBeenCalled();
  });

  it("maps the caps and an empty result to honest statuses", async () => {
    core.createExportRequest.mockResolvedValueOnce({ ok: false, reason: "empty" });
    expect((await post(good)).status).toBe(400);
    core.createExportRequest.mockResolvedValueOnce({ ok: false, reason: "busy" });
    expect((await post(good, full, "5.5.5.4")).status).toBe(503);
    core.createExportRequest.mockResolvedValueOnce({ ok: false, reason: "daily_cap" });
    expect((await post(good, full, "5.5.5.5")).status).toBe(429);
    core.createExportRequest.mockResolvedValueOnce({ ok: false, reason: "already_waiting" });
    expect((await post(good, full, "5.5.5.6")).status).toBe(429);
  });

  it("is rate limited per client, tighter than the count", async () => {
    core.createExportRequest.mockResolvedValue({ ok: true, id: "t", rows: 1 });
    for (let i = 0; i < EXPLORE_REQUEST_PER_MINUTE; i++) await post(good, full, "7.7.7.7");
    expect((await post(good, full, "7.7.7.7")).status).toBe(429);
    expect((await post(good, full, "7.7.7.8")).status).toBe(202);
  });
});

describe("GET /v1/explore/download/:id", () => {
  it("streams a live export without caching or indexing", async () => {
    core.getExportDownload.mockResolvedValue({
      status: "ok",
      body: new Response("id,name\r\n").body,
      filename: "f.csv",
      contentType: "text/csv; charset=utf-8",
    });
    const res = await get(`/v1/explore/download/${"a".repeat(48)}`, full);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(await res.text()).toBe("id,name\r\n");
  });

  it("answers 404, 409 and 410 for unknown, unfinished and expired links", async () => {
    for (const [status, code] of [
      ["not_found", 404],
      ["not_ready", 409],
      ["expired", 410],
    ] as const) {
      core.getExportDownload.mockResolvedValueOnce({ status });
      expect((await get("/v1/explore/download/x", full)).status).toBe(code);
    }
    expect((await get("/v1/explore/download/x", base)).status).toBe(404);
  });
});

describe("download is rate limited and logs never carry an address", () => {
  it("limits downloads per client", async () => {
    core.getExportDownload.mockResolvedValue({ status: "not_found" });
    let last = 404;
    for (let i = 0; i <= EXPLORE_DOWNLOAD_PER_MINUTE; i++)
      last = (await get("/v1/explore/download/x", full, "4.4.4.4")).status;
    expect(last).toBe(429);
  });

  it("redacts address-shaped text", () => {
    expect(redactEmails("550 rejected jane.doe+x@example.org: mailbox full")).toBe(
      "550 rejected [email] mailbox full",
    );
    expect(redactEmails("no address here")).toBe("no address here");
  });
});

describe("cron export step", () => {
  const ctrl = (minute: number) =>
    ({ scheduledTime: Date.UTC(2026, 11, 14, 10, minute) }) as ScheduledController;
  const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;
  const run = (env: Env, minute: number) =>
    app.scheduled(ctrl(minute), { ...env, WEBSITE_VERIFY_BATCH: "0" }, ctx);

  it("does nothing, and queries nothing, while the binding or bucket is missing", async () => {
    await run(base, 3);
    await run({ ...base, EXPORTS: bucket }, 3);
    expect(core.processNextExport).not.toHaveBeenCalled();
  });

  it("processes one request per tick and purges hourly, logging failures without throwing", async () => {
    core.processNextExport.mockResolvedValue({ processed: false });
    await run(full, 3);
    expect(core.processNextExport).toHaveBeenCalledTimes(1);
    expect(core.purgeExports).not.toHaveBeenCalled();
    core.purgeExports.mockResolvedValue({ files: 0, rows: 0 });
    await run(full, 31);
    expect(core.purgeExports).toHaveBeenCalledTimes(1);
    core.processNextExport.mockRejectedValue(new Error("d1 down"));
    await expect(run(full, 4)).resolves.toBeUndefined();
    // A failed export step does not skip the hourly purge.
    core.purgeExports.mockClear();
    await run(full, 31);
    expect(core.purgeExports).toHaveBeenCalledTimes(1);
  });
});
