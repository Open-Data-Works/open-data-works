import { describe, expect, it, vi } from "vitest";
import { parseExploreFilters, type ExploreFilters } from "../explore.js";
import {
  EXPORT_DAILY_MAX,
  EXPORT_LINK_DAYS,
  EXPORT_MAX_ATTEMPTS,
  EXPORT_PENDING_MAX,
  EXPORT_RETAIN_DAYS,
  EXPORT_STATUSES,
  createExportRequest,
  getExportDownload,
  newExportId,
  normalizeEmail,
  processNextExport,
  purgeExports,
  type Mailer,
} from "../explore-requests.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const NOW = new Date("2026-12-14T12:00:00Z");
const filters = (q = "state=AL"): ExploreFilters => {
  const r = parseExploreFilters(new URLSearchParams(q));
  if (!r.ok) throw new Error(r.error);
  return r.filters;
};

function fakeBucket() {
  const store = new Map<string, string>();
  const bucket = {
    put: vi.fn((k: string, v: string) => {
      store.set(k, v);
      return Promise.resolve();
    }),
    get: vi.fn((k: string) =>
      Promise.resolve(store.has(k) ? { body: new Response(store.get(k)).body } : null),
    ),
    delete: vi.fn((k: string) => {
      store.delete(k);
      return Promise.resolve();
    }),
  };
  return { bucket: bucket as unknown as R2Bucket, store, raw: bucket };
}

async function seeded() {
  const t = await migratedD1();
  seedGovernments(t.sqlite, [
    { id: "1", name: "Daphne", state: "AL", status: "found" },
    { id: "2", name: "Spanish Fort", state: "AL" },
    { id: "3", name: "Dayton", state: "OH" },
  ]);
  return t;
}
const row = (sqlite: Awaited<ReturnType<typeof seeded>>["sqlite"], id: string) =>
  sqlite.prepare(`SELECT * FROM export_requests WHERE id = ?`).get(id)!;

const okMailer = () => {
  const send = vi.fn(() => Promise.resolve({}));
  return { mailer: { send } as Mailer, send };
};
const deps = (t: Awaited<ReturnType<typeof seeded>>, b: R2Bucket, mailer: Mailer, now = NOW) => ({
  db: t.db,
  bucket: b,
  mailer,
  baseUrl: "https://opendataworks.org/",
  from: "exports@mail.example.test",
  now,
});

describe("normalizeEmail", () => {
  it("accepts ordinary addresses and lower-cases them", () => {
    expect(normalizeEmail("  Jane.Doe+x@Example.ORG ")).toBe("jane.doe+x@example.org");
  });
  it("refuses anything else", () => {
    for (const bad of [
      "",
      "a@b",
      "a b@c.org",
      "<a@b.org>",
      "a@b.org, c@d.org",
      "x".repeat(250) + "@a.org",
      5,
      null,
    ]) {
      expect(normalizeEmail(bad)).toBeNull();
    }
  });
});

