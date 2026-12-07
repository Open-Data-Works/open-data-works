import { describe, it, expect } from "vitest";
import {
  NONE_STATUS_SQL,
  RESOLVED_STATUSES,
  WEBSITE_STATUSES,
  PROBE_PUBLISHER,
  absenceStatement,
  refreshNoneStatus,
  refreshStateNoneStatus,
  type Absence,
} from "../website-absence.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const AT = "2026-10-10T00:00:00.000Z";
const absence = (governmentId: string, publisher: string): Absence => ({
  governmentId,
  source: publisher === "research" ? "ai" : "directory",
  publisher,
  sourceRef: `snapshot:9:${governmentId}`,
});

async function setup() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "1", name: "TOWNSHIP OF ONE" },
    { id: "2", name: "TOWNSHIP OF TWO" },
    { id: "3", name: "TOWNSHIP OF THREE", status: "found" },
  ]);
  const status = (id: string) =>
    sqlite
      .prepare(
        `SELECT COALESCE((SELECT status FROM government_websites WHERE government_id = ?1), 'unresolved') s`,
      )
      .get(id)?.s;
  const candidate = (id: string, verdict: string) =>
    sqlite
      .prepare(
        `INSERT INTO website_candidates (government_id, url, source, found_at, verdict)
         VALUES (?, ?, 'census', ?, ?)`,
      )
      .all(id, `https://${id}-${verdict}.example/`, AT, verdict);
  const record = async (a: Absence) => {
    const r = await absenceStatement(db, a, AT).all();
    return r.results.length > 0;
  };
  return { db, sqlite, status, candidate, record };
}

