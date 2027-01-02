// One Legistar client that refuses us is left alone by every reader for 30 days, and the vendor's own
// refusal closes the host as long. A new queue of Legistar work belongs in QUEUES.
import { describe, expect, it } from "vitest";
import { listAgendaMeetings, listPendingRollcalls } from "../agenda-items.js";
import {
  CLIENT_REFUSAL_FLOW,
  CLIENT_REFUSAL_STATUSES,
  VENDOR_REFUSAL_DAYS,
  loadClientRefusals,
  parseClientRefusal,
  parsePlatformReopen,
  recordClientRefusal,
  releaseClients,
  reopenPlatform,
  unsettledRefusalsLine,
} from "../client-refusals.js";
import { listDueMeetingSources } from "../meetings-reload.js";
import { listMeetingSources } from "../meetings.js";
import { legistarRosterClients } from "../official-terms.js";
import {
  CLIENTS_TO_STOP,
  PLATFORM_REFUSAL_STATUSES,
  REFUSALS_TO_STOP_KNOWN,
  REFUSALS_TO_STOP_NEW,
  RefusalStop,
  parsePlatformRefusal,
  recordPlatformRefusal,
} from "../platform-refusal.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const NOW = new Date("2026-12-24T12:00:00Z");
const HOUR = 3_600_000;
const later = (hours: number) => new Date(NOW.getTime() + hours * HOUR);
const script = "x.mjs";

/** Two Legistar clients and a CivicClerk one, each with a meeting and a vote still to read. */
async function clients() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [{ id: "1", name: "TOWN OF X", state: "NY", county: "ALBANY" }]);
  sqlite.exec(`
    INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
      VALUES (900, 'x', 'x', 'x', 'x', 1, 'x');
    INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
      VALUES (10, '1', 'https://x.example/', 'directory', '2026-10-01', 'accepted');
    INSERT OR REPLACE INTO government_websites (government_id, website_url, status, candidate_id, updated_at)
      VALUES ('1', 'https://x.example/', 'found', 10, '2026-10-08')`);
  const add = (id: number, platform: string, tenant: string) =>
    sqlite.exec(`
      INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
          host_kind, method, found_at, verdict)
        VALUES (${id}, '1', 10, 'meetings', 'https://${tenant}.example/', 'vendor', 'strong_label', '2026-10-14', 'confirmed');
      INSERT INTO meeting_sources (id, government_id, website_candidate_id, essential_location_id, platform, tenant, portal_url, status, created_at)
        VALUES (${id}, '1', 10, ${id}, '${platform}', '${tenant}', 'https://${tenant}.example/', 'active', 'x');
      INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id, meeting_date, snapshot_id, first_seen_at, updated_at)
        VALUES (${id}, ${id}, '1', '${platform}', '${id}', '2026-12-01', 900, 'x', 'x');
      INSERT INTO agenda_items (meeting_id, government_id, platform, vendor_item_id, title, outcome, snapshot_id, first_seen_at, updated_at)
        VALUES (${id}, '1', '${platform}', 'i${id}', 'An item', 'passed', 900, 'x', 'x')`);
  add(1, "legistar", "ShutTown");
  add(2, "legistar", "good");
  add(3, "civicclerk", "clerk");
  return { db, sqlite };
}
type Db = Awaited<ReturnType<typeof clients>>["db"];
const refuse = (db: Db, client: string, at: string | null = null) =>
  recordClientRefusal(db, { platform: "legistar", client, reason: "wall_403", script, at }, NOW);
const vendorStop = async (db: Db, passed_on: string[] = []) => {
  const input = parsePlatformRefusal({
    platform: "legistar",
    script,
    refusals: ["good", "b", "c"].map((tenant) => ({ tenant, reason: "wall_403" })),
    passed_on,
  });
  if ("error" in input) throw new Error(input.error);
  await recordPlatformRefusal(db, input, NOW);
  await releaseClients(db, input, NOW);
};