describe("createExportRequest", () => {
  it("stores the canonical query, retention date and email; refuses empty results", async () => {
    const t = await seeded();
    const r = await createExportRequest(t.db, {
      email: "a@b.org",
      filters: filters("state=AL&format=json"),
      now: NOW,
    });
    expect(r).toMatchObject({ ok: true, rows: 2 });
    if (!r.ok) throw new Error();
    const stored = row(t.sqlite, r.id);
    expect(stored).toMatchObject({
      email: "a@b.org",
      status: "pending",
      format: "json",
      attempts: 0,
    });
    expect(stored.query).toContain("state=AL");
    expect(stored.purge_after).toBe(
      new Date(NOW.getTime() + EXPORT_RETAIN_DAYS * 86_400_000).toISOString(),
    );
    expect(
      await createExportRequest(t.db, { email: "a@b.org", filters: filters("state=WY"), now: NOW }),
    ).toEqual({ ok: false, reason: "empty" });
  });

  it("stops at the waiting and daily caps", async () => {
    const t = await seeded();
    for (let i = 0; i < EXPORT_PENDING_MAX; i++) {
      await createExportRequest(t.db, {
        email: `u${i}@b.org`,
        filters: filters(),
        now: NOW,
        id: `id${i}`,
      });
    }
    expect(
      await createExportRequest(t.db, { email: "new@b.org", filters: filters(), now: NOW }),
    ).toEqual({ ok: false, reason: "busy" });
    t.sqlite.prepare(`UPDATE export_requests SET status = 'sent'`).all();
    t.sqlite
      .prepare(`UPDATE export_requests SET created_at = ? WHERE rowid <= 1`)
      .all(NOW.toISOString());
    for (let i = EXPORT_PENDING_MAX; i < EXPORT_DAILY_MAX; i++) {
      await createExportRequest(t.db, {
        email: `u${i}@b.org`,
        filters: filters(),
        now: NOW,
        id: `id${i}`,
      });
      t.sqlite.prepare(`UPDATE export_requests SET status = 'sent'`).all();
    }
    expect(
      await createExportRequest(t.db, { email: "a@b.org", filters: filters(), now: NOW }),
    ).toEqual({ ok: false, reason: "daily_cap" });
  });

  it("allows one waiting request per address", async () => {
    const t = await seeded();
    const mk = (email: string) =>
      createExportRequest(t.db, { email, filters: filters(), now: NOW });
    expect((await mk("a@b.org")).ok).toBe(true);
    expect(await mk("a@b.org")).toEqual({ ok: false, reason: "already_waiting" });
    expect((await mk("c@d.org")).ok).toBe(true);
    t.sqlite.prepare(`UPDATE export_requests SET status = 'sent', email = NULL`).all();
    expect((await mk("a@b.org")).ok).toBe(true);
  });

  it("makes ids that are long, random and match the link pattern", () => {
    const a = newExportId();
    expect(a).toMatch(/^[0-9a-f]{48}$/);
    expect(newExportId()).not.toBe(a);
  });
});

