/**
 * When a government moves its website to a new domain, everything recorded under the old one has to
 * follow. Until 2026-12-24 nothing did: ten governments' AgendaCenters had moved, their meetings had
 * stopped without a word, and the directory showed the old address until its 90-day re-check.
 *
 * Three places see a move and leave a `flow_runs` row; an hourly, bounded job acts on them:
 *
 *   website_forwarded   a civic page on the website's own host, or its AgendaCenter, was forwarded to
 *                       another host (essentials-verify.ts, meetings.ts). The job re-checks the
 *                       current website once; the verifier alone decides (`recheckForwarded`).
 *   website_moved       a check accepted the current website at another host than the one recorded
 *                       (website-verify.ts, in the same batch as the change). The job proposes the
 *                       same path on the new host for each confirmed link on the old one, `pending`:
 *                       verification judges each like any guess (`followMoves`).
 *   AgendaCenter        once its link on the new host is confirmed, the meeting source itself moves
 *                       (`moveMeetingSources`): the same source, so no meeting is listed twice.
 *
 * Nothing here writes a website or a verdict, and the job's only requests are the re-checks. A move
 * onto a hosting vendor's own address is never followed. What a run does not get to waits for the
 * next, so a vendor moving hundreds of customers at once is worked off a few an hour.
 * @module
 */
import { crawlScope } from "./essentials-crawl.js";
import { recordFlowRun } from "./flow-runs.js";
import { refreshMeetingSources } from "./meetings.js";
import { refusedUrl } from "./refused-urls.js";
import { closedTo, hostSql, loadSiteAnswers, siteHostOf } from "./site-refusals.js";
import {
  FORWARDED_FLOW,
  FORWARD_RECHECK_FLOW,
  MOVED_FLOW,
  MOVE_FOLLOWED_FLOW,
  isVendorHost,
  movedHosts,
} from "./website-move-log.js";
import { WEBSITE_VERIFY_FLOW, verifyWebsiteCandidates } from "./website-verify.js";
import type { VerifyOptions, VerifySummary } from "./website-verify.js";

/** Governments per run, for each of the re-checks and the moves followed. */
export const MAX_WEBSITE_MOVES = 40;
/** Meeting sources moved per run: each reads every government's meetings locations once. */
const MAX_SOURCES_PER_RUN = 5;
/** A town's elections link that has long led to its county asks for no more than this. */
export const FORWARD_RECHECK_DAYS = 30;
const MOVES_MINUTE = 8;

/** Every `flow_runs.status` of FORWARD_RECHECK_FLOW. */
export const FORWARD_RECHECK_STATUSES = [
  "rechecked", // the current website was handed to the verifier
  "refused", // the website refused us before: not asked
  "superseded", // the website is another one, or was found again, since the page was forwarded
  "outside", // the website is one only the outside checker can read
] as const;
/** Every `flow_runs.status` of MOVE_FOLLOWED_FLOW. */
export const MOVE_FOLLOWED_STATUSES = [
  "followed", // `proposed` links are pending on the new host
  "refused", // the new host refused us before: nothing proposed
  "superseded", // the website has changed again since
  "not_whole_site", // the website is a page or folder of a host: its paths do not carry over
] as const;

/** WEBSITE_MOVES: governments per run; unset, 0 or anything else is off. Capped. */
export function websiteMovesLimit(env: { WEBSITE_MOVES?: string }): number {
  const raw = env.WEBSITE_MOVES ?? "";
  return /^\d+$/.test(raw) ? Math.min(Number.parseInt(raw, 10), MAX_WEBSITE_MOVES) : 0;
}

/** Once an hour, on a minute the other jobs leave to the website job. */
export const isWebsiteMovesTick = (scheduledTime: number): boolean =>
  new Date(scheduledTime).getUTCMinutes() === MOVES_MINUTE;

const inBounds = (limit: number) => Math.min(Math.max(Math.trunc(limit), 0), MAX_WEBSITE_MOVES);

export interface ForwardRecheckSummary {
  rechecked: number;
  skipped: number;
  verify: VerifySummary | null;
}

/**
 * Re-checks the current website of governments whose pages were forwarded to another host: at most
 * one re-check per government in FORWARD_RECHECK_DAYS, none for a website that refused us. The day's
 * cap on withdrawals holds, as in every cron re-check.
 */
