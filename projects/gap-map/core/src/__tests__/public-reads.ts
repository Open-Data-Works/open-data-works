// The reads a public page, receipt or file makes, and a database where an invented name sits in every
// text column they can show. Used by the guard in both settings of screen-mode.ts.
import { expect } from "vitest";
import {
  FACT_KINDS,
  NAME_SCREEN_VERSION,
  agendaItemReceipt,
  exportGovernment,
  findFacts,
  governmentMeetings,
  governmentProfile,
  meetingReceipt,
  publishedTitles,
  screenItemTitle,
  v1ExportPage,
  voteReceipt,
} from "../index.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

export const NAME = "Zquorvath"; // pr-gate: allow (invented name)
const PERSON = `Zelmira ${NAME}`;
/** In a title not screened yet: "names" must not print it even though it names no one. */
export const HIDDEN = "quarry pond";
/** On an ordinary, screened item: proves a read really printed rows. */
export const SHOWN = "Adopt the leaf blower ordinance";

export type Db = Awaited<ReturnType<typeof migratedD1>>["db"];
type Read = { run: (db: Db) => Promise<unknown>; shows: string };

export const PUBLIC_READS: Record<string, Read> = {
  profile: { run: (db) => governmentProfile(db, "1", new Date()), shows: "Zoning Board" },
  meetings: { run: (db) => governmentMeetings(db, "1", new Date()), shows: "Zoning Board" },
  download: {
    run: async (db) => {
      const { unzipSync, strFromU8 } = await import("fflate");
      const files = unzipSync((await exportGovernment(db, "1"))!.zip);
      return Object.values(files).map((f) => strFromU8(f));
    },
    shows: "Zoning Board",
  },
  meetingReceipt: { run: (db) => meetingReceipt(db, 1), shows: "Zoning Board" },
  itemReceipts: {
    run: (db) =>
      Promise.all([
        ...[1, 2, 3].map((id) => agendaItemReceipt(db, id)),
        publishedTitles(db, [1, 2, 3, 6, 9]),
      ]),
    shows: SHOWN,
  },
  voteReceipts: {
    run: (db) => Promise.all([1, 2, 3, 6, 9].map((id) => voteReceipt(db, id))),
    shows: SHOWN,
  },
  exportedFiles: {
    run: (db) =>
      Promise.all(
        (
          [
            "meetings",
            "agenda_items",
            "agenda_item_votes",
            "meeting_documents",
            "agenda_item_attachments",
          ] as const
        ).map((t) => v1ExportPage(db, t, 0, 100)),
      ),
    shows: SHOWN,
  },
  facts: {
    run: async (db) => {
      const out = await findFacts(db, {
        asOf: "2026-12-05",
        kinds: FACT_KINDS.filter((k) => k.startsWith("agenda_")),
        thresholds: { agendaGovernments: 1, onlyOneMinStateGovernments: 1 },
        sleep: () => Promise.resolve(),
      });
      expect(out.errors).toEqual([]);
      return out;
    },
    shows: "leaf blower",
  },
};

export async function publicTextDb(): Promise<Db> {
  const d1 = await migratedD1();
  const run = (sql: string, ...p: unknown[]) => d1.sqlite.prepare(sql).all(...p);
  seedGovernments(d1.sqlite, [
    { id: "1", name: "City of One", state: "TX", status: "found", population: 9000 },
  ]);
  run("PRAGMA foreign_keys = OFF");
  run(`INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at,
           row_count)
         VALUES (2, 'agenda_legistar', 'https://webapi.example/', 'k2', 'h2', 1, '2026-11-01', 1)`);
  run(`INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
         VALUES (11, '1', 'https://one.example/', 'manual', '2026-10-01', 'accepted')`);
  run("UPDATE government_websites SET candidate_id = 11");
  run(`INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
           host_kind, method, verdict, found_at)
         VALUES (101, '1', 11, 'meetings', 'https://m.example/', 'vendor', 'vendor_link',
           'confirmed', 'x')`);
  run(`INSERT INTO meeting_sources (id, government_id, website_candidate_id,
           essential_location_id, platform, tenant, portal_url, status, created_at)
         VALUES (1, '1', 11, 101, 'legistar', 'one', 'https://m.example/', 'active', 'x')`);
  // One held meeting and one ahead of today; both names carry a party.
  const meeting = (id: number, date: string) =>
    run(
      `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id,
           body, title, meeting_date, snapshot_id, first_seen_at, updated_at)
         VALUES (?, 1, '1', 'legistar', ?, ?, ?, ?, 2, 'x', '2026-11-01')`,
      id,
      `e${id}`,
      `Zoning Board - Appeal of ${PERSON}, 12 Elm Street`,
      `Appeal of ${PERSON}`,
      date,
    );
  meeting(1, "2026-10-13");
  const soon = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
  meeting(2, soon);
  run(
    `INSERT INTO meeting_documents (meeting_id, kind, label, url, snapshot_id, first_seen_at,
         updated_at)
       VALUES (1, 'agenda', 'Agenda Packet', 'https://m.example/a', 2, 'x', 'x'),
              (1, 'other', ?, 'https://m.example/d', 2, 'x', 'x')`,
    `Appeal of ${PERSON}`,
  );
  // Item 1 is not screened yet, item 2 names a claimant, item 3 names one only in its other text.
  const item = (id: number, title: string, shown: string | null, screen: string | null) => {
    run(
      `INSERT INTO agenda_items (id, meeting_id, government_id, platform, vendor_item_id, section,
           title, matter_file, action, outcome, outcome_raw, snapshot_id, first_seen_at, updated_at)
         VALUES (?, 1, '1', 'legistar', ?, ?, ?, ?, ?, 'passed', ?, 2, 'x', 'x')`,
      id,
      `v${id}`,
      `Appeal of ${PERSON}`,
      title,
      `Claim of ${PERSON}`,
      `Granted the appeal of ${PERSON}`,
      `Pass, appeal of ${PERSON}`,
    );
    run(
      "UPDATE agenda_items SET title_public = ?, name_screen = ? WHERE id = ?",
      shown,
      screen,
      id,
    );
    run(
      `INSERT INTO agenda_item_attachments (agenda_item_id, vendor_attachment_id, label, url, snapshot_id, updated_at)
         VALUES (?, 'f', ?, 'https://m.example/f', 2, 'x')`,
      id,
      `Letter from ${PERSON}`,
    );
    for (const [n, vote] of ["yes", "yes", "no"].entries())
      run(
        `INSERT INTO agenda_item_votes (agenda_item_id, motion_seq, motion, person_name, vote,
             snapshot_id, updated_at)
           VALUES (?, 0, ?, ?, ?, 2, 'x')`,
        id,
        `Move to approve the claim of ${PERSON}`,
        `Member ${n}`,
        vote,
      );
  };
  item(1, `Approve the submarine ride at the ${HIDDEN}`, null, null);
  const claim = `Settle the claim of ${PERSON}`;
  item(2, claim, screenItemTitle(claim).titlePublic, NAME_SCREEN_VERSION);
  item(3, SHOWN, null, NAME_SCREEN_VERSION);
  return d1.db;
}
