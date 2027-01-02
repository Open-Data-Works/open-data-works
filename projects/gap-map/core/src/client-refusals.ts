/**
 * One vendor host that answers for many governments, each a client in the path
 * (webapi.legistar.com/v1/<client>/…). A client that refuses us is left alone by every reader of ours
 * for CLIENT_REFUSAL_DAYS: no second try the same day, none from another session. When
 * CLIENTS_TO_STOP different clients refuse in one run, or any 429 or a refused robots.txt comes, it is
 * the vendor speaking: the run stops (RefusalStop) and nobody asks the host for VENDOR_REFUSAL_DAYS,
 * as long as any other site that refuses us (the chief's decision, 2026-12-24, after the host refused
 * its robots.txt; until then it was a day). Only `reopenPlatform` ends that earlier.
 * A client whose last answer was a refusal too is asked again after its days, and when it refuses
 * again it is no news about the vendor: closed for as long again, not counted (`again`; clients
 * refused on one day come back on one day).
 * (The chief's decision, 2026-12-24, after two clients were asked again within hours.)
 *
 * AgendaCenter's clients are read on their own websites, so each speaks for itself alone: a 401, 403,
 * 429 or a challenge page, for a page or for robots.txt, closes that site for CLIENT_REFUSAL_DAYS,
 * and never the platform. It is noted for the host too (site-refusals.ts), so the crawls, page checks,
 * website checks and link sweeps leave the site alone as well. (The chief's decision, 2026-12-24, after a county's site was asked again
 * 35 minutes after its 403.)
 *
 * The state is in flow_runs, so it holds across runs, sessions and addresses. The queues leave closed
 * clients out (clientOpenSql); the loaders also read it before their first request
 * (loadClientRefusals), for work that comes from a file or an older list.
 * @module
 */
import { recordFlowRun } from "./flow-runs.js";
import { MEETINGS_LOAD_FLOW } from "./meetings.js";
import {
  OWN_SITE_PLATFORM as OWN_SITE,
  PLATFORM_REFUSAL_FLOW,
  SHARED_API_PLATFORM as SHARED,
  clientKey,
  isClientRefusal,
  isSharedApiPlatform,
  remembersRefusals,
} from "./platform-refusal.js";
import { noteSiteAnswer } from "./site-refusals.js";
import type { PlatformRefusalInput } from "./platform-refusal.js";

export const CLIENT_REFUSAL_DAYS = 30;
export const VENDOR_REFUSAL_DAYS = CLIENT_REFUSAL_DAYS;
/** `flow_runs`: subject_id is `<platform>:<client>`; the newest row of a client is its state. */
export const CLIENT_REFUSAL_FLOW = "client_refusal";
/**
 * Every value `flow_runs.status` takes for this flow. `vendor`: that refusal turned out to be the
 * vendor's own, so the client is not closed for it.
 */
export const CLIENT_REFUSAL_STATUSES = ["refused", "vendor"] as const;

const HOUR = 3_600_000;

/**
 * What a run says at its end about refusals no answer came after (RefusalStop.drop). None is held
 * against its source. A website of its own is closed all the same: that was written down when it
 * refused (CLIENT_REFUSAL_DAYS), so its work is not due before then.
 */
export function unsettledRefusalsLine(platform: string, n: number): string {
  const after =
    platform === OWN_SITE
      ? `each site was closed for ${CLIENT_REFUSAL_DAYS} days when it refused; no failure recorded for its source`
      : "not recorded, still due";
  return `${platform}: ${n} refusals at the end of the run with no answer after them: ${after}`;
}

const clientsSince = (now: Date) =>
  new Date(now.getTime() - CLIENT_REFUSAL_DAYS * 24 * HOUR).toISOString();
const vendorSince = (now: Date) =>
  new Date(now.getTime() - VENDOR_REFUSAL_DAYS * 24 * HOUR).toISOString();

/** SQL: row `v` of flow_runs is a refusal by the shared host that nobody has ended since. */
const vendorClosedSql = (v: string) => `${v}.flow = '${PLATFORM_REFUSAL_FLOW}'
      AND ${v}.subject_id = '${SHARED}' AND ${v}.status = 'refused'
      AND NOT EXISTS (SELECT 1 FROM flow_runs o WHERE o.flow = '${PLATFORM_REFUSAL_FLOW}'
        AND o.subject_id = '${SHARED}' AND o.status = 'reopened' AND o.id > ${v}.id)`;

const subjectOf = (platform: string, client: string) =>
  `${platform}:${clientKey(platform, client)}`;

