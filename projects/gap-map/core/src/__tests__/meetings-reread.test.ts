import { describe, expect, it } from "vitest";
import { ESSENTIALS_REQUEUE_FLOW } from "../essentials-verify.js";
import {
  MEETINGS_PAGE_EXTRACT_FLOW,
  PAGE_EXTRACTOR_VERSION,
  SUBPAGE_READ_FLOW,
} from "../meetings-page.js";
import { recordLinkChecks, type LinkCheckReason, type LinkCheckStatus } from "../meetings-links.js";
import { REREAD_REASON, rereadWork, uncheckedLinks, uncheckedOrder } from "../meetings-reread.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const NOW = new Date("2026-12-24T12:00:00Z");
const OLD = "2026-11-20T00:00:00.000Z";
const READ = "2026-11-21T00:00:00.000Z";
const FRESH = "2026-12-23T12:00:00.000Z";

interface Page {
  verifiedAt?: string | null;
  readAt?: string | null;
  sentAt?: string;
  latest?: string;
  url?: string;
  subpages?: boolean;
}

async function seeded(pages: Page[]) {
  const { db, sqlite } = await migratedD1();
  seedGovernments(
    sqlite,
    pages.map((_, i) => ({
      id: String(i + 1),
      name: `Town of T${i + 1}`,
      state: "CO",
      status: "found",
    })),
  );
  pages.forEach((o, i) => {
    const id = i + 1;
    const g = String(id);
    sqlite
      .prepare(
        `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
         VALUES (?, ?, ?, 'manual', '2026-10-01', 'accepted')`,
      )
      .all(id, g, `https://town${g}.gov/`);
    sqlite
      .prepare(`UPDATE government_websites SET candidate_id = ? WHERE government_id = ?`)
      .all(id, g);
    sqlite
      .prepare(
        `INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
           host_kind, method, verdict, verified_at, evidence_r2_key, found_at)
         VALUES (?, ?, ?, 'meetings', ?, 'own_site', 'strong_label', 'confirmed', ?, 'k', ?)`,
      )
      .all(
        id,
        g,
        id,
        o.url ?? `https://town${g}.gov/minutes`,
        o.verifiedAt === undefined ? OLD : o.verifiedAt,
        OLD,
      );
    const run = (flow: string, method: string, at: string) =>
      sqlite
        .prepare(
          `INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
           VALUES (?, ?, 'extracted', ?, ?, ?)`,
        )
        .all(flow, g, method, JSON.stringify({ location_id: id }), at);
    if (o.readAt !== null)
      run(MEETINGS_PAGE_EXTRACT_FLOW, PAGE_EXTRACTOR_VERSION, o.readAt ?? READ);
    if (o.subpages) run(SUBPAGE_READ_FLOW, PAGE_EXTRACTOR_VERSION, READ);
    if (o.sentAt) run(ESSENTIALS_REQUEUE_FLOW, REREAD_REASON, o.sentAt);
    if (o.latest)
      sqlite
        .prepare(
          `INSERT INTO page_meeting_extractions (government_id, essential_location_id, page_url,
             snapshot_id, extractor_version, meeting_date, date_source, created_at)
           VALUES (?, ?, 'https://x.gov/', 1, ?, ?, 'link_text', ?)`,
        )
        .all(g, id, PAGE_EXTRACTOR_VERSION, o.latest, READ);
  });
  return db;
}

describe("rereadWork", () => {
  it("sends pages past the cycle, the oldest latest meeting first, pages without one last", async () => {
    const db = await seeded([
      {},
      { latest: "2026-10-01" },
      { latest: "2026-03-01" },
      { latest: "2026-12-30" }, // only an upcoming one: none held yet
    ]);
    expect(await rereadWork(db, NOW)).toEqual({ due: 4, send: [3, 2, 1, 4], read: [] });
  });

  it("leaves out what is waiting, never read, another reader's, or asked for this cycle", async () => {
    const db = await seeded([
      { verifiedAt: null },
      { readAt: null },
      { url: "https://town3.gov/AgendaCenter" },
      { subpages: true },
      { verifiedAt: "2026-12-10T00:00:00.000Z", readAt: "2026-12-11T00:00:00.000Z" },
      { sentAt: "2026-12-10T00:00:00.000Z" }, // its site did not answer: the old date stayed
      { sentAt: "2026-11-25T00:00:00.000Z" },
    ]);
    expect(await rereadWork(db, NOW)).toEqual({ due: 1, send: [7], read: [] });
  });

  it("reads a copy newer than the last read of it", async () => {
    const db = await seeded([
      { verifiedAt: FRESH },
      { verifiedAt: FRESH, readAt: "2026-12-23T13:00:00.000Z" },
    ]);
    expect(await rereadWork(db, NOW)).toEqual({ due: 0, send: [], read: [1] });
  });
});

