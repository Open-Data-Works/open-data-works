import { describe, expect, it } from "vitest";
import {
  vendorPace,
  PLATFORM_REFUSAL_FLOW,
  PLATFORM_REFUSAL_STATUSES,
  REFUSALS_TO_STOP,
  REFUSALS_TO_STOP_KNOWN,
  REFUSALS_TO_STOP_NEW,
  RefusalStop,
  parsePlatformRefusal,
  recordPlatformRefusal,
  slowSiteDelayMs,
} from "../platform-refusal.js";
import { reloadOrder } from "../meetings-reload.js";
import type { DueMeetingSource } from "../meetings-reload.js";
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

  it("a refused robots.txt counts as its client's refusal, and stops nothing alone", () => {
    const s = new RefusalStop();
    s.note("civicclerk", "a", "robots_wall_403");
    expect(s.stopped("civicclerk")).toBe(false);
    for (const c of ["b", "c"]) s.note("civicclerk", c, "wall_403");
    expect(s.stopped("civicclerk")).toBe(true);
    expect(s.refusals("civicclerk")[0]).toEqual({ tenant: "a", reason: "robots_wall_403" });
  });

  it("takes more clients nobody has read, or that refused last time too, and adds them up", () => {
    const stopsAfter = (limits: number[]) => {
      const s = new RefusalStop();
      const i = limits.findIndex((limit, n) => {
        s.note("escribe", `c${n}`, "wall_401", limit);
        return s.stopped("escribe");
      });
      return i + 1;
    };
    const many = (limit: number) => Array<number>(20).fill(limit);
    expect(stopsAfter(many(REFUSALS_TO_STOP))).toBe(3);
    expect(stopsAfter(many(REFUSALS_TO_STOP_NEW))).toBe(5);
    expect(stopsAfter(many(REFUSALS_TO_STOP_KNOWN))).toBe(10);
    expect(stopsAfter([3, 3, ...many(REFUSALS_TO_STOP_KNOWN)])).toBe(6);
  });

  it("records a client's refusal only after another answer, and never once the platform stopped", async () => {
    const s = new RefusalStop();
    const seen: string[] = [];
    const refuse = (c: string) => {
      s.note("legistar", c, "wall_403");
      s.hold(
        "legistar",
        c,
        () => {
          seen.push(`settled ${c}`);
          return Promise.resolve();
        },
        () => seen.push(`dropped ${c}`),
      );
      return s.settle();
    };
    await refuse("one");
    expect(seen).toEqual([]);
    expect(s.waits("legistar", "one")).toBe(true);
    s.note("legistar", "open", null);
    await s.settle();
    expect(seen).toEqual(["settled one"]);
    // Known to refuse by itself: recorded at once, and no sign of a platform refusing.
    await refuse("one");
    expect(seen).toEqual(["settled one", "settled one"]);
    for (const c of cities) await refuse(c);
    expect(s.stopped("legistar")).toBe(true);
    // An answer that was on its way settles nothing.
    s.note("legistar", "late", null);
    await s.settle();
    expect(s.drop()).toEqual({ legistar: cities.length });
    expect(seen.slice(2)).toEqual(cities.map((c) => `dropped ${c}`));
  });
});

describe("RefusalStop, Municode Meetings", () => {
  it.each(["wall_403", "wall_200", "robots", "robots_crawl_delay", "robots_changed"])(
    "%s stops it at once",
    (f) => {
      const s = new RefusalStop();
      s.note("municode_meetings", "a-wi", null);
      // Also from a client whose last answer was a failure.
      s.note("municode_meetings", "b-wi", f, REFUSALS_TO_STOP_KNOWN);
      expect(s.stopped("municode_meetings")).toBe(true);
      expect(s.refusals("municode_meetings")).toEqual([{ tenant: "b-wi", reason: f }]);
    },
  );

  it.each(["no_answer", "http_404", "http_503", "robots_unreachable"])("%s does not", (f) => {
    const s = new RefusalStop();
    s.note("municode_meetings", "a-wi", f);
    expect(s.stopped("municode_meetings")).toBe(false);
  });
});