/** SQL: clientKey of meeting source `ms` (an AgendaCenter tenant is `https://<host>`). */
const clientKeySql = (ms: string) => {
  const site = `replace(lower(${ms}.tenant), 'http://', 'https://')`;
  return `CASE WHEN ${ms}.platform <> '${OWN_SITE}' THEN lower(${ms}.tenant)
    WHEN ${site} LIKE 'https://www.%' THEN substr(${site}, 13) ELSE substr(${site}, 9) END`;
};

/**
 * SQL: may the client of meeting source `ms` be asked now? True for a platform whose refusals are not
 * remembered.
 */
export function clientOpenSql(ms: string, now: Date): string {
  // Neither inner query names `ms`, so each runs once however many rows are looked at.
  return `((${ms}.platform <> '${SHARED}' OR
    NOT EXISTS (SELECT 1 FROM flow_runs v WHERE ${vendorClosedSql("v")}
      AND v.ran_at > '${vendorSince(now)}'))
    AND (${ms}.platform NOT IN ('${SHARED}', '${OWN_SITE}') OR
      ${ms}.platform || ':' || ${clientKeySql(ms)} NOT IN (
      SELECT r.subject_id FROM flow_runs r WHERE r.id IN (
        SELECT MAX(n.id) FROM flow_runs n WHERE n.flow = '${CLIENT_REFUSAL_FLOW}'
          AND n.subject_id IS NOT NULL
          AND n.ran_at > '${clientsSince(now)}' GROUP BY n.subject_id)
        AND r.status = 'refused')))`;
}

export interface ClientRefusals {
  /** The platforms nobody asks now, with the time from which they may be asked. */
  closed: { platform: string; until: string }[];
  /** The clients nobody asks now. */
  clients: { platform: string; client: string; until: string }[];
  /** Clients of the shared host that may be asked again, and refused us the last time we asked. */
  again: { platform: string; client: string }[];
}

/** Who may not be asked now, on the platforms whose refusals are remembered. */
export async function loadClientRefusals(db: D1Database, now: Date): Promise<ClientRefusals> {
  const vendor = await db
    .prepare(
      `SELECT MAX(v.ran_at) at FROM flow_runs v WHERE ${vendorClosedSql("v")} AND v.ran_at > ?1`,
    )
    .bind(vendorSince(now))
    .first<{ at: string | null }>();
  const { results } = await db
    .prepare(
      `SELECT subject_id, status, ran_at FROM flow_runs
       WHERE flow = ?1 AND subject_id LIKE '%:%'
         AND (ran_at > ?2 OR subject_id LIKE '${SHARED}:%')
       ORDER BY id`,
    )
    .bind(CLIENT_REFUSAL_FLOW, clientsSince(now))
    .all<{ subject_id: string; status: string; ran_at: string }>();
  const last = new Map<string, (typeof results)[number]>();
  for (const r of results) {
    const before = last.get(r.subject_id);
    // An older refusal may be written down after a newer one.
    const older = before?.status === r.status && before.ran_at > r.ran_at;
    if (!older) last.set(r.subject_id, r);
  }
  const until = (at: string, hours: number) =>
    new Date(Date.parse(at) + hours * HOUR).toISOString();
  const refused = [...last.values()]
    .filter((r) => r.status === "refused")
    .map((r) => ({
      platform: r.subject_id.slice(0, r.subject_id.indexOf(":")),
      client: r.subject_id.slice(r.subject_id.indexOf(":") + 1),
      at: r.ran_at,
    }));
  const isClosed = (r: { at: string }) => r.at > clientsSince(now);
  return {
    closed: vendor?.at
      ? [{ platform: SHARED, until: until(vendor.at, VENDOR_REFUSAL_DAYS * 24) }]
      : [],
    clients: refused.filter(isClosed).map(({ platform, client, at }) => ({
      ...{ platform, client, until: until(at, CLIENT_REFUSAL_DAYS * 24) },
    })),
    again: await notAnsweredSince(
      db,
      refused.filter((r) => !isClosed(r)),
    ),
  };
}

/** Those among these clients of the shared host whose meeting list was not read since, by the log. */
async function notAnsweredSince(
  db: D1Database,
  refused: { platform: string; client: string; at: string }[],
): Promise<ClientRefusals["again"]> {
  if (refused.length === 0) return [];
  const { results } = await db
    .prepare(
      `SELECT lower(ms.tenant) client,
              MAX((SELECT MAX(f.ran_at) FROM flow_runs f WHERE f.flow = '${MEETINGS_LOAD_FLOW}'
                   AND f.subject_id = 'meeting_source:' || ms.id AND f.status <> 'fetch_failed')) at
       FROM meeting_sources ms
       WHERE ms.platform = '${SHARED}' AND lower(ms.tenant) IN (SELECT value FROM json_each(?1))
       GROUP BY 1`,
    )
    .bind(JSON.stringify(refused.map((r) => r.client)))
    .all<{ client: string; at: string | null }>();
  const answered = new Map(results.map((r) => [r.client, r.at ?? ""]));
  return refused
    .filter((r) => (answered.get(r.client) ?? "") <= r.at)
    .map(({ platform, client }) => ({ platform, client }));
}