/** Each hands a loader work at Legistar clients: the clients it lists. */
const QUEUES: Record<string, (db: Db, now: Date) => Promise<string[]>> = {
  listMeetingSources: async (db, now) =>
    (await listMeetingSources(db, { now })).map((s) => s.tenant),
  listDueMeetingSources: async (db, now) =>
    (await listDueMeetingSources(db, { now })).map((s) => s.tenant),
  legistarRosterClients: async (db, now) =>
    (await legistarRosterClients(db, { openAt: now })).map((c) => c.client),
  listAgendaMeetings: async (db, now) =>
    (
      await listAgendaMeetings(db, {
        ...{ now, platform: null, state: null, since: "2026-11-01", until: "2026-12-20" },
        ...{ pendingOnly: false, afterId: 0, limit: 50 },
      })
    ).map((m) => m.tenant),
  listPendingRollcalls: async (db, now) =>
    (
      await listPendingRollcalls(
        db,
        { state: null, since: null, until: null, afterId: 0, limit: 50 },
        now,
      )
    ).map((r) => r.tenant),
};

describe.each(Object.entries(QUEUES))("%s", (_, queue) => {
  it("leaves out a client that refused us, for 30 days", async () => {
    const { db } = await clients();
    expect(await queue(db, NOW)).toEqual(expect.arrayContaining(["ShutTown", "good"]));
    await refuse(db, "shuttown");
    const open = await queue(db, later(29 * 24));
    expect(open).toContain("good");
    expect(open).not.toContain("ShutTown");
    expect(await queue(db, later(31 * 24))).toContain("ShutTown");
  });
  it("lists no Legistar client for 30 days after the vendor refused, and the others all the time", async () => {
    const { db } = await clients();
    const others = (await queue(db, NOW)).filter((t) => t === "clerk");
    await vendorStop(db);
    expect(await queue(db, later(25))).toEqual(others);
    expect(await queue(db, later(29 * 24))).toEqual(others);
    expect(await queue(db, later(31 * 24))).toContain("good");
  });
  it("lists them again at once when the closing was ended, until the vendor refuses anew", async () => {
    const { db } = await clients();
    await vendorStop(db);
    expect(await reopenPlatform(db, { platform: "legistar", reason: "a reason" }, later(1))).toBe(
      true,
    );
    expect(await queue(db, later(2))).toContain("good");
    await vendorStop(db);
    expect(await queue(db, later(2))).not.toContain("good");
  });
});

describe("an AgendaCenter site", () => {
  const site = (id: number, tenant: string) => `
    UPDATE meeting_sources SET platform = 'agendacenter', tenant = '${tenant}' WHERE id = ${id};
    UPDATE meetings SET platform = 'agendacenter', agenda_url = 'https://a.example/' WHERE id = ${id}`;

  it.each(["listMeetingSources", "listDueMeetingSources", "listAgendaMeetings"])(
    "%s leaves it out for 30 days after its refusal, however it is spelled, and only it",
    async (queue) => {
      const { db, sqlite } = await clients();
      sqlite.exec(site(1, "https://www.Shut.gov"));
      sqlite.exec(site(2, "https://open.gov"));
      const open = async (now: Date) =>
        (await QUEUES[queue]!(db, now)).filter((t) => t.includes(".gov")).sort();
      expect(await open(NOW)).toEqual(["https://open.gov", "https://www.Shut.gov"]);
      const input = parseClientRefusal(
        { platform: "agendacenter", client: "http://shut.gov", reason: "wall_429", script },
        NOW,
      );
      if ("error" in input) throw new Error(input.error);
      await recordClientRefusal(db, input, NOW);
      expect(await open(later(29 * 24))).toEqual(["https://open.gov"]);
      expect(await open(later(31 * 24))).toHaveLength(2);
      expect(await loadClientRefusals(db, NOW)).toEqual({
        ...{ closed: [], again: [] },
        clients: [
          { platform: "agendacenter", client: "shut.gov", until: later(30 * 24).toISOString() },
        ],
      });
    },
  );

  it.each(["wall_403", "wall_429", "wall_200", "robots_wall_403"])(
    "is asked nothing more after one %s, and the platform goes on",
    async (reason) => {
      const wrote: string[] = [];
      const s = new RefusalStop({
        onClient: (_, client, why) => Promise.resolve(void wrote.push(`${client} ${why}`)),
        onStop: () => Promise.resolve(void wrote.push("stop")),
      });
      // More of them than stop a shared host, each with a page from another site after it.
      const sites = Array.from({ length: CLIENTS_TO_STOP + 1 }, (_, i) => `https://www.s${i}.gov`);
      for (const t of sites) {
        s.note("agendacenter", t, reason);
        s.note("agendacenter", "https://open.gov", null);
      }
      await s.settle();
      expect(wrote).toEqual(sites.map((t) => `${t} ${reason}`));
      expect(s.refused("agendacenter", "http://s1.gov")).toBe(true);
      expect(s.refused("agendacenter", "https://open.gov")).toBe(false);
      expect(s.stopped("agendacenter")).toBe(false);
    },
  );

  it("stays closed when refusals in a row stop the run: its refusal is its answer", async () => {
    const { db } = await clients();
    const wrote: string[] = [];
    const s = new RefusalStop({
      onClient: (_, client) => Promise.resolve(void wrote.push(client)),
      onStop: () => Promise.resolve(void wrote.push("stop")),
    });
    // The fourth was asked before the stop and answers after it.
    const sites = ["a", "b", "c", "d"].map((t) => `https://${t}.gov`);
    for (const t of sites) s.note("agendacenter", t, "wall_403");
    await s.settle();
    expect(wrote.sort()).toEqual([...sites, "stop"]);
    expect(s.stopped("agendacenter")).toBe(true);
    expect(s.passedOn("agendacenter")).toEqual([]);

    const at = null;
    for (const client of ["a.gov", "b.gov", "c.gov"])
      await recordClientRefusal(
        db,
        { platform: "agendacenter", client, reason: "wall_403", script, at },
        NOW,
      );
    // Not even when an older script names them.
    const input = parsePlatformRefusal({
      ...{ platform: "agendacenter", script, passed_on: ["https://b.gov"] },
      refusals: sites.slice(0, 3).map((tenant) => ({ tenant, reason: "wall_403" })),
    });
    if ("error" in input) throw new Error(input.error);
    await recordPlatformRefusal(db, input, NOW);
    await releaseClients(db, input, NOW);
    expect((await loadClientRefusals(db, NOW)).clients.map((c) => c.client)).toEqual([
      ...["a.gov", "b.gov", "c.gov"],
    ]);
  });
});

