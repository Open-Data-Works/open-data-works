import { describe, expect, it } from "vitest";
import {
  LOOKUP_CONTROLS,
  LOOKUP_PLATFORMS,
  LOOKUP_SOURCE,
  MAX_LOOKUPS,
  MEETINGS_LOOKUP_FLOW,
  isOpenMeeting,
  judgeLookup,
  lookupControls,
  lookupProblem,
  meetingLookupUrl,
  parseLookupAnswers,
  type LookupAnswer,
  type LookupPlatform,
} from "../meetings-lookup.js";
import {
  WITHDRAWAL_PLATFORMS,
  listMeetingSources,
  meetingListingUrl,
  parseMeetingComplete,
  recordMeetingListingComplete,
  recordMeetingSnapshot,
  refreshMeetingSources,
  type MeetingListingCompleteInput,
} from "../meetings.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const TENANT = "sampleville";
const LOADED = new Date("2026-12-09T10:00:00Z");
const ASKED = "2026-12-09T10:01:00.000Z";
const NOW = new Date("2026-12-09T10:05:00Z");
const range = (from: number, n: number) => Array.from({ length: n }, (_, i) => String(from + i));
const answerOf =
  (platform: LookupPlatform) =>
  (id: string, status: number, over: Partial<LookupAnswer> = {}): LookupAnswer => ({
    id,
    url: meetingLookupUrl(platform, TENANT, id)!,
    status,
    at: ASKED,
    body:
      status === 200
        ? JSON.stringify({ [platform === "legistar" ? "EventId" : "id"]: Number(id) })
        : "",
    ...over,
  });
const answer = answerOf("civicclerk");

describe("the rules of a lookup", () => {
  it("names a platform the sweep covers, and one address per meeting number", () => {
    for (const p of LOOKUP_PLATFORMS) expect(WITHDRAWAL_PLATFORMS).toContain(p);
    expect(meetingLookupUrl("civicclerk", "aa", "12")).toBe(
      "https://aa.api.civicclerk.com/v1/Events/12",
    );
    expect(meetingLookupUrl("legistar", "aa", "12")).toBe(
      "https://webapi.legistar.com/v1/aa/events/12",
    );
    for (const id of ["", "1/2", "12?x", "-1", "1e3"])
      for (const p of LOOKUP_PLATFORMS) expect(meetingLookupUrl(p, "aa", id)).toBeNull();
  });

  it("spreads the controls over the listing", () => {
    expect(lookupControls(range(1, 90))).toEqual(["16", "46", "76"]);
    expect(lookupControls(["5", "5", "6"])).toEqual(["5", "6"]);
    expect(lookupControls(range(1, 3))).toHaveLength(LOOKUP_CONTROLS);
  });

  it("takes 200 only with the meeting's own record, and 404 only for a held one", () => {
    expect(isOpenMeeting("civicclerk", answer("7", 200))).toBe(true);
    expect(isOpenMeeting("civicclerk", answer("7", 200, { body: '{"id":8}' }))).toBe(false);
    expect(isOpenMeeting("civicclerk", answer("7", 200, { body: "null" }))).toBe(false);
    // Each platform names the id its own way; the other's field proves nothing.
    expect(isOpenMeeting("legistar", answerOf("legistar")("7", 200))).toBe(true);
    expect(isOpenMeeting("legistar", answer("7", 200))).toBe(false);
    expect(lookupProblem("civicclerk", answer("7", 404), false)).toBeNull();
    expect(lookupProblem("civicclerk", answer("7", 404), true)).toMatch(
      /did not open \(http_404\)/,
    );
    expect(lookupProblem("civicclerk", answer("7", 500), false)).toBe("http_500");
    expect(lookupProblem("civicclerk", answer("7", 200, { body: "<html>" }), false)).toBe(
      "not the meeting",
    );
  });

  it("refuses answers of the wrong shape, and more than a lookup can hold", () => {
    expect(parseLookupAnswers([answer("1", 404)])).toEqual([answer("1", 404)]);
    for (const bad of [
      {},
      [null],
      [{ ...answer("1", 404), status: "404" }],
      [{ ...answer("1", 404), at: "today" }],
      [{ ...answer("1", 404), body: undefined }],
      range(1, MAX_LOOKUPS + LOOKUP_CONTROLS + 1).map((id) => answer(id, 404)),
    ])
      expect(parseLookupAnswers(bad)).toBeNull();
  });

  it("proves nothing with another tenant's, an old, a repeated or a failed answer", () => {
    const load = {
      platform: "civicclerk" as const,
      tenant: TENANT,
      listedIds: new Set(["1", "2", "3"]),
      after: LOADED.getTime(),
      before: NOW.getTime(),
    };
    const controls = ["1", "2", "3"].map((id) => answer(id, 200));
    expect(judgeLookup([...controls, answer("9", 404), answer("8", 200)], load)).toEqual({
      gone: new Set(["9"]),
      open: new Set(["8"]),
    });
    for (const [bad, why] of [
      [
        [...controls, answer("9", 404, { url: meetingLookupUrl("civicclerk", "other", "9")! })],
        /address/,
      ],
      [[...controls, answer("9", 404, { at: "2026-12-08T10:00:00Z" })], /after the listing/],
      [[...controls, answer("9", 404, { at: "2026-12-10T10:00:00Z" })], /after the listing/],
      [[...controls, answer("9", 404), answer("9", 404)], /twice/],
      [[controls[0]!, controls[0]!, controls[1]!, answer("9", 404)], /twice/],
      [[...controls, answer("9", 403)], /http_403/],
      [[...controls.slice(1), answer("1", 404), answer("9", 404)], /did not open/],
      [[...controls.slice(1), answer("9", 404)], /needs 3 listed/],
    ] as const)
      expect(judgeLookup(bad, load)).toMatchObject({ error: expect.stringMatching(why) as string });
  });
});