export async function recheckForwarded(
  db: D1Database,
  bucket: R2Bucket,
  opts: { limit: number; verify?: Omit<VerifyOptions, "limit" | "candidateIds" | "scheduled"> },
): Promise<ForwardRecheckSummary> {
  const now = opts.verify?.now ?? (() => new Date());
  const at = now();
  const since = new Date(at.getTime() - FORWARD_RECHECK_DAYS * 86_400_000).toISOString();
  const { results } = await db
    .prepare(
      `SELECT f.subject_id AS government_id, MAX(f.id) AS signal_id, w.website_url, c.id AS candidate_id,
              c.verdict = 'accepted' AS accepted,
              COALESCE(c.reasons LIKE '%"via:container"%', 0) AS outside,
              EXISTS (SELECT 1 FROM flow_runs s
                      WHERE s.flow = ?1 AND s.subject_id = f.subject_id
                        AND ${hostSql("w.website_url")} = json_extract(s.detail, '$.from')
                        AND json_extract(s.detail, '$.website_candidate_id') = w.candidate_id
                        AND s.ran_at > COALESCE(c.verified_at, '')) AS due
       FROM flow_runs f
       LEFT JOIN government_websites w ON w.government_id = f.subject_id AND w.status = 'found'
       LEFT JOIN website_candidates c ON c.id = w.candidate_id
       WHERE f.flow = ?1
         AND NOT EXISTS (SELECT 1 FROM flow_runs r WHERE r.flow = ?2 AND r.subject_id = f.subject_id
                           AND (r.id > f.id OR (r.status = 'rechecked' AND r.ran_at > ?3)))
       GROUP BY f.subject_id ORDER BY MIN(f.id) LIMIT ?4`,
    )
    .bind(FORWARDED_FLOW, FORWARD_RECHECK_FLOW, since, inBounds(opts.limit))
    .all<{
      government_id: string;
      signal_id: number;
      website_url: string | null;
      candidate_id: number | null;
      accepted: number | null;
      outside: number;
      due: number;
    }>();
  const answers = await loadSiteAnswers(
    db,
    results.map((r) => r.government_id),
  );
  const closed = closedTo(answers, "worker", at);
  const candidateIds: number[] = [];
  for (const r of results) {
    const current = r.website_url && r.candidate_id !== null && r.accepted === 1 && r.due === 1;
    const status: (typeof FORWARD_RECHECK_STATUSES)[number] = !current
      ? "superseded"
      : r.outside === 1
        ? "outside"
        : closed(r.website_url!) !== null
          ? "refused"
          : "rechecked";
    // Logged before the request: a run cut short never asks the same site again next hour.
    await recordFlowRun(db, {
      flow: FORWARD_RECHECK_FLOW,
      subjectId: r.government_id,
      status,
      detail: { website_candidate_id: r.candidate_id, signal_id: r.signal_id },
      ranAt: at.toISOString(),
    });
    if (status === "rechecked") candidateIds.push(r.candidate_id!);
  }
  const verify =
    candidateIds.length === 0
      ? null
      : await verifyWebsiteCandidates(db, bucket, {
          ...opts.verify,
          limit: candidateIds.length,
          candidateIds,
          scheduled: true,
        });
  return {
    rechecked: candidateIds.length,
    skipped: results.length - candidateIds.length,
    verify,
  };
}

export interface FollowSummary {
  followed: number;
  skipped: number;
  /** Links proposed on the new hosts, all `pending`. */
  proposed: number;
}

const isWholeSite = (url: string | null): boolean => {
  const scope = url ? crawlScope(url) : null;
  return scope?.kind === "site" && scope.prefix === "/";
};

