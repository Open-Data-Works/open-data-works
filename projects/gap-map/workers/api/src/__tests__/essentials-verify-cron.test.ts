import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_ESSENTIALS_VERIFY_BATCH,
  MAX_ESSENTIALS_VERIFY_BATCH,
  essentialsVerifyBatchSize,
  isEssentialsVerifyTick,
  scheduled,
  type Env,
} from "../index.js";

/** A D1 stand-in with an empty backlog that records the SQL it was asked to run. */
function env(batch?: string) {
  const sql: string[] = [];
  const stmt = (text: string) => {
    sql.push(text);
    const q = {
      bind: () => q,
      all: () => Promise.resolve({ results: [] }),
      run: () => Promise.resolve({ meta: { changes: 0 } }),
      first: () => Promise.resolve(null),
    };
    return q;
  };
  const db = { prepare: stmt, batch: () => Promise.resolve([]) } as unknown as D1Database;
  const e: Env = {
    GAPMAP_DB: db,
    SOURCES: {} as R2Bucket,
    WEBSITE_VERIFY_BATCH: "0",
    ...(batch === undefined ? {} : { ESSENTIALS_VERIFY_BATCH: batch }),
  };
  return { env: e, sql };
}

const ctx = {
  waitUntil: () => {},
  passThroughOnException: () => {},
} as unknown as ExecutionContext;
const at = (minute: number) =>
  ({ scheduledTime: Date.UTC(2026, 11, 15, 10, minute) }) as ScheduledController;
const asksForLocations = (sql: string[]) => sql.some((s) => s.includes("FROM essential_locations"));

describe("essentials verification cron", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("reads the batch size from ESSENTIALS_VERIFY_BATCH: unset or invalid pauses, capped", () => {
    expect(essentialsVerifyBatchSize({ ESSENTIALS_VERIFY_BATCH: "15" })).toBe(15);
    expect(essentialsVerifyBatchSize({})).toBe(DEFAULT_ESSENTIALS_VERIFY_BATCH);
    expect(DEFAULT_ESSENTIALS_VERIFY_BATCH).toBe(0);
    expect(essentialsVerifyBatchSize({ ESSENTIALS_VERIFY_BATCH: "lots" })).toBe(0);
    expect(essentialsVerifyBatchSize({ ESSENTIALS_VERIFY_BATCH: "-3" })).toBe(0);
    expect(essentialsVerifyBatchSize({ ESSENTIALS_VERIFY_BATCH: "9999" })).toBe(
      MAX_ESSENTIALS_VERIFY_BATCH,
    );
  });

  it("runs on odd minutes only", () => {
    expect(isEssentialsVerifyTick(at(1).scheduledTime)).toBe(true);
    expect(isEssentialsVerifyTick(at(2).scheduledTime)).toBe(false);
    expect(isEssentialsVerifyTick(at(59).scheduledTime)).toBe(true);
  });

  it("asks the queue for locations on an odd minute when enabled", async () => {
    const { env: e, sql } = env("5");
    await scheduled(at(3), e, ctx);
    expect(asksForLocations(sql)).toBe(true);
  });

  it("is paused by 0 and by an unset var, and skips even minutes", async () => {
    for (const [batch, minute] of [
      ["0", 3],
      [undefined, 3],
      ["5", 4],
    ] as const) {
      const { env: e, sql } = env(batch);
      await scheduled(at(minute), e, ctx);
      expect(asksForLocations(sql)).toBe(false);
    }
  });

  it("looks up which server a page's site is on before it asks the site", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", (url: string) => {
      asked.push(url);
      return Promise.reject(new Error("no network"));
    });
    const { env: e } = env("5");
    const row = {
      location_id: 1,
      government_id: "1",
      website_candidate_id: 1,
      category: "meetings",
      url: "https://town.example/agendas",
      website_url: "https://town.example/",
    };
    const prepare = e.GAPMAP_DB.prepare.bind(e.GAPMAP_DB);
    e.GAPMAP_DB.prepare = (sql: string) => {
      const q = prepare(sql);
      if (sql.includes("CROSS JOIN government_websites"))
        q.all = (() => Promise.resolve({ results: [row] })) as unknown as typeof q.all;
      return q;
    };
    await scheduled(at(3), e, ctx);
    expect(asked).toEqual([
      "https://cloudflare-dns.com/dns-query?name=town.example&type=A",
      "https://town.example/robots.txt",
    ]);
  });

  it("logs and carries on when the job fails", async () => {
    const { env: e } = env("5");
    e.GAPMAP_DB = {
      prepare: () => {
        throw new Error("D1 down");
      },
    } as unknown as D1Database;
    await expect(scheduled(at(3), e, ctx)).resolves.toBeUndefined();
  });

  it("follows moved websites once an hour, only while WEBSITE_MOVES is on", async () => {
    const asksForMoves = async (minute: number, value?: string) => {
      const { env: e, sql } = env("0");
      if (value !== undefined) e.WEBSITE_MOVES = value;
      await scheduled(at(minute), e, ctx);
      return sql.some((s) => s.includes("FROM flow_runs m"));
    };
    expect(await asksForMoves(8, "20")).toBe(true);
    expect(await asksForMoves(10, "20")).toBe(false);
    expect(await asksForMoves(8, "0")).toBe(false);
    expect(await asksForMoves(8)).toBe(false);
  });

  describe("auto-requeue tick", () => {
    const asksCohort = (sql: string[]) => sql.some((s) => s.includes("notices_news"));
    const withRequeue = (value?: string, batch = "0") => {
      const r = env(batch);
      if (value !== undefined) r.env.ESSENTIALS_AUTO_REQUEUE = value;
      return r;
    };

    it("counts pending and reads the first cohort on minute :x4 when enabled", async () => {
      const { env: e, sql } = withRequeue("20");
      await scheduled(at(14), e, ctx);
      expect(sql.some((s) => s.includes("COUNT(*)"))).toBe(true);
      expect(asksCohort(sql)).toBe(true);
    });

    it("is off when unset or 0, and does nothing on other minutes", async () => {
      for (const [value, minute] of [
        [undefined, 14],
        ["0", 14],
        ["20", 12],
        ["20", 13],
      ] as const) {
        const { env: e, sql } = withRequeue(value);
        await scheduled(at(minute), e, ctx);
        expect(asksCohort(sql)).toBe(false);
      }
    });

    it("logs and carries on when the refill fails", async () => {
      const { env: e } = withRequeue("20");
      e.GAPMAP_DB = {
        prepare: () => {
          throw new Error("D1 down");
        },
      } as unknown as D1Database;
      await expect(scheduled(at(14), e, ctx)).resolves.toBeUndefined();
    });
  });
});
