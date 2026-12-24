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
 * and move the AgendaCenter, the same source, never a second one. `undo` is the same step back.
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
/** A .gov page older than this says nothing about what is there today. */
export const GOV_CHECK_MAX_DAYS = 60;
/** Share of the two pages' text, and of their own links, that must be common to both. */
export const SAME_SITE_SHARE = 0.7;
/** Links on the site itself, on each page: fewer prove nothing. */
export const SAME_SITE_MIN_LINKS = 8;
/** Links from the .gov page to the old address before that counts as calling it its own. */
const OWN_ADDRESS_LINKS = 3;

/** Every answer of the rule. Only `same_site` is a switch. */
export const GOV_SWITCH_REASONS = [
  "same_site",
  "not_beside", // not an accepted .gov beside a found website that is none, or no longer
  "unread", // one of the two pages is not stored, or is a wall
  "check_too_old", // the .gov was last read more than GOV_CHECK_MAX_DAYS ago
  "not_whole_site", // one of the two is a page or folder of a host
  "ranks_lower", // the verifier would put the old address back (websiteRank)
  "shared_host", // one of the two hosts is another government's website too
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
  const tags = (re: RegExp) => re.exec(gov.body)?.[0];
  const named = [
    attribute(tags(/<link\b[^>]*\brel\s*=\s*["']?canonical\b[^>]*>/i), "href"),
    attribute(tags(/<meta\b[^>]*\bproperty\s*=\s*["']?og:url\b[^>]*>/i), "content"),
    attribute(tags(/<base\b[^>]*>/i), "href"),
  ].map((u) => (u ? hostOf(u, gov.url) : null));
  const toOld = a.spelled.get(oldHost) ?? 0;
  return {
    text: share(phrases(pageFeatures(gov.body).text), phrases(pageFeatures(old.body).text)),
    links: share(a.own, b.own),
    fewestLinks: Math.min(a.own.size, b.own.size),
    callsOldItsOwn:
      named.includes(oldHost) ||
      (toOld >= OWN_ADDRESS_LINKS && toOld >= (a.spelled.get(govHost) ?? 0)),
  };
}

export function isSameSite(s: SameSite): boolean {
  return (
    s.text >= SAME_SITE_SHARE && s.links >= SAME_SITE_SHARE && s.fewestLinks >= SAME_SITE_MIN_LINKS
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
              o.evidence_r2_key AS old_key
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
    const age = now.getTime() - Date.parse(p.verified_at ?? "");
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
              : !(age <= GOV_CHECK_MAX_DAYS * 86_400_000)
                ? "check_too_old"
                : "same_site";
    if (!opts.apply || row.reason !== "same_site") continue;
    row.switched = await switchWebsite(db, {
      governmentId: p.government_id,
      from: { candidateId: p.old_id, url: p.website_url },
      to: { candidateId: id, url: to },
      status: "switched",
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

/** Puts back the websites the given governments had before their last switch. */
export async function undoGovSwitches(
  db: D1Database,
  governmentIds: readonly string[],
  now: Date = new Date(),
): Promise<{ government_id: string; undone: boolean }[]> {
  const out: { government_id: string; undone: boolean }[] = [];
  for (const governmentId of [...new Set(governmentIds)].slice(0, MAX_GOV_SWITCHES)) {
    const last = await db
      .prepare(
        `SELECT status, detail FROM flow_runs WHERE flow = '${GOV_SWITCH_FLOW}' AND subject_id = ?
         ORDER BY id DESC LIMIT 1`,
      )
      .bind(governmentId)
      .first<{ status: string; detail: string }>();
    const d = last?.status === "switched" ? (JSON.parse(last.detail) as SwitchDetail) : null;
    const undone =
      d !== null &&
      (await switchWebsite(db, {
        governmentId,
        from: { candidateId: d.to_candidate_id, url: d.to_url },
        to: { candidateId: d.from_candidate_id, url: d.from_url },
        status: "undone",
        detail: {},
        now,
      }));
    out.push({ government_id: governmentId, undone });
  }
  return out;
}

interface SwitchDetail {
  from_candidate_id: number;
  to_candidate_id: number;
  from_url: string;
  to_url: string;
}

/**
 * The switch, as one transaction. Every statement after the first holds only once the website is the
 * new candidate's, and the first only while it is still the one that was judged, so a website changed
 * in between is left alone. A row the new candidate already has of its own keeps its place
 * (`OR IGNORE`); the old one then stays with the old candidate.
 */
async function switchWebsite(
  db: D1Database,
  s: {
    governmentId: string;
    from: { candidateId: number; url: string };
    to: { candidateId: number; url: string };
    status: "switched" | "undone";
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
  const rekey = (table: string) =>
    db
      .prepare(
        `UPDATE OR IGNORE ${table} SET website_candidate_id = ?2
         WHERE government_id = ?1 AND website_candidate_id = ?4 AND ${NOW_NEW}`,
      )
      .bind(gov, s.to.candidateId, at, s.from.candidateId);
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
      .bind(s.to.url, s.to.candidateId, at, gov, s.from.candidateId, s.from.url),
    rekey("essential_locations"),
    rekey("essential_absences"),
    rekey("meeting_sources"),
    log(GOV_SWITCH_FLOW, s.status, "same_site", {
      from_candidate_id: s.from.candidateId,
      to_candidate_id: s.to.candidateId,
      ...urls,
      ...s.detail,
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