describe("refreshNoneStatus", () => {
  it("leaves a government with no absence unresolved", async () => {
    const { db, status } = await setup();
    expect(await refreshNoneStatus(db, ["1"], AT)).toBe(0);
    expect(status("1")).toBe("unresolved");
  });

  it("marks one publisher's word none_found and two publishers' confirmed_none", async () => {
    const { db, status, record } = await setup();
    await record(absence("1", "directory_in_townships"));
    expect(await refreshNoneStatus(db, ["1"], AT)).toBe(1);
    expect(status("1")).toBe("none_found");
    await record(absence("1", "research"));
    await refreshNoneStatus(db, ["1"], AT);
    expect(status("1")).toBe("confirmed_none");
  });

  it("treats directory_pa_oor blanks as hints only: never confirming, never none_found", async () => {
    const { db, status, record } = await setup();
    await record(absence("1", "directory_pa_oor"));
    await refreshNoneStatus(db, ["1"], AT);
    expect(status("1")).toBe("unresolved");
    await record(absence("1", "research"));
    await refreshNoneStatus(db, ["1"], AT);
    expect(status("1")).toBe("none_found");
    await record(absence("2", "directory_pa_oor"));
    await record(absence("2", PROBE_PUBLISHER));
    await record(absence("2", "directory_pa_county_pages"));
    await record(absence("2", "directory_pa_wikipedia"));
    await refreshNoneStatus(db, ["2"], AT);
    expect(status("2")).not.toBe("confirmed_none");
  });

  it("never confirms on a directory blank and a probe miss alone (Eden Township, MI)", async () => {
    const { db, status, record } = await setup();
    await record(absence("1", "directory_mi_townships"));
    await record(absence("1", PROBE_PUBLISHER));
    await record(absence("1", "directory_mi_county_pages"));
    await refreshNoneStatus(db, ["1"], AT);
    expect(status("1")).toBe("none_found");
    // An empty Wikipedia infobox is the third voice that settles it.
    await record(absence("1", "directory_mi_wikipedia"));
    await refreshNoneStatus(db, ["1"], AT);
    expect(status("1")).toBe("confirmed_none");
  });

  it("needs the county's site read with no page for it (Oswayo Borough, PA)", async () => {
    const { db, status, record } = await setup();
    for (const p of ["directory_pa_municipalities", PROBE_PUBLISHER, "directory_pa_wikipedia"])
      await record(absence("1", p));
    await refreshNoneStatus(db, ["1"], AT);
    expect(status("1")).toBe("none_found");
    await record(absence("1", "directory_pa_county_pages"));
    await refreshNoneStatus(db, ["1"], AT);
    expect(status("1")).toBe("confirmed_none");
  });

  it("does not take the county-pages check for the state directory's blank", async () => {
    const { db, status, record } = await setup();
    for (const p of [PROBE_PUBLISHER, "directory_pa_wikipedia", "directory_pa_county_pages"])
      await record(absence("1", p));
    await refreshNoneStatus(db, ["1"], AT);
    expect(status("1")).toBe("none_found");
  });

  it("re-derives a whole state after the rule changes", async () => {
    const { db, sqlite, status, record } = await setup();
    await record(absence("1", "directory_x"));
    // Confirmed under an older rule; the evidence no longer supports it.
    sqlite
      .prepare(
        `INSERT OR REPLACE INTO government_websites (government_id, status, updated_at) VALUES ('1', 'confirmed_none', 'x')`,
      )
      .all();
    expect(await refreshStateNoneStatus(db, "OH", AT)).toBe(0);
    expect(await refreshStateNoneStatus(db, "IN", AT)).toBe(1);
    expect(status("1")).toBe("none_found");
    expect(status("3")).toBe("found");
  });

  it.each([
    [
      "Wikipedia and an ordinary probe miss, no directory",
      ["directory_mi_wikipedia", "address_probe"],
    ],
    ["a strong probe miss alone", ["address_probe_strong"]],
    ["a directory and Wikipedia, no probe", ["directory_mi_townships", "directory_mi_wikipedia"]],
    ["two directories", ["directory_mi_townships", "directory_pa_municipalities"]],
  ])("does not confirm on %s", async (_label, publishers) => {
    const { db, status, record } = await setup();
    for (const p of publishers) await record(absence("1", p));
    await refreshNoneStatus(db, ["1"], AT);
    expect(status("1")).toBe("none_found");
  });

  it("counts a publisher once however often it repeats itself", async () => {
    const { db, status, record } = await setup();
    expect(await record(absence("1", "research"))).toBe(true);
    expect(await record(absence("1", "research"))).toBe(false);
    await refreshNoneStatus(db, ["1"], AT);
    expect(status("1")).toBe("none_found");
  });

  it.each(["pending", "checking", "inconclusive"])(
    "holds back confirmation while a candidate is %s",
    async (verdict) => {
      const { db, status, record, candidate, sqlite } = await setup();
      await record(absence("1", "directory_x"));
      await record(absence("1", "research"));
      candidate("1", verdict);
      await refreshNoneStatus(db, ["1"], AT);
      expect(status("1")).toBe("none_found");
      // The lead turns out dead: now the two publishers settle it.
      sqlite.prepare(`UPDATE website_candidates SET verdict = 'rejected'`).all();
      await refreshNoneStatus(db, ["1"], AT);
      expect(status("1")).toBe("confirmed_none");
    },
  );

  it("never touches a government whose website was found", async () => {
    const { db, status, record } = await setup();
    await record(absence("3", "directory_x"));
    await record(absence("3", "research"));
    expect(await refreshNoneStatus(db, ["3"], AT)).toBe(0);
    expect(status("3")).toBe("found");
  });

  it("returns a withdrawn website's government to what its absences say", async () => {
    const { db, status, record, sqlite } = await setup();
    await record(absence("2", "directory_x"));
    sqlite
      .prepare(
        `INSERT OR REPLACE INTO government_websites (government_id, status, updated_at) VALUES ('2', 'unresolved', 'x')`,
      )
      .all();
    await refreshNoneStatus(db, ["2", "2"], AT);
    expect(status("2")).toBe("none_found");
  });
});

describe("status vocabulary", () => {
  it("only derives statuses the vocabulary lists", () => {
    const emitted = [...NONE_STATUS_SQL.matchAll(/THEN '([a-z_]+)'|ELSE '([a-z_]+)'/g)].map(
      (m) => m[1] ?? m[2],
    );
    expect(emitted.sort()).toEqual(["confirmed_none", "none_found", "unresolved"]);
    for (const s of emitted) expect(WEBSITE_STATUSES as readonly string[]).toContain(s);
    for (const s of RESOLVED_STATUSES) expect(WEBSITE_STATUSES).toContain(s);
    expect(NONE_STATUS_SQL).toContain(`'${PROBE_PUBLISHER}'`);
  });
});