describe("reloadOrder", () => {
  const source = (tenant: string, lastComplete: string | null, failing = false) =>
    ({ platform: "legistar", tenant, lastComplete, failing, id: 0 }) as DueMeetingSource;
  const names = (all: DueMeetingSource[]) => reloadOrder(all).map((s) => s.tenant);

  it("goes oldest first, every third and the last one read most recently, and loses none", () => {
    const days = ["01", "02", "03", "04", "05", "06", "07", "08"];
    const all = [
      source("new", null),
      source("shut", "2026-12-09", true),
      ...days.map((d) => source(d, `2026-12-${d}`)),
    ];
    expect(names(all)).toEqual(["new", "01", "07", "02", "03", "06", "04", "shut", "05", "08"]);
    expect(names([source("new", null)])).toEqual(["new"]);
    expect(names([])).toEqual([]);
  });

  it("spreads the ones that let us in when they are few", () => {
    const shut = Array.from({ length: 10 }, (_, i) => source(`x${i}`, null));
    const good = Array.from({ length: 3 }, (_, i) => source("G", `2026-12-0${i + 1}`));
    const order = names([...shut, ...good]).map((t) => t[0]);
    expect(order.join("")).toBe("xxxxGxxxxGxxG");
  });

  it("old sources that refuse by themselves never stop the platform, and are recorded", () => {
    const shut = ["w1", "w2", "w3", "w4"];
    const all = [
      ...shut.map((t) => source(t, "2026-12-01")),
      ...["a", "b", "c", "d"].map((t, i) => source(t, `2026-12-0${i + 2}`)),
    ];
    const s = new RefusalStop();
    let settled = 0;
    for (const t of names(all)) {
      s.note("legistar", t, shut.includes(t) ? "wall_403" : null);
      if (shut.includes(t)) s.hold("legistar", t, () => Promise.resolve(void settled++));
      void s.settle();
    }
    expect(s.stopped("legistar")).toBe(false);
    expect(s.drop()).toEqual({});
    expect(settled).toBe(4);
  });

  it("keeps each platform's places", () => {
    const civic = { ...source("x", "2026-12-02"), platform: "civicclerk" } as DueMeetingSource;
    expect(names([source("a", "2026-12-01"), civic, source("b", "2026-12-03")])).toEqual([
      "a",
      "x",
      "b",
    ]);
  });
});

describe("the record of a platform's refusal", () => {
  const body = {
    platform: "legistar",
    script: "meetings-load.mjs",
    refusals: [{ tenant: "a", reason: "robots_wall_403" }],
  };

  it("accepts what the loaders send and refuses the rest", () => {
    expect(parsePlatformRefusal(body)).toEqual({ ...body, passedOn: [] });
    for (const bad of [
      null,
      { ...body, platform: "x" },
      { ...body, script: "a b" },
      { ...body, refusals: [] },
      { ...body, refusals: [{ tenant: "a", reason: "http_500" }] },
      { ...body, refusals: [{ tenant: "", reason: "wall_403" }] },
    ])
      expect(parsePlatformRefusal(bad)).toHaveProperty("error");
  });

  it("is one flow_runs row of its own flow, about the platform", async () => {
    const { db } = await migratedD1();
    const input = parsePlatformRefusal(body);
    if ("error" in input) throw new Error(input.error);
    await recordPlatformRefusal(db, input, new Date("2026-12-23T17:09:00Z"));
    const { results } = await db.prepare("SELECT * FROM flow_runs").all<Record<string, unknown>>();
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      flow: PLATFORM_REFUSAL_FLOW,
      subject_id: "legistar",
      status: PLATFORM_REFUSAL_STATUSES[0],
      method: "meetings-load.mjs",
      failure_reason: "robots_wall_403",
    });
  });
});

describe("slowSiteDelayMs", () => {
  it("is a minute for every iQM2 address on record, and null for what other passes may open", () => {
    for (const url of [
      "http://sampletownny.iqm2.com/Citizens/Default.aspx",
      "https://sampletownny.iqm2.com/citizens/",
      "https://sampletownny.iqm2.com/Citizens/calendar.aspx?From=1/1/2025&To=12/31/2025",
      "https://sampletownny.iqm2.com/Citizens/Search.aspx",
      "http://sampletownny.iqm2.com/",
    ])
      expect(slowSiteDelayMs(url), url).toBe(60_000);
    for (const url of [
      "https://sampletown-ny.municodemeetings.com/",
      "https://sampletown.legistar.com/Calendar.aspx",
      "https://www.sampletown.gov/iqm2.com",
    ])
      expect(slowSiteDelayMs(url), url).toBeNull();
  });
});

describe("vendorPace", () => {
  it("keeps one pace for all of a vendor's sites, robots.txt and http included", () => {
    const iqm2 = { key: "platform iqm2", delayMs: 60_000 };
    expect(vendorPace("https://bullochga.iqm2.com/robots.txt")).toEqual(iqm2);
    expect(vendorPace("http://hobokennj.iqm2.com/Citizens/Calendar.aspx")).toEqual(iqm2);
    expect(vendorPace("https://clearlake-ca.municodemeetings.com/robots.txt")).toEqual({
      key: "platform municode_meetings",
      delayMs: 15_000,
    });
  });
  it("leaves every other site to its own pace", () => {
    for (const url of ["https://x.gov/AgendaCenter", "https://webapi.legistar.com/v1/x/events"])
      expect(vendorPace(url)).toBeNull();
  });
});