describe("processNextExport", () => {
  it("builds the file in R2 under requests/, sends the link, and clears the email", async () => {
    const t = await seeded();
    const { bucket, store } = fakeBucket();
    const { mailer, send } = okMailer();
    const made = await createExportRequest(t.db, {
      email: "a@b.org",
      filters: filters("state=AL"),
      now: NOW,
    });
    if (!made.ok) throw new Error();
    const out = await processNextExport(deps(t, bucket, mailer));
    expect(out).toEqual({ processed: true, id: made.id, status: "sent" });
    const key = `requests/${made.id}.csv`;
    expect(store.get(key)).toContain("Daphne");
    expect(store.get(key)).not.toContain("Dayton");
    const msg = (send.mock.calls[0] as unknown as [{ to: string; text: string; from: string }])[0];
    expect(msg.to).toBe("a@b.org");
    expect(msg.from).toBe("exports@mail.example.test");
    expect(msg.text).toContain(`https://opendataworks.org/v1/explore/download/${made.id}`);
    expect(msg.text).not.toContain("a@b.org");
    const r = row(t.sqlite, made.id);
    expect(r).toMatchObject({ status: "sent", email: null, r2_key: key, row_count: 2 });
    expect(r.expires_at).toBe(
      new Date(NOW.getTime() + EXPORT_LINK_DAYS * 86_400_000).toISOString(),
    );
    expect(await processNextExport(deps(t, bucket, mailer))).toEqual({ processed: false });
  });

  it("does not rebuild when only the send failed, and retries then gives up with the email cleared", async () => {
    const t = await seeded();
    const { bucket, raw } = fakeBucket();
    const send = vi.fn(() => Promise.reject(new Error("mail down")));
    const made = await createExportRequest(t.db, {
      email: "a@b.org",
      filters: filters(),
      now: NOW,
    });
    if (!made.ok) throw new Error();
    const first = await processNextExport(deps(t, bucket, { send }));
    expect(first).toMatchObject({ processed: true, status: "ready", error_kind: "send_failed" });
    expect(first.processed && first.error).toBeInstanceOf(Error);
    expect(row(t.sqlite, made.id)).toMatchObject({ status: "ready", error_kind: "send_failed" });
    expect(row(t.sqlite, made.id).email).toBe("a@b.org"); // kept only while a retry remains
    await processNextExport(deps(t, bucket, { send }));
    const last = await processNextExport(deps(t, bucket, { send }));
    expect(last).toMatchObject({ status: "failed", error_kind: "send_failed" });
    expect(raw.put).toHaveBeenCalledTimes(1); // built once
    expect(send).toHaveBeenCalledTimes(EXPORT_MAX_ATTEMPTS);
    expect(row(t.sqlite, made.id)).toMatchObject({ status: "failed", email: null });
    expect(await processNextExport(deps(t, bucket, { send }))).toEqual({ processed: false });
  });

  it("records a build failure (R2 down) without sending", async () => {
    const t = await seeded();
    const { bucket, raw } = fakeBucket();
    raw.put.mockRejectedValue(new Error("r2 down"));
    const { mailer, send } = okMailer();
    const made = await createExportRequest(t.db, {
      email: "a@b.org",
      filters: filters(),
      now: NOW,
    });
    if (!made.ok) throw new Error();
    expect(await processNextExport(deps(t, bucket, mailer))).toMatchObject({
      status: "pending",
      error_kind: "build_failed",
    });
    expect(send).not.toHaveBeenCalled();
    expect(row(t.sqlite, made.id).email).toBe("a@b.org");
  });

  it("holds a lease: a second tick skips a request being worked, and takes it once the lease is old", async () => {
    const t = await seeded();
    const { bucket } = fakeBucket();
    const { mailer, send } = okMailer();
    let release!: () => void;
    const slow: Mailer = { send: () => new Promise((r) => (release = () => r({}))) };
    const made = await createExportRequest(t.db, {
      email: "a@b.org",
      filters: filters(),
      now: NOW,
    });
    if (!made.ok) throw new Error();
    const first = processNextExport(deps(t, bucket, slow));
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    // A tick a minute later finds nothing to take.
    const soon = new Date(NOW.getTime() + 60_000);
    expect(await processNextExport(deps(t, bucket, mailer, soon))).toEqual({ processed: false });
    expect(send).not.toHaveBeenCalled();
    release();
    await first;
    // A worker that died: the lease runs out and the next tick takes it again.
    const dead = await createExportRequest(t.db, {
      email: "z@b.org",
      filters: filters("state=OH"),
      now: NOW,
    });
    if (!dead.ok) throw new Error();
    t.sqlite
      .prepare(`UPDATE export_requests SET attempts = 1, claimed_at = ? WHERE id = ?`)
      .all(NOW.toISOString(), dead.id);
    expect(await processNextExport(deps(t, bucket, mailer, soon))).toEqual({ processed: false });
    const later = new Date(NOW.getTime() + 11 * 60_000);
    expect(await processNextExport(deps(t, bucket, mailer, later))).toMatchObject({
      id: dead.id,
      status: "sent",
    });
  });

  it("gives up a request whose invocations kept dying, clearing its email", async () => {
    const t = await seeded();
    const { bucket } = fakeBucket();
    const { mailer } = okMailer();
    const made = await createExportRequest(t.db, {
      email: "a@b.org",
      filters: filters(),
      now: NOW,
    });
    if (!made.ok) throw new Error();
    t.sqlite
      .prepare(`UPDATE export_requests SET attempts = ?, claimed_at = ? WHERE id = ?`)
      .all(EXPORT_MAX_ATTEMPTS, NOW.toISOString(), made.id);
    const later = new Date(NOW.getTime() + 11 * 60_000);
    expect(await processNextExport(deps(t, bucket, mailer, later))).toEqual({ processed: false });
    expect(row(t.sqlite, made.id)).toMatchObject({
      status: "failed",
      email: null,
      error_kind: "abandoned",
    });
  });

  it("pages a large export beyond one page of rows", async () => {
    const t = await migratedD1();
    seedGovernments(
      t.sqlite,
      Array.from({ length: 2500 }, (_, i) => ({
        id: String(1000 + i),
        name: `Town ${i}`,
        state: "OH",
      })),
    );
    const { bucket, store } = fakeBucket();
    const { mailer } = okMailer();
    const made = await createExportRequest(t.db, {
      email: "a@b.org",
      filters: filters("state=OH"),
      now: NOW,
    });
    if (!made.ok) throw new Error();
    await processNextExport(deps(t, bucket, mailer));
    const lines = store.get(`requests/${made.id}.csv`)!.trim().split("\r\n");
    expect(lines).toHaveLength(2501);
    expect(new Set(lines.map((l) => l.split(",")[0])).size).toBe(2501);
  });
});