describe("uncheckedLinks", () => {
  const START = { gov: "", id: 0 };

  async function rows(
    list: { gov: number; date?: string; agenda?: string; minutes?: string; video?: string }[],
    checks: Record<string, [LinkCheckStatus, LinkCheckReason, string?]> = {},
  ) {
    const db = await seeded([{}, {}]);
    for (const [i, r] of list.entries())
      await db
        .prepare(
          `INSERT INTO page_meeting_extractions (government_id, essential_location_id, page_url,
             snapshot_id, extractor_version, meeting_date, agenda_url, minutes_url, video_url,
             date_source, created_at)
           VALUES (?, ?, 'https://town1.gov/minutes', 1, ?, ?, ?, ?, ?, 'link_text', ?)`,
        )
        .bind(
          String(r.gov),
          r.gov,
          PAGE_EXTRACTOR_VERSION,
          r.date ?? `2026-11-${String(i + 1).padStart(2, "0")}`,
          r.agenda ?? null,
          r.minutes ?? null,
          r.video ?? null,
          READ,
        )
        .run();
    await recordLinkChecks(
      db,
      Object.entries(checks).map(([url, [status, reason, at]]) => ({
        url,
        status,
        reason,
        httpStatus: 200,
        finalUrl: url,
        contentType: null,
        checkedAt: at ?? FRESH,
      })),
    );
    return db;
  }
  const urls = (r: { links: { url: string }[] }) => r.links.map((l) => l.url);

  it("lists what was never checked or too long ago, until an answer is recorded", async () => {
    const [a, b, c, d] = ["a", "b", "c", "d"].map((n) => `https://www.town1.gov/${n}.pdf`);
    const db = await rows(
      [
        { gov: 1, agenda: a!, minutes: b! },
        { gov: 1, agenda: c! },
        { gov: 2, agenda: d! },
      ],
      { [a!]: ["live", "ok"], [c!]: ["live", "ok", "2026-08-01T00:00:00.000Z"] },
    );
    expect(await uncheckedLinks(db, START, NOW)).toEqual({
      links: [
        { government_id: "1", url: b },
        { government_id: "1", url: c },
        { government_id: "2", url: d },
      ],
      asked: ["town1.gov"],
      next: null,
    });
    await recordLinkChecks(
      db,
      [b!, c!, d!].map((url) => ({
        url,
        status: "dead" as const,
        reason: "not_found" as const,
        httpStatus: 404,
        finalUrl: url,
        contentType: null,
        checkedAt: FRESH,
      })),
    );
    expect(urls(await uncheckedLinks(db, START, NOW))).toEqual([]);
  });

  it("leaves out links whose check would show no meeting", async () => {
    const db = await rows(
      [
        { gov: 1, agenda: "https://t.gov/far.pdf", date: "2199-09-09" },
        { gov: 1, agenda: "https://t.gov/wait.pdf", minutes: "https://t.gov/robots.pdf" },
        { gov: 1, video: "https://v.example/1" },
        { gov: 1, agenda: "https://town1.gov/minutes" }, // the page itself
        { gov: 1, agenda: "ftp://t.gov/a.pdf" },
        { gov: 1, agenda: `https://t.gov/${"x".repeat(2000)}` },
        { gov: 1, agenda: "https://t.gov/web.pdf", minutes: "https://t.gov/ok.pdf" },
      ],
      {
        "https://t.gov/robots.pdf": ["unknown", "blocked_robots"],
        "https://t.gov/web.pdf": ["unknown", "html_for_document"], // dropped, like a dead link
      },
    );
    expect(urls(await uncheckedLinks(db, START, NOW))).toEqual(["https://t.gov/ok.pdf"]);
  });

  it("gives every link once over its pages", async () => {
    const links = Array.from({ length: 7 }, (_, i) => `https://t.gov/${i}.pdf`);
    const db = await rows(links.map((agenda, i) => ({ gov: i < 4 ? 1 : 2, agenda })));
    for (const size of [1, 2, 3, 4, 5]) {
      const seen: string[] = [];
      let at: { gov: string; id: number } | null = START;
      for (let n = 0; at && n < 20; n++) {
        const page: Awaited<ReturnType<typeof uncheckedLinks>> = await uncheckedLinks(
          db,
          at,
          NOW,
          size,
        );
        seen.push(...urls(page));
        at = page.next;
      }
      expect(at).toBeNull();
      expect(seen).toEqual(links);
    }
  });
});

describe("uncheckedOrder", () => {
  const all = Array.from({ length: 300 }, (_, i) => `https://t.gov/${i}.pdf`);
  it("puts the links found today first, then each other one once", () => {
    const order = uncheckedOrder(["n", "https://t.gov/5.pdf"], [...all, ...all], "2027-01-04");
    expect(order.slice(0, 2)).toEqual(["n", "https://t.gov/5.pdf"]);
    expect([...order].sort()).toEqual(["n", ...all].sort());
    expect(uncheckedOrder([], [...all].reverse(), "2027-01-04")).toEqual(
      uncheckedOrder([], all, "2027-01-04"),
    );
  });
  it("gives every link of a site a place within a few weeks, whatever never answers", () => {
    const first = new Set<string>();
    for (let d = 1; d <= 28; d++)
      for (const u of uncheckedOrder([], all, `2027-02-${String(d).padStart(2, "0")}`).slice(0, 60))
        first.add(u);
    expect(first.size).toBeGreaterThan(290);
  });
});
