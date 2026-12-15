import { describe, it, expect } from "vitest";
import {
  PRECHECK_SOURCE,
  buildPrecheckRecord,
  type ConfirmFacts,
  type FreshSteps,
} from "@gap-map/core";
import { app, type Env } from "../index.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const AUTH = { Authorization: `Bearer ${TEST_ADMIN_KEY}`, "Content-Type": "application/json" };
const SESSION = "https://claude.ai/code/session_redacted04";

const step = { checked: 2, answered: 1, naming: [], walls: [], gaps: [] };
const fresh = (): FreshSteps => ({
  checkedAt: new Date().toISOString(),
  settlement: "model",
  steps: {
    registries: step,
    parent_pages: step,
    address_probes: step,
    hosting_platforms: step,
  },
});
const facts = (id: string): ConfirmFacts => ({
  governmentId: id,
  active: true,
  status: "none_found",
  absencePublishers: ["directory_nd_county_pages"],
  candidates: {},
  hasResearchAbsence: false,
  notFound: {
    ranAt: new Date().toISOString(),
    version: "standard-search-v2",
    queries: 4,
    note: "Four searches found only aggregators.",
  },
});

/** A D1 stand-in whose stored facts are `rows` (CONFIRM_FACTS_SQL columns); records writes. */
function env(rows: Record<string, unknown>[]) {
  const writes: string[] = [];
  const db = {
    prepare: (text: string) => ({
      bind: () => ({
        text,
        all: () => {
          if (text.includes("json_each(?1)") && text.includes("website_absences"))
            return Promise.resolve({ results: rows });
          if (text.includes("FROM governments g JOIN government_websites"))
            return Promise.resolve({
              results: [{ id: "1", name: "ONE", gov_type: "township", state: "ND", population: 5 }],
            });
          if (text.includes("FROM governments WHERE is_active"))
            return Promise.resolve({ results: rows.map((r) => ({ id: r["id"] })) });
          return Promise.resolve({ results: [] });
        },
        first: () =>
          Promise.resolve(text.includes("INSERT INTO source_snapshots") ? { id: 7 } : null),
      }),
    }),
    batch: (list: { text: string }[]) => {
      writes.push(...list.map((s) => s.text));
      return Promise.resolve(list.map(() => ({ results: [], meta: { changes: 1 } })));
    },
  } as unknown as D1Database;
  const e: Env = {
    ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256,
    GAPMAP_DB: db,
    SOURCES: { put: () => Promise.resolve({}) } as unknown as R2Bucket,
  };
  return { env: e, writes };
}

const row = (over: Record<string, unknown> = {}) => ({
  id: "1",
  active: 1,
  status: "none_found",
  publishers: JSON.stringify(["directory_nd_county_pages"]),
  candidates: null,
  has_research: 0,
  nf_ran_at: new Date().toISOString(),
  nf_version: "standard-search-v2",
  nf_queries: 4,
  nf_note: "Four searches found only aggregators.",
  ...over,
});

const post = (id: string) => ({
  method: "POST",
  headers: AUTH,
  body: JSON.stringify({
    session: SESSION,
    source: PRECHECK_SOURCE,
    none: [{ government_id: id, precheck: buildPrecheckRecord(facts(id), fresh()) }],
  }),
});

describe("POST /admin/websites/research with source script_precheck", () => {
  it("answers 409 with the reasons, and writes nothing, when a stored check fails now", async () => {
    const { env: e, writes } = env([row({ candidates: JSON.stringify({ pending: 1 }) })]);
    const res = await app.request("/admin/websites/research", post("1"), e);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: "some governments need a model",
      ineligible: [{ governmentId: "1", reasons: [expect.stringContaining("pending")] }],
    });
    expect(writes).toEqual([]);
  });

  it("records the none when every check holds", async () => {
    const { env: e, writes } = env([row()]);
    const res = await app.request("/admin/websites/research", post("1"), e);
    expect(res.status).toBe(200);
    expect(writes.some((w) => w.includes("INSERT INTO website_absences"))).toBe(true);
    expect(
      writes.some((w) => /(INSERT INTO|UPDATE) government_websites\b.*website_url/s.test(w)),
    ).toBe(false);
  });

  it("needs the admin key", async () => {
    const { env: e } = env([row()]);
    const res = await app.request(
      "/admin/websites/research",
      { ...post("1"), headers: { "Content-Type": "application/json" } },
      e,
    );
    expect(res.status).toBe(401);
  });
});

describe("GET /admin/websites/confirm-queue", () => {
  it("lists the queue with each government's stored verdict", async () => {
    const { env: e } = env([row()]);
    const res = await app.request("/admin/websites/confirm-queue?limit=5", { headers: AUTH }, e);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      items: [{ id: "1", stored: { outcome: "clearly_none", reasons: [] } }],
    });
  });
});