describe("the stored state", () => {
  it("names the closed clients and the closed host, with their ends", async () => {
    const { db } = await clients();
    await refuse(db, "ShutTown", later(-48).toISOString());
    expect(await loadClientRefusals(db, NOW)).toEqual({
      closed: [],
      clients: [{ platform: "legistar", client: "shuttown", until: later(28 * 24).toISOString() }],
      again: [],
    });
    await vendorStop(db);
    expect((await loadClientRefusals(db, NOW)).closed).toEqual([
      { platform: "legistar", until: later(30 * 24).toISOString() },
    ]);
  });

  it("names those open again that have not answered since their refusal", async () => {
    const { db, sqlite } = await clients();
    const old = later(-31 * 24).toISOString();
    for (const c of ["ShutTown", "good", "never-listed", "agenda"]) await refuse(db, c, old);
    // Refused again, days ago; and an AgendaCenter site speaks for itself anyway.
    await refuse(db, "agenda", later(-48).toISOString());
    await recordClientRefusal(
      db,
      { platform: "agendacenter", client: "a.gov", reason: "wall_403", script, at: old },
      NOW,
    );
    const read = (id: number, status: string, hours: number) =>
      sqlite
        .prepare(
          `INSERT INTO flow_runs (flow, subject_id, status, ran_at) VALUES ('meetings_load', ?, ?, ?)`,
        )
        .all(`meeting_source:${id}`, status, later(hours).toISOString());
    read(1, "loaded", -40 * 24);
    // A failed read is no answer, and takes back none.
    read(1, "fetch_failed", -24);
    read(2, "loaded", -48);
    read(2, "fetch_failed", -24);
    const state = await loadClientRefusals(db, NOW);
    expect(state.clients.map((c) => c.client)).toEqual(["agenda"]);
    expect(state.again.map((c) => c.client).sort()).toEqual(["never-listed", "shuttown"]);
  });

  it("does not keep a client closed for the vendor's refusal, only for its own", async () => {
    const { db, sqlite } = await clients();
    await refuse(db, "good");
    await refuse(db, "ShutTown");
    await vendorStop(db, ["good"]);
    const { clients: closed } = await loadClientRefusals(db, NOW);
    expect(closed.map((c) => c.client)).toEqual(["shuttown"]);
    await reopenPlatform(db, { platform: "legistar", reason: "a reason" }, NOW);
    const open = await QUEUES["listMeetingSources"]!(db, later(25));
    expect(open).toContain("good");
    expect(open).not.toContain("ShutTown");
    const statuses = sqlite
      .prepare("SELECT DISTINCT status FROM flow_runs WHERE flow = ? ORDER BY status")
      .all(CLIENT_REFUSAL_FLOW);
    expect(statuses.map((r) => r["status"])).toEqual([...CLIENT_REFUSAL_STATUSES]);
  });

  it("takes a client's refusal on a shared host only", () => {
    const body = { platform: "legistar", client: "a", reason: "wall_403", script };
    expect(parseClientRefusal(body, NOW)).toEqual({ ...body, at: null });
    const at = later(-1).toISOString();
    expect(parseClientRefusal({ ...body, at }, NOW)).toEqual({ ...body, at });
    for (const bad of [
      null,
      { ...body, platform: "civicclerk" },
      { ...body, client: "a/b" },
      { ...body, reason: "http_500" },
      { ...body, script: "" },
      { ...body, at: later(1).toISOString() },
      { ...body, at: "soon" },
    ])
      expect(parseClientRefusal(bad, NOW)).toHaveProperty("error");
  });
});

