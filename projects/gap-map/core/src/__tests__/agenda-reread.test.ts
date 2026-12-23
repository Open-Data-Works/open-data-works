import { describe, expect, it } from "vitest";
import { AGENDA_ITEMS_FLOW } from "../agenda-items.js";
import type { LoaderTotals } from "../agenda-reread.js";
import {
  REFUSALS_TO_STOP,
  REREAD_KILL_MINUTES,
  REREAD_MAX_MINUTES,
  REREAD_SCREEN_MINUTES,
  RefusalStop,
  refusedNote,
  lastAgendaWrite,
  rereadReport,
  rereadWindow,
} from "../agenda-reread.js";
import { migratedD1 } from "./sqlite-d1.js";

describe("RefusalStop", () => {
  const cities = Array.from({ length: REFUSALS_TO_STOP }, (_, i) => `city${i}`);

  it("stops a platform after refusals in a row from different clients, and only that one", () => {
    const s = new RefusalStop();
    for (const c of cities.slice(1)) s.note("legistar", c, "wall_403");
    expect(s.stopped("legistar")).toBe(false);
    s.note("legistar", cities[0]!, "wall_429");
    expect(s.stopped("legistar")).toBe(true);
    expect(s.stopped("escribe")).toBe(false);
    expect(s.platforms()).toEqual(["legistar"]);
    // An answer already under way does not open it again.
    s.note("legistar", "other", null);
    expect(s.stopped("legistar")).toBe(true);
  });

  it("one refusing city never trips it, however many meetings it has", () => {
    const s = new RefusalStop();
    for (let i = 0; i < 100; i++) s.note("legistar", "city", "wall_403");
    expect(s.stopped("legistar")).toBe(false);
  });

  it.each([null, "http_404", "not_pdf", "too_large", "redirected_off_tenant"])(
    "an answer (%s) starts the count again",
    (answer) => {
      const s = new RefusalStop();
      for (const c of cities.slice(1)) s.note("legistar", c, "wall_403");
      s.note("legistar", "other", answer);
      s.note("legistar", cities[0]!, "wall_403");
      expect(s.stopped("legistar")).toBe(false);
    },
  );

  it("no answer, a server error or a robots rule neither counts nor clears", () => {
    const s = new RefusalStop();
    for (const c of cities) {
      s.note("legistar", c, "no_answer");
      s.note("legistar", c, "robots");
      s.note("legistar", c, "http_503");
    }
    expect(s.stopped("legistar")).toBe(false);
    for (const c of cities) {
      s.note("legistar", c, "wall_403");
      s.note("legistar", c, "no_answer");
    }
    expect(s.stopped("legistar")).toBe(true);
  });
});

describe("RefusalStop, Municode Meetings", () => {
  it.each(["wall_403", "wall_200", "robots", "robots_crawl_delay"])("%s stops it at once", (f) => {
    const s = new RefusalStop();
    s.note("municode_meetings", "a-wi", null);
    // Also from a client whose last answer was a failure.
    s.note("municode_meetings", "b-wi", f, true);
    expect(s.stopped("municode_meetings")).toBe(true);
    expect(refusedNote(s.platforms())).toBe("municode_meetings refused us once");
  });

  it.each(["no_answer", "http_404", "http_503", "robots_unreachable"])("%s does not", (f) => {
    const s = new RefusalStop();
    s.note("municode_meetings", "a-wi", f);
    expect(s.stopped("municode_meetings")).toBe(false);
  });

  it("elsewhere a client already failing never counts", () => {
    const s = new RefusalStop();
    for (let i = 0; i < 2 * REFUSALS_TO_STOP; i++) s.note("escribe", `c${i}`, "wall_401", true);
    expect(s.stopped("escribe")).toBe(false);
    expect(refusedNote(["escribe", "municode_meetings"])).toBe(
      `escribe refused ${REFUSALS_TO_STOP} clients in a row; municode_meetings refused us once`,
    );
  });
});

