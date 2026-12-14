import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseEventBatch, recordSiteEvents } from "../site-events.js";
import { migratedD1 } from "./sqlite-d1.js";

// The site-analytics ops queries (ops/queries/5x-site-*.sql) run against the real migrations.
const dir = new URL("../../../ops/queries/", import.meta.url);
const readText = readFileSync as unknown as (path: URL, encoding: "utf8") => string;
const sql = (name: string) =>
  readText(new URL(name, dir), "utf8")
    .split("\n")
    .filter((l) => !/^\s*--/.test(l))
    .join("\n")
    .trim();

async function seeded() {
  const { db, sqlite } = await migratedD1();
  const today = new Date();
  const put = async (tab: string, events: Record<string, unknown>[], at = today) => {
    const r = parseEventBatch({ tab, device: "phone", events });
    if (!r.ok) throw new Error(r.error);
    await recordSiteEvents(db, r.batch, at);
  };
  await put("a".repeat(32), [
    { type: "view", page: "/" },
    { type: "search", page: "/", text: "Daphne", n: 2 },
    { type: "search", page: "/", text: "nowhere", n: 0 },
  ]);
  await put("b".repeat(32), [
    { type: "view", page: "/" },
    { type: "search", page: "/", text: "nowhere", n: 0 },
    { type: "export", page: "/g/1", name: "government" },
  ]);
  // A rolled-up day from long ago, in site_event_daily only.
  const old = new Date(today.getTime() - 5 * 86_400_000).toISOString().slice(0, 10);
  sqlite.exec(
    `INSERT INTO site_event_daily (day, type, name, device, count) VALUES
      ('${old}', 'visit', '', 'phone', 7), ('${old}', 'view', '', 'phone', 9),
      ('${old}', 'search', 'zero_result', 'phone', 2), ('${old}', 'search', '', 'phone', 4)`,
  );
  return { sqlite, old, today: today.toISOString().slice(0, 10) };
}

describe("site analytics ops queries", () => {
  it("50-site-events: filters by type and text, newest first, bounded", async () => {
    const { sqlite } = await seeded();
    const q = sql("50-site-events.sql");
    const all = sqlite.prepare(q).all("50", "", "", "7");
    expect(all).toHaveLength(6);
    const searches = sqlite.prepare(q).all("50", "search", "", "7");
    expect(searches.map((r) => r.text)).toEqual(["nowhere", "nowhere", "Daphne"]);
    expect(sqlite.prepare(q).all("50", "", "DAPH", "7")).toHaveLength(1);
    expect(sqlite.prepare(q).all("2", "", "", "7")).toHaveLength(2);
  });

  it("51-site-events-daily: raw and rolled-up days together", async () => {
    const { sqlite, old, today } = await seeded();
    const rows = sqlite.prepare(sql("51-site-events-daily.sql")).all("30");
    expect(rows.find((r) => r.day === today)).toMatchObject({
      visits: 2,
      page_views: 2,
      searches: 3,
      zero_results: 2,
      exports: 1,
    });
    expect(rows.find((r) => r.day === old)).toMatchObject({
      visits: 7,
      page_views: 9,
      searches: 6,
      zero_results: 2,
    });
    expect(rows[0]!.day).toBe(today);
  });

  it("52-site-searches: most common first; can show only zero-result searches", async () => {
    const { sqlite } = await seeded();
    const q = sql("52-site-searches.sql");
    expect(sqlite.prepare(q).all("7", "10", "0")[0]).toMatchObject({
      search: "nowhere",
      times: 2,
      zero_result: 2,
      tabs: 2,
    });
    expect(sqlite.prepare(q).all("7", "10", "1")).toHaveLength(1);
    expect(sqlite.prepare(q).all("7", "10", "0")).toHaveLength(2);
  });
});