describe("downloads and purge", () => {
  it("serves a ready file until the link expires, then 'expired'; unknown and malformed ids are not found", async () => {
    const t = await seeded();
    const { bucket } = fakeBucket();
    const { mailer } = okMailer();
    const made = await createExportRequest(t.db, {
      email: "a@b.org",
      filters: filters("state=AL"),
      now: NOW,
    });
    if (!made.ok) throw new Error();
    expect(await getExportDownload(t.db, bucket, made.id, NOW)).toEqual({ status: "not_ready" });
    await processNextExport(deps(t, bucket, mailer));
    const ok = await getExportDownload(t.db, bucket, made.id, NOW);
    expect(ok).toMatchObject({ status: "ok", filename: "open-data-works-al-2026-12-14.csv" });
    const later = new Date(NOW.getTime() + (EXPORT_LINK_DAYS * 86_400_000 + 1000));
    expect(await getExportDownload(t.db, bucket, made.id, later)).toEqual({ status: "expired" });
    expect(await getExportDownload(t.db, bucket, "f".repeat(48), NOW)).toEqual({
      status: "not_found",
    });
    expect(await getExportDownload(t.db, bucket, "../etc", NOW)).toEqual({ status: "not_found" });
  });

  it("purge deletes expired files, then rows (and any email) past retention", async () => {
    const t = await seeded();
    const { bucket, store } = fakeBucket();
    const { mailer } = okMailer();
    const sent = await createExportRequest(t.db, {
      email: "a@b.org",
      filters: filters(),
      now: NOW,
    });
    const stuck = await createExportRequest(t.db, {
      email: "stuck@b.org",
      filters: filters("state=OH"),
      now: NOW,
      id: "b".repeat(48),
    });
    if (!sent.ok || !stuck.ok) throw new Error();
    await processNextExport(deps(t, bucket, mailer)); // sends the first only (oldest)
    t.sqlite.prepare(`UPDATE export_requests SET status = 'failed' WHERE id = ?`).all(stuck.id);
    expect(await purgeExports(t.db, bucket, NOW)).toEqual({ files: 0, rows: 0 });
    const day8 = new Date(NOW.getTime() + 8 * 86_400_000);
    expect(await purgeExports(t.db, bucket, day8)).toEqual({ files: 1, rows: 0 });
    expect(store.size).toBe(0);
    expect(row(t.sqlite, sent.id).r2_key).toBeNull();
    const day31 = new Date(NOW.getTime() + 31 * 86_400_000);
    expect(await purgeExports(t.db, bucket, day31)).toMatchObject({ rows: 2 });
    expect(t.sqlite.prepare(`SELECT COUNT(*) n FROM export_requests`).get()).toEqual({ n: 0 });
  });

  it("purge removes a file whose key was never recorded, with its row", async () => {
    const t = await seeded();
    const { bucket, store } = fakeBucket();
    const made = await createExportRequest(t.db, {
      email: "a@b.org",
      filters: filters(),
      now: NOW,
    });
    if (!made.ok) throw new Error();
    store.set(`requests/${made.id}.csv`, "orphan"); // put landed, the update after it did not
    await purgeExports(t.db, bucket, new Date(NOW.getTime() + 31 * 86_400_000));
    expect(store.size).toBe(0);
    expect(t.sqlite.prepare(`SELECT COUNT(*) n FROM export_requests`).get()).toEqual({ n: 0 });
  });

  it("status vocabulary is the one the migration and code agree on", () => {
    expect(EXPORT_STATUSES).toEqual(["pending", "ready", "sent", "failed"]);
  });
});