/** Proposes, for each logged move, the confirmed links of the old host at the new one. */
export async function followMoves(
  db: D1Database,
  opts: { limit: number; now?: Date },
): Promise<FollowSummary> {
  const now = opts.now ?? new Date();
  const { results } = await db
    .prepare(
      `SELECT m.id, m.subject_id AS government_id, m.detail, w.website_url, w.candidate_id
       FROM flow_runs m
       LEFT JOIN government_websites w ON w.government_id = m.subject_id AND w.status = 'found'
       WHERE m.flow = ?1
         AND NOT EXISTS (SELECT 1 FROM flow_runs d WHERE d.flow = ?2 AND d.subject_id = m.subject_id
                           AND json_extract(d.detail, '$.move_id') = m.id)
       ORDER BY m.id LIMIT ?3`,
    )
    .bind(MOVED_FLOW, MOVE_FOLLOWED_FLOW, inBounds(opts.limit))
    .all<{
      id: number;
      government_id: string;
      detail: string;
      website_url: string | null;
      candidate_id: number | null;
    }>();
  const answers = await loadSiteAnswers(
    db,
    results.map((r) => r.government_id),
  );
  const closed = closedTo(answers, "worker", now);
  const out: FollowSummary = { followed: 0, skipped: 0, proposed: 0 };
  for (const m of results) {
    const move = JSON.parse(m.detail) as {
      candidate_id: number;
      from: string;
      to: string;
      from_url: string;
    };
    const status: (typeof MOVE_FOLLOWED_STATUSES)[number] =
      m.website_url === null ||
      m.candidate_id !== move.candidate_id ||
      siteHostOf(m.website_url) !== move.to
        ? "superseded"
        : !isWholeSite(m.website_url) || !isWholeSite(move.from_url)
          ? "not_whole_site"
          : closed(m.website_url) !== null
            ? "refused"
            : "followed";
    const proposed =
      status === "followed" ? await proposeOnNewHost(db, m.id, m.website_url!, m, move, now) : 0;
    await recordFlowRun(db, {
      flow: MOVE_FOLLOWED_FLOW,
      subjectId: m.government_id,
      status,
      detail: { move_id: m.id, from: move.from, to: move.to, proposed },
      ranAt: now.toISOString(),
    });
    if (status === "followed") out.followed++;
    else out.skipped++;
    out.proposed += proposed;
  }
  return out;
}

async function proposeOnNewHost(
  db: D1Database,
  moveId: number,
  websiteUrl: string,
  gov: { government_id: string; candidate_id: number | null },
  move: { from: string },
  now: Date,
): Promise<number> {
  const { results: links } = await db
    .prepare(
      `SELECT id, url FROM essential_locations
       WHERE government_id = ? AND website_candidate_id = ? AND verdict = 'confirmed'
         AND ${hostSql("url")} = ? ORDER BY id`,
    )
    .bind(gov.government_id, gov.candidate_id, move.from)
    .all<{ id: number; url: string }>();
  const statements = links.flatMap((l) => {
    const old = new URL(l.url);
    const url = new URL(old.pathname + old.search + old.hash, new URL(websiteUrl).origin).href;
    if (refusedUrl(url) !== null) return [];
    return [
      db
        .prepare(
          // Its score, label and method are what the old site's link said of the page.
          `INSERT INTO essential_locations
             (government_id, website_candidate_id, category, url, host_kind, vendor, method, score,
              label, source_ref, verdict, found_at)
           SELECT government_id, website_candidate_id, category, ?, host_kind, vendor, method, score,
                  label, ?, 'pending', ?
           FROM essential_locations WHERE id = ?
           ON CONFLICT (government_id, website_candidate_id, category, url) DO NOTHING`,
        )
        .bind(url, `website_move:${moveId}:${l.id}`, now.toISOString(), l.id),
    ];
  });
  let added = 0;
  for (let i = 0; i < statements.length; i += 50) {
    const done = (await db.batch(statements.slice(i, i + 50))) as { meta?: { changes?: number } }[];
    for (const d of done) added += d.meta?.changes ?? 0;
  }
  return added;
}

/**
 * Moves the AgendaCenter source of a government whose website moved, once verification confirmed the
 * AgendaCenter's link on the new host. refreshMeetingSources does it, with its own holds.
 */
