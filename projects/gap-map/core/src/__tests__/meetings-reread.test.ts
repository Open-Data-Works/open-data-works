import { describe, expect, it } from "vitest";
import { ESSENTIALS_REQUEUE_FLOW } from "../essentials-verify.js";
import {
  MEETINGS_PAGE_EXTRACT_FLOW,
  PAGE_EXTRACTOR_VERSION,
  SUBPAGE_READ_FLOW,
} from "../meetings-page.js";
import { REREAD_REASON, rereadWork } from "../meetings-reread.js";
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