describe("a run on a shared host", () => {
  const run = () => {
    const wrote: string[] = [];
    const s = new RefusalStop({
      onClient: (_, client, reason) => Promise.resolve(void wrote.push(`${client} ${reason}`)),
      onStop: () => Promise.resolve(void wrote.push("stop")),
    });
    return { s, wrote };
  };

  it("writes a client down at its first refusal and asks it nothing more", async () => {
    const { s, wrote } = run();
    s.note("legistar", "Shut", "wall_403");
    await s.settle();
    s.note("legistar", "good", null);
    s.note("legistar", "shut", "wall_403");
    await s.settle();
    expect(wrote).toEqual(["Shut wall_403"]);
    expect([s.refused("legistar", "SHUT"), s.refused("legistar", "good")]).toEqual([true, false]);
    expect(s.stopped("legistar")).toBe(false);
  });

  it("stops at the fifth client of the run, answers between them or not", async () => {
    const { s, wrote } = run();
    for (let i = 1; i <= CLIENTS_TO_STOP; i++) {
      expect(s.stopped("legistar")).toBe(false);
      s.note("legistar", `c${i}`, "wall_403", REFUSALS_TO_STOP_KNOWN);
      if (i < CLIENTS_TO_STOP) s.note("legistar", "good", null);
    }
    await s.settle();
    expect(s.stopped("legistar")).toBe(true);
    expect(wrote.at(-1)).toBe("stop");
    // Each refused between answers: their own refusals, so they stay closed.
    expect(s.passedOn("legistar")).toEqual([]);
  });

  it.each(["wall_429", "robots_wall_403"])("stops at one %s, closing no client", async (reason) => {
    const { s, wrote } = run();
    s.note("legistar", "a", reason);
    await s.settle();
    expect(s.stopped("legistar")).toBe(true);
    expect(wrote).toEqual(["stop"]);
  });

  it("names the clients that only passed on the vendor's refusal", () => {
    const { s } = run();
    for (const c of ["a", "b", "c"]) s.note("legistar", c, "wall_403");
    expect(s.stopped("legistar")).toBe(true);
    expect(s.passedOn("legistar")).toEqual(["a", "b", "c"]);
  });

  it("does not call a client nobody has read yet one that only passed it on", () => {
    const { s } = run();
    for (const c of ["a", "b", "c", "d", "e"])
      s.note("legistar", c, "wall_401", REFUSALS_TO_STOP_NEW);
    expect(s.stopped("legistar")).toBe(true);
    expect(s.passedOn("legistar")).toEqual([]);
  });

  it("writes nothing down for a challenge page: it is not the client that answered", async () => {
    const { s, wrote } = run();
    s.note("legistar", "a", "wall_200");
    await s.settle();
    expect(wrote).toEqual([]);
    // This run asks it nothing more all the same.
    expect(s.refused("legistar", "a")).toBe(true);
  });

  it("says who was left alone, for the daily reports", () => {
    const { s } = run();
    s.leave("legistar", "a");
    s.leave("legistar", "b");
    expect(s.leftAlone()).toEqual(["legistar (2 clients)"]);
    s.leave("legistar");
    expect(s.leftAlone()).toEqual(["legistar"]);
  });

  it("closes again those that refused last time, without counting them", async () => {
    const { s, wrote } = run();
    const known = Array.from({ length: 12 }, (_, i) => `Old${i}`);
    for (const c of known) s.expect("legistar", c);
    // In a row, and as if they usually answered: still each one's own refusal.
    for (const c of known) s.note("legistar", c.toLowerCase(), "wall_403");
    await s.settle();
    expect(wrote).toHaveLength(12);
    expect(s.refused("legistar", "old3")).toBe(true);
    expect([s.stopped("legistar"), s.passedOn("legistar")]).toEqual([false, []]);
    for (let i = 1; i <= CLIENTS_TO_STOP; i++) {
      expect(s.stopped("legistar")).toBe(false);
      s.note("legistar", `new${i}`, "wall_403");
      if (i < CLIENTS_TO_STOP) s.note("legistar", "good", null);
    }
    expect(s.stopped("legistar")).toBe(true);
  });

  it("counts one that has answered since, also when the api still names it", () => {
    const { s } = run();
    const known = ["a", "b", "c", "d", "e"];
    const expectAll = () => known.forEach((c) => s.expect("legistar", c));
    expectAll();
    for (const c of known) s.note("legistar", c.toUpperCase(), null);
    expectAll();
    for (const c of known) s.note("legistar", c, "wall_403", REFUSALS_TO_STOP_KNOWN);
    expect(s.stopped("legistar")).toBe(true);
  });

  it.each(["wall_429", "robots_wall_403"])("one of those stops the run at a %s", (reason) => {
    const { s } = run();
    s.expect("legistar", "old");
    s.note("legistar", "old", reason);
    expect(s.stopped("legistar")).toBe(true);
  });

  it("asks nobody who refused an earlier run", () => {
    const { s } = run();
    s.leave("legistar", "Shut");
    expect(s.refused("legistar", "shut")).toBe(true);
    s.leave("legistar");
    expect(s.stopped("legistar")).toBe(true);
    // Not this run's stop: nothing to record at its end.
    expect(s.platforms()).toEqual([]);
  });
});