export async function moveMeetingSources(
  db: D1Database,
  opts: { limit?: number; now?: Date } = {},
): Promise<number> {
  const { results } = await db
    .prepare(
      `SELECT MIN(el.id) AS id
       FROM flow_runs m
       JOIN government_websites w ON w.government_id = m.subject_id AND w.status = 'found'
       JOIN essential_locations el ON el.government_id = w.government_id
        AND el.website_candidate_id = w.candidate_id AND el.category = 'meetings'
        AND el.verdict = 'confirmed' AND instr(lower(el.url), '/agendacenter') > 0
        AND ${hostSql("el.url")} = ${hostSql("w.website_url")}
       WHERE m.flow = ?1
         AND EXISTS (SELECT 1 FROM meeting_sources s WHERE s.government_id = m.subject_id
                       AND s.platform = 'agendacenter' AND s.status <> 'shared'
                       AND ${hostSql("s.tenant")} = json_extract(m.detail, '$.from'))
         AND NOT EXISTS (SELECT 1 FROM meeting_sources s WHERE s.government_id = m.subject_id
                           AND s.platform = 'agendacenter'
                           AND ${hostSql("s.tenant")} = ${hostSql("w.website_url")})
       GROUP BY m.subject_id ORDER BY MIN(el.id) LIMIT ?2`,
    )
    .bind(MOVED_FLOW, Math.min(opts.limit ?? MAX_SOURCES_PER_RUN, MAX_SOURCES_PER_RUN))
    .all<{ id: number }>();
  let moved = 0;
  for (const { id } of results) {
    const r = await refreshMeetingSources(db, {
      afterId: id - 1,
      limit: 1,
      ...(opts.now ? { now: opts.now } : {}),
    });
    if (r.changed > 0) moved++;
  }
  return moved;
}

export interface WebsiteMovesSummary {
  forwarded: ForwardRecheckSummary;
  moves: FollowSummary;
  sourcesMoved: number;
}

/** The hourly run. The re-checks go last: they take minutes, the rest is a few queries. */
export async function runWebsiteMoves(
  db: D1Database,
  bucket: R2Bucket,
  opts: { limit: number; verify?: Omit<VerifyOptions, "limit" | "candidateIds" | "scheduled"> },
): Promise<WebsiteMovesSummary> {
  const now = (opts.verify?.now ?? (() => new Date()))();
  const sourcesMoved = await moveMeetingSources(db, { now });
  const moves = await followMoves(db, { limit: opts.limit, now });
  return { sourcesMoved, moves, forwarded: await recheckForwarded(db, bucket, opts) };
}

/** Every `status` logPastMoves answers with. */
export const PAST_MOVE_STATUSES = ["logged", "already_logged", "no_move"] as const;
export interface PastMove {
  governmentId: string;
  status: (typeof PAST_MOVE_STATUSES)[number];
  from?: string;
  to?: string;
}

/**
 * Logs the moves made before the move log existed, from the website checks on record: the newest
 * accepted landing of the current candidate on another host than today's. Makes no request; the
 * hourly job then follows them. Idempotent.
 */
export async function logPastMoves(
  db: D1Database,
  governmentIds: readonly string[],
  now: Date = new Date(),
): Promise<PastMove[]> {
  const out: PastMove[] = [];
  for (const governmentId of new Set(governmentIds)) {
    const site = await db
      .prepare(
        `SELECT website_url, candidate_id FROM government_websites
         WHERE government_id = ? AND status = 'found'`,
      )
      .bind(governmentId)
      .first<{ website_url: string | null; candidate_id: number | null }>();
    const { results: checks } = await db
      .prepare(
        `SELECT json_extract(detail, '$.final_url') AS url FROM flow_runs
         WHERE flow = '${WEBSITE_VERIFY_FLOW}' AND subject_id = ? AND status = 'accepted'
           AND json_extract(detail, '$.candidate_id') = ? ORDER BY id DESC`,
      )
      .bind(governmentId, site?.candidate_id ?? null)
      .all<{ url: string | null }>();
    const to = site?.website_url ?? null;
    let past: { from: string; to: string; from_url: string } | null = null;
    for (const c of checks) {
      const hosts = to && c.url && !isVendorHost(siteHostOf(c.url) ?? "") && movedHosts(c.url, to);
      if (hosts) {
        past = { ...hosts, from_url: c.url! };
        break;
      }
    }
    if (!past) {
      out.push({ governmentId, status: "no_move" });
      continue;
    }
    const known = await db
      .prepare(
        `SELECT 1 AS n FROM flow_runs WHERE flow = '${MOVED_FLOW}' AND subject_id = ?
           AND json_extract(detail, '$.candidate_id') = ? AND json_extract(detail, '$.to') = ?`,
      )
      .bind(governmentId, site!.candidate_id, past.to)
      .first();
    if (!known)
      await recordFlowRun(db, {
        flow: MOVED_FLOW,
        subjectId: governmentId,
        status: "moved",
        method: "past",
        detail: { candidate_id: site!.candidate_id, ...past, to_url: to },
        ranAt: now.toISOString(),
      });
    out.push({
      governmentId,
      status: known ? "already_logged" : "logged",
      from: past.from,
      to: past.to,
    });
  }
  return out;
}
