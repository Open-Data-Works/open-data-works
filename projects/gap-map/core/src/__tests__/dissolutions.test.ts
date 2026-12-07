import { describe, it, expect } from "vitest";
import { DISSOLUTION_OUTCOMES, parseDissolutions, recordDissolutions } from "../dissolutions.js";
import { upsertGovernments, type GovernmentInput } from "../governments.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const body = {
  ran_by: "https://claude.ai/code/session_redacted03",
  items: [
    {
      government_id: "1",
      successor_name: "City of Baldwin",
      effective_date: "2024-01-01",
      source_url: "https://www.lmc.org/news/baldwin",
      note: "the whole township incorporated as the City of Baldwin",
    },
    {
      government_id: "9",
      successor_name: "Nowhere",
      effective_date: "2024",
      source_url: "https://example.org/",
    },
  ],
};

describe("parseDissolutions", () => {
  it("accepts a well-formed request and refuses missing provenance", () => {
    expect(parseDissolutions(body).ok).toBe(true);
    expect(parseDissolutions({ ...body, ran_by: "me" })).toMatchObject({ ok: false });
    const noSource = { ...body, items: [{ ...body.items[0], source_url: "" }] };
    expect(parseDissolutions(noSource)).toMatchObject({ ok: false });
    const badDate = { ...body, items: [{ ...body.items[0], effective_date: "last spring" }] };
    expect(parseDissolutions(badDate)).toMatchObject({ ok: false });
  });
});

describe("recordDissolutions (real SQL)", () => {
  async function setup() {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [
      { id: "1", name: "TOWNSHIP OF BALDWIN", state: "MN" },
      { id: "2", name: "TOWNSHIP OF LIVONIA", state: "MN" },
    ]);
    const bucket = { put: () => Promise.resolve(null) } as unknown as R2Bucket;
    const active = (id: string) =>
      sqlite.prepare(`SELECT is_active a FROM governments WHERE id = ?`).get(id)?.a;
    return { db, sqlite, bucket, active };
  }

  it("records each one once, deactivates it, and a Census reload keeps it inactive", async () => {
    const { db, sqlite, bucket, active } = await setup();
    const parsed = parseDissolutions(body);
    if (!parsed.ok) throw new Error(parsed.error);
    const r = await recordDissolutions(db, bucket, parsed.value, JSON.stringify(body));
    expect(r.counts).toEqual({ recorded: 1, duplicate: 0, unknown_government: 1 });
    for (const k of Object.keys(r.counts))
      expect(DISSOLUTION_OUTCOMES as readonly string[]).toContain(k);
    expect(active("1")).toBe(0);
    expect(active("2")).toBe(1);
    expect(
      sqlite
        .prepare(`SELECT source_ref s FROM government_dissolutions WHERE government_id = '1'`)
        .get()?.s,
    ).toBe(`snapshot:${r.snapshotId}`);

    // The next Census load still lists it as active; the dissolution wins.
    const row: GovernmentInput = {
      id: "1",
      census_gid: "27000000000001",
      name: "TOWNSHIP OF BALDWIN",
      gov_type: "township",
      state: "MN",
      fips_state: "27",
      fips_county: "141",
      fips_place: "03196",
      county_name: "SHERBURNE",
      population: 7000,
      census_website: null,
      is_active: true,
    };
    await upsertGovernments(db, 1, [row]);
    expect(active("1")).toBe(0);

    // The same request again is a duplicate snapshot; a new request for it is a duplicate row.
    const again = await recordDissolutions(db, bucket, parsed.value, JSON.stringify(body));
    expect(again.duplicate).toBe(true);
    const other = { ...parsed.value, ranBy: "https://claude.ai/code/session_redacted04" };
    const third = await recordDissolutions(db, bucket, other, JSON.stringify({ ...body, n: 2 }));
    expect(third.counts).toMatchObject({ recorded: 0, duplicate: 1 });
  });
});