describe("reopenPlatform", () => {
  const reason = "The vendor gave its permission; the principal decided";
  it("keeps the refusal, and a client's own, on record", async () => {
    const { db, sqlite } = await clients();
    await refuse(db, "ShutTown");
    expect(await reopenPlatform(db, { platform: "legistar", reason }, NOW)).toBe(false);
    await vendorStop(db);
    expect(await reopenPlatform(db, { platform: "legistar", reason }, NOW)).toBe(true);
    const state = await loadClientRefusals(db, NOW);
    expect(state.closed).toEqual([]);
    expect(state.clients.map((c) => c.client)).toEqual(["shuttown"]);
    const rows = sqlite
      .prepare("SELECT status, note FROM flow_runs WHERE flow = 'platform_refusal' ORDER BY id")
      .all();
    expect(rows).toEqual([
      { status: "refused", note: null },
      { status: "reopened", note: reason },
    ]);
    expect(rows.map((r) => r["status"])).toEqual([...PLATFORM_REFUSAL_STATUSES]);
  });
  it("wants the shared host and a reason", () => {
    expect(parsePlatformReopen({ platform: "legistar", reason })).toEqual({
      platform: "legistar",
      reason,
    });
    for (const bad of [
      null,
      { platform: "agendacenter", reason },
      { platform: "legistar" },
      { platform: "legistar", reason: "ok" },
    ])
      expect(parsePlatformReopen(bad)).toHaveProperty("error");
  });
  it("closes the host as long as a client", () => {
    expect(VENDOR_REFUSAL_DAYS).toBe(30);
  });
});

describe("unsettledRefusalsLine", () => {
  it("does not call the work of a closed website due", () => {
    const own = unsettledRefusalsLine("agendacenter", 4);
    expect(own).toContain("agendacenter: 4 refusals");
    expect(own).toContain("closed for 30 days");
    expect(own).not.toContain("still due");
    expect(unsettledRefusalsLine("escribe", 1)).toContain("not recorded, still due");
  });
});