describe("rereadWindow", () => {
  it("is 42 to 14 days ago, across a year's end", () => {
    expect(rereadWindow(new Date("2026-12-23T19:20:00Z"))).toEqual({
      since: "2026-11-11",
      until: "2026-12-09",
    });
    expect(rereadWindow(new Date("2027-01-05T00:00:00Z")).until).toBe("2026-12-22");
  });

  it("fits in the two hours a background command may take", () => {
    expect(REREAD_MAX_MINUTES).toBeLessThan(REREAD_KILL_MINUTES);
    expect(REREAD_KILL_MINUTES + REREAD_SCREEN_MINUTES).toBeLessThan(120);
  });
});

describe("lastAgendaWrite", () => {
  it("finds the newest load, roll call or reshape since a time, and no other flow", async () => {
    const { db, sqlite } = await migratedD1();
    const add = (flow: string, method: string, at: string) =>
      sqlite
        .prepare(
          `INSERT INTO flow_runs (flow, subject_id, status, method, ran_at)
           VALUES (?, 'meeting:1', 'loaded', ?, ?)`,
        )
        .all(flow, method, at);
    add(AGENDA_ITEMS_FLOW, "items", "2026-12-22T19:00:00.000Z");
    add("meetings_load", "items", "2026-12-22T19:19:00.000Z");
    expect(await lastAgendaWrite(db, "2026-12-22T19:15:00.000Z")).toBeNull();
    add(AGENDA_ITEMS_FLOW, "votes", "2026-12-22T19:16:00.000Z");
    add(AGENDA_ITEMS_FLOW, "reshape", "2026-12-22T19:17:00.000Z");
    expect(await lastAgendaWrite(db, "2026-12-22T19:15:00.000Z")).toEqual({
      method: "reshape",
      ranAt: "2026-12-22T19:17:00.000Z",
    });
  });
});

describe("rereadReport", () => {
  const loader: LoaderTotals = {
    due: 1412,
    meetings: 400,
    meetingsFailed: 9,
    left: 1012,
    oldestLeft: "2026-12-01",
    items: 5210,
    inserted: 37,
    voteResponses: 1960,
    noAgenda: 1,
    parseFailed: 0,
    noAnswer: 1,
    failures: { wall_403: 6, http_404: 2 },
    refusedBy: [],
  };
  const run = {
    now: new Date("2026-12-23T19:20:00Z"),
    minutes: 96.4,
    loader,
    loaderExit: 0,
    screen: { screened: 37, pending: 0 },
  };

  it("is one line of counts when nothing needs a look", () => {
    expect(rereadReport(run)).toEqual({
      problem: false,
      line:
        "Re-read 2026-12-23: 1,412 due, 390 read, 1,012 left | 5,210 items, 37 new | " +
        "1,960 roll calls | failed: wall_403 6, http_404 2, no answer 1, no agenda 1 | " +
        "screen: 37 titles, 0 pending | 96 min",
    });
  });

  it.each([
    [
      "a refusing platform",
      { loader: { ...loader, refusedBy: ["legistar"] }, loaderExit: 1 },
      /legistar refused 5 clients/,
    ],
    ["a non-zero exit", { loaderExit: 13 }, /loader exited 13/],
    ["a killed loader", { loader: null, loaderExit: null }, /without a summary.*no counts/],
    ["script errors", { loader: { ...loader, failures: { script_error: 1 } } }, /script errors/],
    ["many failures", { loader: { ...loader, meetingsFailed: 41 } }, /41 of 400 reads failed/],
    [
      "an ageing backlog",
      { loader: { ...loader, oldestLeft: "2026-11-18" } },
      /2026-11-18 is still unread/,
    ],
    ["unscreened titles", { screen: { screened: 3, pending: 2 } }, /2 titles still unscreened/],
    ["no screen", { screen: null }, /name screen did not finish/],
  ])("starts with PROBLEM for %s", (_name, over, why) => {
    const r = rereadReport({ ...run, ...over });
    expect(r.problem).toBe(true);
    expect(r.line).toMatch(/^PROBLEM \(/);
    expect(r.line).toMatch(why);
    expect(r.line).not.toContain("\n");
  });

  it("a few failures on a small day are no problem", () => {
    const small = { ...loader, due: 3, meetings: 3, meetingsFailed: 2, left: 0, oldestLeft: null };
    expect(rereadReport({ ...run, loader: small }).problem).toBe(false);
  });
});
