/**
 * When the .gov accepted beside a government's website (gov-beside.ts) is the same site at its new
 * address, so that it should be the website we show.
 *
 * The rule (`judgeGovSwitch`) reads the two stored front pages; it asks no site. It says yes only when
 * the two pages have most of their text AND most of their links in common, which a shared title or a
 * vendor's template does not give, and the .gov page does not itself name the old address as its own.
 * Everything else keeps the current website: bakerfl.gov beside bakercountyfl.org is Baker County's
 * twice, but two different sites.
 *
 * `runGovSwitches` acts only on the candidates it is given, and only with `apply`: no cron calls it.
 * A switch keeps every row the government has. Its links, absences and meeting sources move to the new
 * candidate under their own ids, so the meetings read from them stay where they are; a
 * `website_moved` row then lets the hourly job (website-moves.ts) propose the links on the new host
 * and move the AgendaCenter, the same source, never a second one. An undo takes the same rows back; the
 * hourly job does so by itself when the verifier has put the old website back.
 * @module
 */
import { wallMarker, challengePage } from "./bot-wall.js";
import { websiteRank } from "./cisa-dotgov.js";
import { crawlScope, refreshEssentialsStatements } from "./essentials-crawl.js";
import { pageFeatures } from "./page-features.js";
import { hostSql, siteHostOf } from "./site-refusals.js";
import { MOVED_FLOW, isVendorHost } from "./website-move-log.js";
import { websiteUrlFor } from "./website-verify.js";

/** One row per switch or undo; subject = the government. */
export const GOV_SWITCH_FLOW = "website_gov_switch";
/** Most candidates one call takes: two stored pages are read for each. */
export const MAX_GOV_SWITCHES = 25;
/** A page of either site older than this says nothing about what is there today. */
export const GOV_CHECK_MAX_DAYS = 60;
/** Share of the two pages' text, and of their own links, that must be common to both. */
export const SAME_SITE_SHARE = 0.7;
/** Links on the site itself, on each page: fewer prove nothing. */
export const SAME_SITE_MIN_LINKS = 8;
/** Three-word phrases on each page besides its title: a page drawn by scripts has none to compare. */
export const SAME_SITE_MIN_PHRASES = 25;
/** Links from the .gov page to the old address before that counts as calling it its own. */
const OWN_ADDRESS_LINKS = 3;

/** Every answer of the rule. Only `same_site` is a switch. */
export const GOV_SWITCH_REASONS = [
  "same_site",
  "not_beside", // not an accepted .gov beside a found website that is none, or no longer
  "unread", // one of the two pages is not stored, or is a wall
  "check_too_old", // one of the two was last read more than GOV_CHECK_MAX_DAYS ago
  "not_whole_site", // one of the two is a page or folder of a host
  "ranks_lower", // the verifier would put the old address back (websiteRank)
  "shared_host", // one of the two hosts is another government's website too
  "two_agendacenters", // the .gov has an AgendaCenter source of its own already
  "calls_old_address_its_own", // the .gov page names or links the old address as the site's
  "different_site",
] as const;
export type GovSwitchReason = (typeof GOV_SWITCH_REASONS)[number];

export interface SitePage {
  url: string;
  body: string;
}
export interface SameSite {
  /** Share of three-word phrases, and of links on the site itself, common to both pages (0–1). */
  text: number;
  links: number;
  /** The fewer of the two pages' own links. */
  fewestLinks: number;
  /** The fewer of the two pages' phrases, titles left out. */
  fewestPhrases: number;
  callsOldItsOwn: boolean;
}

const hostOf = (url: string, base: string): string | null => {
  try {
    return siteHostOf(new URL(url, base).href);
  } catch {
    return null;
  }
};
const attribute = (tag: string | undefined, name: string): string | null => {
  const m =
    tag && new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3] ?? null) : null;
};

function phrases(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  const out = new Set<string>();
  for (let i = 0; i + 3 <= words.length; i++) out.add(words.slice(i, i + 3).join(" "));
  return out;
}
/** What the page itself says: the title both sites of a county share is no content. */
const phrasesOf = (html: string) =>
  phrases(pageFeatures(html.replace(/<title\b[\s\S]*?<\/title>/gi, " ")).text);
function share(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let common = 0;
  for (const x of a) if (b.has(x)) common++;
  const all = a.size + b.size - common;
  return all === 0 ? 0 : common / all;
}