export interface ClientRefusalInput {
  platform: string;
  client: string;
  /** `wall_403`; for a website of its own also `wall_429`, `robots_wall_403`, ... */
  reason: string;
  script: string;
  /** When it happened, when that is not now. */
  at: string | null;
}

/** The request body, or why it is none. */
export function parseClientRefusal(
  body: unknown,
  now: Date,
): ClientRefusalInput | { error: string } {
  const { platform, client: named, reason, script, at } = (body ?? {}) as Record<string, unknown>;
  if (typeof platform !== "string" || !remembersRefusals(platform))
    return { error: `platform must be ${SHARED} or ${OWN_SITE}` };
  // A website may be given by its address.
  const client =
    platform === OWN_SITE && typeof named === "string" ? clientKey(platform, named) : named;
  if (typeof client !== "string" || !/^[\w.-]{1,100}$/.test(client))
    return { error: "client must be the client's name in the path, or its website" };
  if (typeof reason !== "string" || !isClientRefusal(platform, reason))
    return { error: "reason must be wall_401 or wall_403, or any wall of a client's own website" };
  if (typeof script !== "string" || !/^[\w.-]{1,60}$/.test(script))
    return { error: "script must be the script's file name" };
  if (at !== undefined) {
    const time = typeof at === "string" ? Date.parse(at) : NaN;
    if (!(time <= now.getTime())) return { error: "at must be a past ISO time" };
    return { platform, client, reason, script, at: new Date(time).toISOString() };
  }
  return { platform, client, reason, script, at: null };
}

/** Closes one client for CLIENT_REFUSAL_DAYS; a website of its own to every other reader too. */
export async function recordClientRefusal(
  db: D1Database,
  input: ClientRefusalInput,
  now: Date,
): Promise<void> {
  const at = input.at ?? now.toISOString();
  await recordFlowRun(db, {
    flow: CLIENT_REFUSAL_FLOW,
    subjectId: subjectOf(input.platform, input.client),
    status: "refused",
    method: input.script,
    failureReason: input.reason,
    ranAt: at,
  });
  if (input.platform !== OWN_SITE) return;
  const url = `https://${clientKey(input.platform, input.client)}/`;
  const status = /wall_(\d{3})$/.exec(input.reason)?.[1];
  await noteSiteAnswer(db, {
    ...{ url, reader: "outside", refused: true, at },
    status: status === undefined ? undefined : Number(status),
  });
}

/** After a stop of the whole platform: the clients that only passed on the vendor's refusal. */
export async function releaseClients(
  db: D1Database,
  input: PlatformRefusalInput,
  now: Date,
): Promise<void> {
  if (!isSharedApiPlatform(input.platform)) return;
  for (const client of input.passedOn)
    await recordFlowRun(db, {
      flow: CLIENT_REFUSAL_FLOW,
      subjectId: subjectOf(input.platform, client),
      status: "vendor",
      method: input.script,
      ranAt: now.toISOString(),
    });
}

/** The request body of a reopening, or why it is none. */
export function parsePlatformReopen(
  body: unknown,
): { platform: typeof SHARED; reason: string } | { error: string } {
  const { platform, reason } = (body ?? {}) as Record<string, unknown>;
  if (platform !== SHARED) return { error: `platform must be ${SHARED}` };
  if (typeof reason !== "string" || reason.trim().length < 10 || reason.length > 300)
    return { error: "reason must say who decided it and why, in 10 to 300 characters" };
  return { platform, reason: reason.trim() };
}

/**
 * Ends the shared host's closing before its date, for every reader: only on the principal's word, such
 * as the vendor's permission. The refusal stays on record, and a new one closes the host again. Clients
 * that refused by themselves stay closed. False when the host was not closed: nothing is written.
 */
export async function reopenPlatform(
  db: D1Database,
  input: { platform: typeof SHARED; reason: string },
  now: Date,
): Promise<boolean> {
  const { closed } = await loadClientRefusals(db, now);
  if (!closed.some((c) => c.platform === input.platform)) return false;
  await recordFlowRun(db, {
    flow: PLATFORM_REFUSAL_FLOW,
    subjectId: input.platform,
    status: "reopened",
    note: input.reason,
    ranAt: now.toISOString(),
  });
  return true;
}