const PORTAL: Record<LookupPlatform, string> = {
  civicclerk: `https://${TENANT}.portal.civicclerk.com/`,
  legistar: `https://${TENANT}.legistar.com/Calendar.aspx`,
};
/** One platform's listing with these meetings on it. */
const listingBody = (platform: LookupPlatform, ids: string[]) =>
  JSON.stringify(
    platform === "legistar"
      ? ids.map((id) => ({
          EventId: Number(id),
          EventBodyName: "Council",
          EventDate: "2027-02-01T00:00:00",
          EventTime: "6:00 PM",
        }))
      : {
          value: ids.map((id) => ({
            id: Number(id),
            eventName: "Council",
            categoryName: "Council",
            startDateTime: "2027-02-01T18:00:00Z",
            publishedFiles: [],
          })),
        },
  );

describe.each(LOOKUP_PLATFORMS)(
  "a held %s source, settled by looking its meetings up",
  (platform) => {
    const answer = answerOf(platform);
    interface Stored {
      id: string;
      date?: string;
      agenda?: boolean;
      /** Only in meeting_documents, not on the row. */
      minutesDocument?: boolean;
      /** Stored before migration 0021. */
      old?: boolean;
    }
    /** A source whose listing of `LOADED` has ids 1..listed; `unlisted` were stored before it. */
    async function source(listed: number, unlisted: Stored[]) {
      const { db, sqlite } = await migratedD1();
      seedGovernments(sqlite, [{ id: "1", name: "City of Sampleville", status: "found" }]);
      const run = (sql: string, ...binds: (string | number | null)[]) =>
        sqlite.prepare(sql).all(...binds);
      run(`INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
         VALUES (1, '1', 'https://sampleville.gov/', 'manual', '2026-10-01', 'accepted')`);
      run(
        `UPDATE government_websites SET website_url = 'https://sampleville.gov/', candidate_id = 1`,
      );
      run(
        `INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
                                        host_kind, method, verdict, found_at)
       VALUES (1, '1', 1, 'meetings', ?, 'vendor', 'vendor_link', 'confirmed', '2026-10-01')`,
        PORTAL[platform],
      );
      await refreshMeetingSources(db);
      const sourceId = (await listMeetingSources(db, { platform }))[0]!.id;
      const files = new Map<string, ArrayBuffer>();
      const r2 = {
        put: (key: string, data: ArrayBuffer) => {
          files.set(key, data);
          return Promise.resolve({});
        },
      } as unknown as R2Bucket;
      const load = (ids: string[], at: Date) =>
        recordMeetingSnapshot(
          db,
          r2,
          {
            meetingSourceId: sourceId,
            url: meetingListingUrl(platform, TENANT, "2025-12-09"),
            contentType: "application/json",
            body: listingBody(platform, ids),
          },
          at,
        );
      const first = await load([...range(1, listed), "999"], new Date("2026-11-20T10:00:00Z"));
      run(`DELETE FROM meeting_details WHERE meeting_id IN
           (SELECT id FROM meetings WHERE vendor_event_id = '999')`);
      run(`DELETE FROM meetings WHERE vendor_event_id = '999'`);
      for (const m of unlisted) {
        const [row] = run(
          `INSERT INTO meetings (meeting_source_id, government_id, platform, vendor_event_id, body,
           meeting_date, agenda_url, snapshot_id, first_seen_at, updated_at)
         VALUES (?, '1', '${platform}', ?, 'Council', ?, ?, ?, '2026-11-20', '2026-11-20') RETURNING id`,
          sourceId,
          m.id,
          m.date ?? "2027-03-01",
          m.agenda ? "https://example.gov/a.pdf" : null,
          first.snapshotId,
        ) as { id: number }[];
        if (m.minutesDocument)
          run(
            `INSERT INTO meeting_documents (meeting_id, kind, url, snapshot_id, first_seen_at, updated_at)
           VALUES (?, 'minutes', 'https://example.gov/m.pdf', ?, 'x', 'x')`,
            row!.id,
            first.snapshotId,
          );
        if (!m.old)
          run(
            `INSERT INTO meeting_details (meeting_id, last_seen_at, last_seen_snapshot_id, updated_at)
           VALUES (?, '2026-11-20T10:00:00.000Z', ?, 'x')`,
            row!.id,
            first.snapshotId,
          );
      }
      const inputOf = (l: Awaited<ReturnType<typeof load>>): MeetingListingCompleteInput => ({
        meetingSourceId: sourceId,
        since: "2025-12-09",
        until: null,
        loadedFrom: l.loadedAt,
        loadedThrough: l.loadedAt,
        listedIds: l.listedIds,
        snapshotId: l.snapshotId!,
      });
      const input = inputOf(await load(range(1, listed), LOADED));
      const complete = (more: Partial<MeetingListingCompleteInput> = {}, now = NOW) =>
        recordMeetingListingComplete(db, { ...input, ...more }, now, r2);
      const withdrawn = () =>
        (
          run(`SELECT m.vendor_event_id id, d.withdrawn_snapshot_id s FROM meeting_details d
             JOIN meetings m ON m.id = d.meeting_id WHERE d.withdrawn_at IS NOT NULL
             ORDER BY m.id`) as { id: string; s: number }[]
        ).map((r) => r);
      const runs = (flow = "meetings_complete") =>
        (
          run(`SELECT status, detail FROM flow_runs WHERE flow = ? ORDER BY id`, flow) as {
            status: string;
            detail: string;
          }[]
        ).map((r) => ({ status: r.status, ...(JSON.parse(r.detail) as Record<string, unknown>) }));
      /** The same listing again, `days` later. */
      const again = async (days: number, more: Partial<MeetingListingCompleteInput> = {}) => {
        const at = new Date(LOADED.getTime() + days * 86_400_000);
        const next = inputOf(await load(range(1, listed), at));
        return complete({ ...next, ...more }, new Date(at.getTime() + 300_000));
      };
      return { db, run, files, input, complete, withdrawn, runs, again, load };
    }
    const controls = ["1", "2", "3"].map((id) => answer(id, 200));
    const twenty = range(100, 20);
    const plain = (ids: string[], over: Partial<Stored> = {}) => ids.map((id) => ({ id, ...over }));

    it("names the held ids and writes nothing; without can_look_up it holds as before", async () => {
      const s = await source(10, plain(twenty));
      expect(await s.complete({ canLookUp: true })).toEqual({
        outcome: "needs_lookup",
        seen: 10,
        withdrawn: 0,
        unseen: 20,
        listed: 10,
        lookupIds: twenty,
      });
      expect(s.runs()).toEqual([]);
      expect(await s.complete({ canLookUp: true, dryRun: true })).toMatchObject({
        reason: "suspicious",
        unseen: 20,
      });
      expect(await s.complete()).toMatchObject({ outcome: "skipped", reason: "suspicious" });
      expect(s.runs()).toMatchObject([{ status: "skipped", unseen: 20 }]);
      expect(s.withdrawn()).toEqual([]);
    });

    it("marks all of them when all answer 404, on the stored answers", async () => {
      const s = await source(10, plain(twenty));
      const lookup = [...controls, ...twenty.map((id) => answer(id, 404))];
      expect(await s.complete({ lookup })).toEqual({
        outcome: "swept",
        seen: 10,
        withdrawn: 20,
        undetailed: 0,
        lookedUp: 20,
        gone: 20,
        open: 0,
        kept: 0,
        refused: 0,
      });
      const [snap] = s.run(
        `SELECT id, r2_key FROM source_snapshots WHERE source = ?`,
        LOOKUP_SOURCE,
      ) as {
        id: number;
        r2_key: string;
      }[];
      expect(s.withdrawn()).toEqual(twenty.map((id) => ({ id, s: snap!.id })));
      const file = JSON.parse(new TextDecoder().decode(s.files.get(snap!.r2_key))) as object;
      expect(file).toMatchObject({ tenant: TENANT, answers: lookup });
      expect(s.runs()).toMatchObject([{ status: "swept", gone: 20, lookedUp: 20 }]);
      expect(s.runs(MEETINGS_LOOKUP_FLOW)).toMatchObject([
        { status: "settled", snapshotId: snap!.id, gone: 20, openIds: [], keptIds: [] },
      ]);
    });

    it("keeps one that opens, looks it up again next time, and marks it once it is gone", async () => {
      const s = await source(10, plain(twenty));
      const lookup = [...controls, ...twenty.map((id) => answer(id, id === "105" ? 200 : 404))];
      expect(await s.complete({ lookup })).toMatchObject({ withdrawn: 19, gone: 19, open: 1 });
      // One unlisted meeting is far under the 25% rule: without the record it would be marked now.
      expect(await s.complete()).toMatchObject({ outcome: "swept", withdrawn: 0, open: 1 });
      expect(await s.again(7)).toMatchObject({ outcome: "swept", withdrawn: 0, open: 1 });
      expect(await s.again(14, { canLookUp: true })).toMatchObject({
        outcome: "needs_lookup",
        lookupIds: ["105"],
      });
      const later = "2026-12-23T10:01:00.000Z";
      const gone = [
        ...controls.map((c) => ({ ...c, at: later })),
        answer("105", 404, { at: later }),
      ];
      expect(await s.again(14, { lookup: gone })).toMatchObject({ withdrawn: 1, gone: 1, open: 0 });
      expect(s.withdrawn()).toHaveLength(20);
    });

    it("keeps past meetings with a stored agenda or minutes, now and at the next sweeps", async () => {
      const s = await source(10, [
        ...plain(twenty),
        { id: "200", date: "2026-12-08", agenda: true },
        { id: "201", date: "2026-12-08", minutesDocument: true },
        { id: "202", date: "2026-12-08" }, // past, nothing stored
        { id: "203", date: "2026-12-09", agenda: true }, // the load day itself is not past
      ]);
      const ask = [...twenty, "202", "203"];
      expect(await s.complete({ canLookUp: true })).toMatchObject({ lookupIds: ask, unseen: 24 });
      const lookup = [...controls, ...ask.map((id) => answer(id, 404))];
      expect(await s.complete({ lookup })).toMatchObject({ withdrawn: 22, lookedUp: 22, kept: 2 });
      expect(s.runs()).toMatchObject([{ kept: 2 }]);
      expect(s.runs(MEETINGS_LOOKUP_FLOW)).toMatchObject([{ keptIds: ["200", "201"] }]);
      expect(await s.complete({ canLookUp: true })).toMatchObject({ withdrawn: 0, kept: 2 });
      expect(await s.again(7, { canLookUp: true })).toMatchObject({ outcome: "swept", kept: 2 });
      expect(s.withdrawn().map((m) => m.id)).toEqual(ask);
    });

    it("settles only the ones with no details row when only they are held", async () => {
      const s = await source(20, [...plain(twenty, { old: true }), ...plain(["300", "301"])]);
      expect(await s.complete({ canLookUp: true })).toMatchObject({
        outcome: "needs_lookup",
        lookupIds: twenty,
      });
      const lookup = [...controls, ...twenty.map((id) => answer(id, 404))];
      const done = await s.complete({ lookup });
      expect(done).toMatchObject({ withdrawn: 22, undetailed: 20, gone: 20, refused: 0 });
      expect(done.heldUndetailed).toBeUndefined();
      // The two the rule never held rest on the listing, as before.
      const by = new Map(s.withdrawn().map((m) => [m.id, m.s]));
      expect([by.get("300"), by.get("301")]).toEqual([s.input.snapshotId, s.input.snapshotId]);
      expect(by.get("100")).not.toBe(s.input.snapshotId);
    });

    it("never marks an id it had not found unlisted itself, and counts it", async () => {
      const s = await source(10, [
        ...plain(twenty),
        { id: "200", date: "2026-12-08", agenda: true },
        { id: "400", date: "2025-01-01" }, // outside the window
      ]);
      const claimed = [...twenty, "200", "400", "777"];
      const lookup = [...controls, ...claimed.map((id) => answer(id, 404))];
      expect(await s.complete({ lookup })).toMatchObject({ withdrawn: 20, refused: 3 });
      expect(s.withdrawn().map((m) => m.id)).toEqual(twenty);
    });

    it("refuses answers that prove nothing, and marks nothing", async () => {
      const s = await source(10, plain(twenty));
      const all = twenty.map((id) => answer(id, 404));
      for (const [lookup, why] of [
        [[...controls.slice(1), answer("1", 404), ...all], /did not open/],
        [[...controls.slice(1), ...all], /needs 3 listed/],
        [[...controls, ...all.slice(1)], /cover every held/],
        [[...controls, ...all.slice(1), answer("100", 403)], /http_403/],
      ] as const)
        await expect(s.complete({ lookup })).rejects.toThrow(why);
      expect(s.withdrawn()).toEqual([]);
      expect(s.runs()).toEqual([]);
      expect(s.run(`SELECT id FROM source_snapshots WHERE source = ?`, LOOKUP_SOURCE)).toEqual([]);
    });

    it("holds a source with more than MAX_LOOKUPS, and says how many", async () => {
      const s = await source(10, plain(range(1000, MAX_LOOKUPS + 1)));
      expect(await s.complete({ canLookUp: true })).toMatchObject({
        reason: "suspicious",
        overLookupCap: MAX_LOOKUPS + 1,
      });
      expect(s.withdrawn()).toEqual([]);
    });

    it("does not mark an open or a kept one when the call fails once the lookup is written", async () => {
      const s = await source(10, [
        ...plain(twenty),
        { id: "200", date: "2026-12-08", agenda: true },
      ]);
      const lookup = [...controls, ...twenty.map((id) => answer(id, id === "105" ? 200 : 404))];
      // The run log refuses the sweep's own row, after the marks: the loader posts the same again.
      s.run(`CREATE TRIGGER fail BEFORE INSERT ON flow_runs WHEN NEW.flow = 'meetings_complete'
           BEGIN SELECT RAISE(ABORT, 'D1 is down'); END`);
      await expect(s.complete({ lookup })).rejects.toThrow(/D1 is down/);
      s.run(`DROP TRIGGER fail`);
      expect(await s.complete({ lookup })).toMatchObject({ withdrawn: 0, open: 1, kept: 1 });
      expect(await s.again(7)).toMatchObject({ withdrawn: 0, open: 1, kept: 1 });
      expect(s.withdrawn()).toHaveLength(19);
    });

    it("holds as before when fewer meetings are listed than a lookup needs", async () => {
      const s = await source(2, plain(twenty));
      expect(await s.complete({ canLookUp: true })).toMatchObject({
        reason: "suspicious",
        unseen: 20,
        tooFewListed: true,
      });
      expect(s.runs()).toMatchObject([{ status: "skipped" }]);
    });

    it("asks for a kept one once it has a date ahead", async () => {
      const s = await source(10, [
        ...plain(twenty),
        { id: "200", date: "2026-12-08", agenda: true },
      ]);
      const lookup = [...controls, ...twenty.map((id) => answer(id, 404))];
      expect(await s.complete({ lookup })).toMatchObject({ kept: 1 });
      s.run(`UPDATE meetings SET meeting_date = '2027-02-01' WHERE vendor_event_id = '200'`);
      expect(await s.again(7)).toMatchObject({ outcome: "swept", withdrawn: 0, open: 1 });
      expect(await s.again(14, { canLookUp: true })).toMatchObject({ lookupIds: ["200"] });
    });

    it("counts them as kept when every held one is past with an agenda", async () => {
      const s = await source(10, plain(twenty, { date: "2026-12-08", agenda: true }));
      expect(await s.complete({ canLookUp: true })).toMatchObject({
        reason: "suspicious",
        kept: 20,
      });
      expect(s.withdrawn()).toEqual([]);
    });

    it("does not apply the answers once the source was asked again", async () => {
      const s = await source(10, plain(twenty));
      await s.load(range(1, 10).reverse(), new Date("2026-12-09T10:03:00Z"));
      const lookup = [...controls, ...twenty.map((id) => answer(id, 404))];
      expect(await s.complete({ canLookUp: true })).toMatchObject({ reason: "newer_load" });
      expect(await s.complete({ lookup })).toMatchObject({ reason: "newer_load" });
      expect(s.withdrawn()).toEqual([]);
    });

    it("reads the two new fields of the post, and refuses bad ones", () => {
      const ok = {
        meeting_source_id: 3,
        since: "2025-01-01",
        loaded_from: "2026-11-27T10:00:00.000Z",
        loaded_through: "2026-11-27T10:00:09.000Z",
        listed_ids: ["1"],
        snapshot_id: 9,
      };
      expect(
        parseMeetingComplete({ ...ok, can_look_up: true, lookup: [answer("1", 200)] }),
      ).toMatchObject({ ok: true, input: { canLookUp: true, lookup: [answer("1", 200)] } });
      for (const bad of [{ can_look_up: 1 }, { lookup: {} }, { lookup: null }, { lookup: [{}] }])
        expect(parseMeetingComplete({ ...ok, ...bad }).ok).toBe(false);
    });
  },
);