/** A front page's links on the site itself (path and query, either address), and hosts it spells out. */
function linksOf(page: SitePage, hosts: ReadonlySet<string>) {
  const own = new Set<string>();
  const spelled = new Map<string, number>();
  for (const [tag] of page.body.matchAll(/<a\b[^>]*>/gi)) {
    const href = attribute(tag, "href")?.replace(/&amp;/g, "&").trim();
    if (!href || href.startsWith("#")) continue;
    let u: URL;
    try {
      u = new URL(href, page.url);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(u.protocol)) continue;
    const host = siteHostOf(u.href) ?? "";
    if (/^(?:https?:)?\/\//i.test(href)) spelled.set(host, (spelled.get(host) ?? 0) + 1);
    const path = (u.pathname.replace(/\/+$/, "") + u.search).toLowerCase();
    if (hosts.has(host) && path !== "") own.add(path);
  }
  return { own, spelled };
}

/** What two front pages of one government have in common. Pure. */
export function compareSites(gov: SitePage, old: SitePage): SameSite {
  const govHost = siteHostOf(gov.url) ?? "";
  const oldHost = siteHostOf(old.url) ?? "";
  const hosts = new Set([govHost, oldHost]);
  const a = linksOf(gov, hosts);
  const b = linksOf(old, hosts);
  const [govText, oldText] = [phrasesOf(gov.body), phrasesOf(old.body)];
  const tags = (re: RegExp) => re.exec(gov.body)?.[0];
  const named = [
    attribute(tags(/<link\b[^>]*\brel\s*=\s*["']?canonical\b[^>]*>/i), "href"),
    attribute(tags(/<meta\b[^>]*\bproperty\s*=\s*["']?og:url\b[^>]*>/i), "content"),
    attribute(tags(/<base\b[^>]*>/i), "href"),
  ].map((u) => (u ? hostOf(u, gov.url) : null));
  const toOld = a.spelled.get(oldHost) ?? 0;
  return {
    text: share(govText, oldText),
    fewestPhrases: Math.min(govText.size, oldText.size),
    links: share(a.own, b.own),
    fewestLinks: Math.min(a.own.size, b.own.size),
    callsOldItsOwn:
      named.includes(oldHost) ||
      (toOld >= OWN_ADDRESS_LINKS && toOld >= (a.spelled.get(govHost) ?? 0)),
  };
}

export function isSameSite(s: SameSite): boolean {
  return (
    s.text >= SAME_SITE_SHARE &&
    s.links >= SAME_SITE_SHARE &&
    s.fewestLinks >= SAME_SITE_MIN_LINKS &&
    s.fewestPhrases >= SAME_SITE_MIN_PHRASES
  );
}

export interface GovSwitch {
  candidate_id: number;
  reason: GovSwitchReason;
  government_id?: string;
  name?: string;
  state?: string;
  from_candidate_id?: number;
  from_url?: string;
  to_url?: string;
  /** When each of the two pages was read. */
  from_read_at?: string | null;
  to_read_at?: string | null;
  /** How alike the two pages are, when both could be read. */
  text?: number;
  links?: number;
  /** Set only by a call that applies: whether the website was changed. */
  switched?: boolean;
}

interface Pair {
  id: number;
  url: string;
  final_url: string | null;
  verified_at: string | null;
  key: string | null;
  government_id: string;
  name: string;
  gov_type: string;
  state: string;
  county_name: string | null;
  website_url: string;
  old_id: number;
  old_key: string | null;
  old_verified_at: string | null;
  /** AgendaCenter sources: on the .gov, and elsewhere. */
  gov_centers: number;
  other_centers: number;
}

const isGov = (url: string) => (siteHostOf(url) ?? "").endsWith(".gov");
const isWholeSite = (url: string) => {
  const scope = crawlScope(url);
  return scope?.kind === "site" && scope.prefix === "/";
};

/** Judges the given .gov candidates; with `apply`, makes the switches the rule says yes to. */
export async function runGovSwitches(
  db: D1Database,
  bucket: R2Bucket,
  opts: { candidateIds: readonly number[]; apply: boolean; now?: Date },
): Promise<GovSwitch[]> {
  const now = opts.now ?? new Date();
  const ids = [...new Set(opts.candidateIds)].slice(0, MAX_GOV_SWITCHES);
  const { results } = await db
    .prepare(
      `SELECT c.id, c.url, c.final_url, c.verified_at, c.evidence_r2_key AS key, c.government_id,
              g.name, g.gov_type, g.state, g.county_name, w.website_url, o.id AS old_id,
              o.evidence_r2_key AS old_key, o.verified_at AS old_verified_at,
              (SELECT COUNT(*) FROM meeting_sources s WHERE s.government_id = c.government_id
                AND s.platform = 'agendacenter'
                AND ${hostSql("s.tenant")} = ${hostSql("COALESCE(c.final_url, c.url)")}) AS gov_centers,
              (SELECT COUNT(*) FROM meeting_sources s WHERE s.government_id = c.government_id
                AND s.platform = 'agendacenter'
                AND ${hostSql("s.tenant")} <> ${hostSql("COALESCE(c.final_url, c.url)")}) AS other_centers
       FROM website_candidates c
       JOIN governments g ON g.id = c.government_id AND g.is_active = 1
       JOIN government_websites w ON w.government_id = c.government_id AND w.status = 'found'
        AND w.candidate_id <> c.id
       JOIN website_candidates o ON o.id = w.candidate_id
       WHERE c.id IN (SELECT value FROM json_each(?)) AND c.verdict = 'accepted'`,
    )
    .bind(JSON.stringify(ids))
    .all<Pair>();
  const pairs = new Map(results.map((r) => [r.id, r]));
  const shared = await hostsOfOthers(db, results);
  const page = async (key: string | null) =>
    key ? ((await (await bucket.get(key))?.text()) ?? null) : null;
  const out: GovSwitch[] = [];
  const switched = new Set<string>();
  for (const id of ids) {
    const p = pairs.get(id);
    const to =
      p && websiteUrlFor({ finalUrl: p.final_url ?? p.url } as Parameters<typeof websiteUrlFor>[0]);
    if (!p || !to || !isGov(to) || isGov(p.website_url) || switched.has(p.government_id)) {
      out.push({ candidate_id: id, reason: "not_beside" });
      continue;
    }
    const row: GovSwitch = {
      candidate_id: id,
      reason: "different_site",
      government_id: p.government_id,
      name: p.name,
      state: p.state,
      from_candidate_id: p.old_id,
      from_url: p.website_url,
      to_url: to,
      from_read_at: p.old_verified_at,
      to_read_at: p.verified_at,
    };
    out.push(row);
    const [gov, old] = [await page(p.key), await page(p.old_key)];
    if (gov === null || old === null || isWallPage(gov) || isWallPage(old)) {
      row.reason = "unread";
      continue;
    }
    const alike = compareSites({ url: to, body: gov }, { url: p.website_url, body: old });
    row.text = Math.round(alike.text * 100) / 100;
    row.links = Math.round(alike.links * 100) / 100;
    const fresh = (at: string | null) =>
      now.getTime() - Date.parse(at ?? "") <= GOV_CHECK_MAX_DAYS * 86_400_000;
    row.reason = !isSameSite(alike)
      ? "different_site"
      : alike.callsOldItsOwn
        ? "calls_old_address_its_own"
        : !isWholeSite(to) || !isWholeSite(p.website_url)
          ? "not_whole_site"
          : websiteRank(to, p) < websiteRank(p.website_url, p)
            ? "ranks_lower"
            : shared.has(`${p.government_id}|${siteHostOf(to)}`) ||
                shared.has(`${p.government_id}|${siteHostOf(p.website_url)}`)
              ? "shared_host"
              : p.gov_centers > 0 && p.other_centers > 0
                ? "two_agendacenters"
                : !fresh(p.verified_at) || !fresh(p.old_verified_at)
                  ? "check_too_old"
                  : "same_site";
    if (!opts.apply || row.reason !== "same_site") continue;
    row.switched = await switchWebsite(db, {
      governmentId: p.government_id,
      current: { candidateId: p.old_id, url: p.website_url },
      from: { candidateId: p.old_id, url: p.website_url },
      to: { candidateId: id, url: to },
      status: "switched",
      moved: await rowsOf(db, p.government_id, p.old_id),
      detail: { text: row.text, links: row.links },
      now,
    });
    if (row.switched) switched.add(p.government_id);
  }
  return out;
}

const isWallPage = (body: string) =>
  wallMarker({ status: 200, body }) !== null || challengePage(body) !== null;

/** `<government>|<host>` of each pair whose host is also another government's current website. */
async function hostsOfOthers(db: D1Database, pairs: readonly Pair[]): Promise<Set<string>> {
  const hosts = new Map<string, Set<string>>();
  for (const p of pairs)
    for (const url of [p.final_url ?? p.url, p.website_url]) {
      const h = siteHostOf(url);
      if (h) hosts.set(h, (hosts.get(h) ?? new Set()).add(p.government_id));
    }
  const out = new Set<string>();
  if (hosts.size === 0) return out;
  const { results } = await db
    .prepare(
      `SELECT government_id, ${hostSql("website_url")} AS host FROM government_websites
       WHERE status = 'found' AND ${hostSql("website_url")} IN (SELECT value FROM json_each(?))`,
    )
    .bind(JSON.stringify([...hosts.keys()]))
    .all<{ government_id: string; host: string }>();
  for (const r of results)
    for (const id of hosts.get(r.host) ?? [])
      if (id !== r.government_id) out.add(`${id}|${r.host}`);
  return out;
}

interface SwitchDetail {
  from_candidate_id: number;
  to_candidate_id: number;
  from_url: string;
  to_url: string;
  /** The rows that went along, by table: what an undo takes back, and nothing else. */
  moved: Moved;
}
const TABLES = ["essential_locations", "essential_absences", "meeting_sources"] as const;
type Moved = Record<(typeof TABLES)[number], number[]>;

/** The government's last switch, unless it was undone since. */
async function lastSwitch(db: D1Database, governmentId: string): Promise<SwitchDetail | null> {
  const last = await db
    .prepare(
      `SELECT status, detail FROM flow_runs WHERE flow = '${GOV_SWITCH_FLOW}' AND subject_id = ?
       ORDER BY id DESC LIMIT 1`,
    )
    .bind(governmentId)
    .first<{ status: string; detail: string }>();
  return last?.status === "switched" ? (JSON.parse(last.detail) as SwitchDetail) : null;
}

/**
 * Puts back the website a government had before its last switch, and the rows that went along with it.
 * What the .gov had of its own, or was found there since, stays with the .gov. Also when the verifier
 * already put the old website back (the .gov failed a check, or an audit rejected it): then only the
 * rows are missing. False when the website is a third one by now.
 */
async function undo(db: D1Database, governmentId: string, now: Date): Promise<boolean> {
  const d = await lastSwitch(db, governmentId);
  const site = await db
    .prepare(
      `SELECT candidate_id, website_url FROM government_websites
       WHERE government_id = ? AND status = 'found'`,
    )
    .bind(governmentId)
    .first<{ candidate_id: number; website_url: string }>();
  if (!d || !site || ![d.from_candidate_id, d.to_candidate_id].includes(site.candidate_id))
    return false;
  const isBack = site.candidate_id === d.from_candidate_id;
  return switchWebsite(db, {
    governmentId,
    current: { candidateId: site.candidate_id, url: site.website_url },
    from: { candidateId: d.to_candidate_id, url: isBack ? d.to_url : site.website_url },
    to: { candidateId: d.from_candidate_id, url: isBack ? site.website_url : d.from_url },
    status: "undone",
    moved: d.moved,
    detail: { website_was_back: isBack },
    now,
  });
}

/** Undoes the last switch of each of the given governments. */
export async function undoGovSwitches(
  db: D1Database,
  governmentIds: readonly string[],
  now: Date = new Date(),
): Promise<{ government_id: string; undone: boolean }[]> {
  const out: { government_id: string; undone: boolean }[] = [];
  for (const id of [...new Set(governmentIds)].slice(0, MAX_GOV_SWITCHES))
    out.push({ government_id: id, undone: await undo(db, id, now) });
  return out;
}

/**
 * The hourly job's part (website-moves.ts): where the verifier has put the old website back since a
 * switch, its rows follow. Without this the government would show no links and no meetings.
 */
export async function restoreLostSwitches(
  db: D1Database,
  opts: { limit?: number; now?: Date } = {},
): Promise<number> {
  const { results } = await db
    .prepare(
      `SELECT s.subject_id AS id FROM flow_runs s
       JOIN government_websites w ON w.government_id = s.subject_id AND w.status = 'found'
        AND w.candidate_id = json_extract(s.detail, '$.from_candidate_id')
       WHERE s.flow = ?1 AND s.status = 'switched'
         AND NOT EXISTS (SELECT 1 FROM flow_runs n
                         WHERE n.flow = ?1 AND n.subject_id = s.subject_id AND n.id > s.id)
       ORDER BY s.id LIMIT ?2`,
    )
    .bind(GOV_SWITCH_FLOW, Math.min(opts.limit ?? MAX_GOV_SWITCHES, MAX_GOV_SWITCHES))
    .all<{ id: string }>();
  let restored = 0;
  for (const { id } of results) if (await undo(db, id, opts.now ?? new Date())) restored++;
  return restored;
}

/** The ids of the government's rows that belong to a candidate. */
async function rowsOf(db: D1Database, governmentId: string, candidateId: number): Promise<Moved> {
  const out = {} as Moved;
  for (const table of TABLES) {
    const { results } = await db
      .prepare(`SELECT id FROM ${table} WHERE government_id = ? AND website_candidate_id = ?`)
      .bind(governmentId, candidateId)
      .all<{ id: number }>();
    out[table] = results.map((r) => r.id);
  }
  return out;
}

/**
 * The switch, as one transaction. Every statement after the first holds only once the website is the
 * new candidate's, and the first only while it is still the one that was read, so a website changed
 * in between is left alone. A row the new candidate already has of its own keeps its place
 * (`OR IGNORE`); the old one then stays with the old candidate.
 */
async function switchWebsite(
  db: D1Database,
  s: {
    governmentId: string;
    /** The website as it stands: `from`, or `to` when only the rows are to follow. */
    current: { candidateId: number; url: string };
    from: { candidateId: number; url: string };
    to: { candidateId: number; url: string };
    status: "switched" | "undone";
    moved: Moved;
    detail: Record<string, unknown>;
    now: Date;
  },
): Promise<boolean> {
  const at = s.now.toISOString();
  const gov = s.governmentId;
  const toHost = siteHostOf(s.to.url);
  const urls = { from_url: s.from.url, to_url: s.to.url };
  const NOW_NEW = `EXISTS (SELECT 1 FROM government_websites w WHERE w.government_id = ?1
                           AND w.candidate_id = ?2 AND w.updated_at = ?3)`;
  const rekey = (table: (typeof TABLES)[number]) =>
    db
      .prepare(
        `UPDATE OR IGNORE ${table} SET website_candidate_id = ?2
         WHERE id IN (SELECT value FROM json_each(?5)) AND government_id = ?1
           AND website_candidate_id = ?4 AND ${NOW_NEW}`,
      )
      .bind(gov, s.to.candidateId, at, s.from.candidateId, JSON.stringify(s.moved[table]));
  const log = (flow: string, status: string, method: string, detail: Record<string, unknown>) =>
    db
      .prepare(
        `INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
         SELECT ?4, ?1, ?5, ?6, ?7, ?3 WHERE ${NOW_NEW}`,
      )
      .bind(gov, s.to.candidateId, at, flow, status, method, JSON.stringify(detail));
  const [first] = await db.batch([
    db
      .prepare(
        `UPDATE government_websites SET website_url = ?1, candidate_id = ?2, updated_at = ?3,
                checked_at = COALESCE((SELECT verified_at FROM website_candidates WHERE id = ?2), ?3)
         WHERE government_id = ?4 AND candidate_id = ?5 AND website_url = ?6 AND status = 'found'
           AND EXISTS (SELECT 1 FROM website_candidates c WHERE c.id = ?2 AND c.verdict = 'accepted'
                         AND c.government_id = ?4)`,
      )
      .bind(s.to.url, s.to.candidateId, at, gov, s.current.candidateId, s.current.url),
    ...TABLES.map(rekey),
    log(GOV_SWITCH_FLOW, s.status, "same_site", {
      from_candidate_id: s.from.candidateId,
      to_candidate_id: s.to.candidateId,
      ...urls,
      ...s.detail,
      moved: s.moved,
    }),
    // What the hourly job works from (website-moves.ts).
    ...(toHost && !isVendorHost(toHost)
      ? [
          log(MOVED_FLOW, "moved", GOV_SWITCH_FLOW, {
            candidate_id: s.to.candidateId,
            from: siteHostOf(s.from.url),
            to: toHost,
            ...urls,
          }),
        ]
      : []),
  ]);
  if ((first?.meta?.changes ?? 0) === 0) return false;
  await db.batch(refreshEssentialsStatements(db, gov, s.to.candidateId, at));
  return true;
}
