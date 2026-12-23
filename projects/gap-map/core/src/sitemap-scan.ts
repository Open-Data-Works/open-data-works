/**
 * Sitemap discovery (Civic Ledger phase 1). Validated live this session:
 * direct `{website}/sitemap.xml` guessing (following redirects) works for
 * ~40-42% of real governments across two independent random samples — a
 * meaningful, worthwhile automatic layer, not a guess. A second real,
 * evidence-based pass over the ~29 failures from that trial found two more
 * genuine recoveries by also trying `sitemap_index.xml` and checking
 * `robots.txt`'s `Sitemap:` directive (+4 percentage points; `wp-sitemap.xml`
 * and `sitemap.xml.gz` were tried too and added nothing — both dropped). The
 * remaining ~50-55% (including the ~28% of governments whose Census-listed
 * website doesn't even resolve) is exactly what the manual review layer
 * exists for — this module only attempts automatable, validated candidates,
 * never invents further fallbacks without evidence they're worth it.
 *
 * Simple regex/string extraction on `<loc>`/`<lastmod>` is deliberately used
 * instead of a full XML parser — sitemaps are simple, regular XML, and this
 * keeps the module dependency-free. Upgradeable later if a malformed sitemap
 * breaks it.
 * @module
 */

import { PoliteGetter } from "./polite-get.js";

export interface SitemapUrlEntry {
  url: string;
  lastmod: string | null;
}

export type SitemapScanResult =
  | { status: "found"; sitemapUrl: string; urls: SitemapUrlEntry[] }
  | { status: "no_sitemap" }
  /** robots.txt kept us from a sitemap address, and no other one had a sitemap. */
  | { status: "blocked_by_robots" }
  | { status: "unreachable"; error: string };

export interface ScanSitemapOptions {
  /** Injected for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** Waits between two requests to one site; tests pass a no-op. */
  sleep?: (ms: number) => Promise<void>;
  /** Cap on sub-sitemaps followed from a sitemap index. Default 50 — bounded, never unbounded enumeration. */
  maxSubSitemaps?: number;
  signal?: AbortSignal;
  /**
   * Path suffixes to guess, in order (e.g. "/sitemap.xml"). Defaults to the
   * two validated candidates. Override for tests or experiments.
   */
  candidatePaths?: string[];
}

const DEFAULT_CANDIDATE_PATHS = ["/sitemap.xml", "/sitemap_index.xml"];

function normalizeBase(websiteUrl: string): string {
  const withScheme = /^https?:\/\//i.test(websiteUrl) ? websiteUrl : `http://${websiteUrl}`;
  return withScheme.replace(/\/+$/, "");
}

function withHttps(url: string): string {
  return url.replace(/^http:\/\//i, "https://");
}

/** Same origin (scheme+host+port) — used to decide whether a candidate's
 * failure is evidence the target domain itself is down, vs. an unrelated
 * third-party URL (e.g. a robots.txt-declared sitemap on a different host)
 * failing on its own. */
function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

/** Extracts <loc> (+ optional sibling <lastmod>) from each <sitemap> or <url> block. */
function extractEntries(xml: string, blockTag: "sitemap" | "url"): SitemapUrlEntry[] {
  const blockRe = new RegExp(`<${blockTag}>([\\s\\S]*?)<\\/${blockTag}>`, "gi");
  const locRe = /<loc>\s*([^<\s][^<]*?)\s*<\/loc>/i;
  const lastmodRe = /<lastmod>\s*([^<\s][^<]*?)\s*<\/lastmod>/i;

  const entries: SitemapUrlEntry[] = [];
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(xml)) !== null) {
    const block = match[1]!;
    const loc = locRe.exec(block)?.[1];
    if (!loc) continue;
    const lastmod = lastmodRe.exec(block)?.[1] ?? null;
    entries.push({ url: loc, lastmod });
  }
  return entries;
}

interface FetchedXml {
  kind: "sitemapindex" | "urlset";
  entries: SitemapUrlEntry[];
}

const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Resolves via Cloudflare's own DNS-over-HTTPS JSON API — normal public DNS
 * (RCODE 3 = NXDOMAIN means genuinely no record), not the Workers-internal
 * path that 530s. "resolves" only for a clean NOERROR+Answer; anything else
 * (including a network hiccup on the DoH call itself) is "unknown" rather
 * than guessed either way — this is a diagnostic aid, not a source of truth.
 */
async function checkPublicDns(
  hostname: string,
  fetchFn: typeof fetch,
  signal: AbortSignal | undefined,
): Promise<"resolves" | "no_record" | "unknown"> {
  try {
    const bounded = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(DEFAULT_TIMEOUT_MS)])
      : AbortSignal.timeout(DEFAULT_TIMEOUT_MS);
    const res = await fetchFn(
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=A`,
      { headers: { Accept: "application/dns-json" }, signal: bounded },
    );
    if (!res.ok) return "unknown";
    const body = await res.json<{ Status: number; Answer?: unknown[] }>();
    if (body.Status === 3) return "no_record"; // NXDOMAIN
    if (body.Status === 0 && (body.Answer?.length ?? 0) > 0) return "resolves";
    return "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * Fetches one sitemap/sitemap-index URL, robots.txt first (polite-get.ts): `blocked` when it closes
 * the address to us, null for a "no sitemap here" response (404/403/406).
 */
async function fetchXml(
  getter: PoliteGetter,
  url: string,
  signal: AbortSignal | undefined,
): Promise<FetchedXml | "blocked" | null> {
  // Always bounded — a hanging DNS lookup or slow server must never block a scan indefinitely.
  const got = await getter.get(url, { accept: "*/*", timeoutMs: DEFAULT_TIMEOUT_MS, signal });
  if ("refused" in got) return "blocked";
  const { res } = got;
  if (res.status === 404 || res.status === 403 || res.status === 406) return null;
  if (res.status === 530) {
    // Cloudflare-specific, but NOT one single cause: live testing (2026-07-16,
    // real 530 governments checked in an actual browser) found this status
    // covers at least two unrelated situations that look identical to a
    // Worker's fetch() —
    //   (a) the target is genuinely dead (no public DNS record at all —
    //       DNS_PROBE_FINISHED_NXDOMAIN in a real browser); nothing to fix,
    //       it's the same stale-Census-data problem as any other dead site.
    //   (b) the target is a real, live, Cloudflare-proxied site with a
    //       partial/CNAME DNS setup, where Workers' outbound fetch gets
    //       routed internally ("orange-to-orange") instead of over the
    //       public internet — that internal path can't resolve hostnames the
    //       target zone hasn't fully onboarded, even though the same URL
    //       loads fine in a browser (which never takes this shortcut).
    // Only (b) is a platform limitation worth chasing (e.g. a non-Workers
    // relay); (a) needs the exact same handling as any other dead domain.
    // Disambiguate for real via Cloudflare's own DNS-over-HTTPS API — a
    // first-party Cloudflare service, so this check never hits the same
    // orange-to-orange issue it's diagnosing.
    const dns = await checkPublicDns(new URL(url).hostname, getter.rawFetch, signal);
    const detail =
      dns === "no_record"
        ? "no public DNS record — the domain itself is dead/expired, not a Cloudflare routing issue"
        : dns === "resolves"
          ? "resolves publicly — likely Cloudflare's orange-to-orange routing limitation, not a dead site"
          : "DNS status inconclusive";
    throw new Error(`cf_edge_dns_530 for ${url}: ${detail}`);
  }
  if (!res.ok) throw new Error(`unexpected status ${res.status} for ${url}`);

  const text = await res.text();
  if (/<sitemapindex[\s>]/i.test(text)) {
    return { kind: "sitemapindex", entries: extractEntries(text, "sitemap") };
  }
  if (/<urlset[\s>]/i.test(text)) {
    return { kind: "urlset", entries: extractEntries(text, "url") };
  }
  // Responded 200 but isn't recognizable sitemap XML (e.g. a soft-404 HTML page) — treat as absent.
  return null;
}

/**
 * Best-effort robots.txt check for a declared `Sitemap:` line. Never throws
 * and never counts toward "unreachable" — a missing or broken robots.txt just
 * means this candidate is skipped, falling back to the guessed paths.
 */
async function tryRobotsSitemap(base: string, getter: PoliteGetter): Promise<string | null> {
  try {
    const robots = await getter.robotsFor(new URL(base).origin);
    const declared = robots.kind === "policy" ? robots.policy.sitemaps[0] : undefined;
    return declared ? new URL(declared, base).toString() : null;
  } catch {
    return null;
  }
}

/** Follows a sitemap index's sub-sitemaps, capped. One bad sub-sitemap is isolated, never fails the whole scan. */
async function collectFromIndex(
  index: FetchedXml,
  getter: PoliteGetter,
  signal: AbortSignal | undefined,
  maxSub: number,
): Promise<SitemapUrlEntry[]> {
  const collected: SitemapUrlEntry[] = [];
  for (const { url: subUrl } of index.entries.slice(0, maxSub)) {
    try {
      const sub = await fetchXml(getter, subUrl, signal);
      if (sub && sub !== "blocked") collected.push(...sub.entries);
    } catch {
      // isolated — skip this one sub-sitemap, keep the rest
    }
  }
  return collected;
}

/**
 * Attempts the automated layer validated this session: a robots.txt-declared
 * sitemap (if any), then `{website}/sitemap.xml`, then `{website}/sitemap_index.xml`
 * — in that order, stopping at the first real hit. `wp-sitemap.xml` and
 * `sitemap.xml.gz` were tried against 29 real failures and added nothing
 * (either 0 hits, or — for wp-sitemap.xml — the exact same URL as
 * sitemap_index.xml via redirect, confirmed by checking final URLs), so
 * they're deliberately not included.
 *
 * `unreachable` is scoped to candidates on the SAME origin as the target —
 * a robots.txt-declared sitemap can point at a different host entirely (a
 * CDN, a third-party), and that URL failing says nothing about whether the
 * government's own domain is up. Only a same-origin candidate failing before
 * anything has succeeded counts as evidence the domain itself is down.
 */
async function scanSitemapAtBase(
  base: string,
  getter: PoliteGetter,
  maxSub: number,
  signal: AbortSignal | undefined,
  candidatePaths: string[],
): Promise<SitemapScanResult> {
  const robotsUrl = await tryRobotsSitemap(base, getter);
  const candidates = Array.from(
    new Set([...(robotsUrl ? [robotsUrl] : []), ...candidatePaths.map((p) => `${base}${p}`)]),
  );

  let sawReachable = false;
  let blocked = false;
  for (const candidateUrl of candidates) {
    let root: FetchedXml | "blocked" | null;
    try {
      root = await fetchXml(getter, candidateUrl, signal);
      sawReachable = true;
    } catch (err) {
      // A domain that's genuinely down fails identically on every same-origin
      // candidate — don't multiply the timeout by trying the rest of a dead
      // domain. But once one candidate has proven the domain reachable, a
      // single other candidate failing is isolated (e.g. a redirect loop on
      // just that path), not evidence the domain is down — keep trying the
      // rest. A cross-origin candidate (robots.txt pointing elsewhere)
      // failing is ALWAYS isolated — it was never evidence about this domain.
      if (!sawReachable && sameOrigin(candidateUrl, base)) {
        return { status: "unreachable", error: String(err) };
      }
      continue;
    }
    if (root === "blocked") {
      blocked = true;
      continue;
    }
    if (root === null) continue; // no sitemap at this candidate — try the next

    if (root.kind === "urlset") {
      return { status: "found", sitemapUrl: candidateUrl, urls: root.entries };
    }
    const urls = await collectFromIndex(root, getter, signal, maxSub);
    return { status: "found", sitemapUrl: candidateUrl, urls };
  }

  return { status: blocked ? "blocked_by_robots" : "no_sitemap" };
}

export async function scanSitemap(
  websiteUrl: string,
  opts: ScanSitemapOptions = {},
): Promise<SitemapScanResult> {
  const getter = new PoliteGetter(opts.fetchImpl ?? fetch, {
    userAgent: "CivicLedger/1.0 opendataworks.org (sitemap discovery)",
    ...(opts.sleep ? { sleep: opts.sleep } : {}),
  });
  const maxSub = opts.maxSubSitemaps ?? 50;
  const candidatePaths = opts.candidatePaths ?? DEFAULT_CANDIDATE_PATHS;
  const requestedBase = normalizeBase(websiteUrl);

  // Real governments are essentially never http-only anymore. When the
  // recorded/effective scheme is http, try https FIRST — only fall back to
  // the recorded http if https itself can't be reached at all. This catches
  // the case where the origin no longer accepts plain HTTP connections (no
  // listener, immediate refusal) rather than redirecting, which otherwise
  // reads as a false "unreachable" for a site that's actually live.
  if (!requestedBase.startsWith("http://")) {
    return scanSitemapAtBase(requestedBase, getter, maxSub, opts.signal, candidatePaths);
  }
  const httpsResult = await scanSitemapAtBase(
    withHttps(requestedBase),
    getter,
    maxSub,
    opts.signal,
    candidatePaths,
  );
  if (httpsResult.status !== "unreachable") return httpsResult;
  return scanSitemapAtBase(requestedBase, getter, maxSub, opts.signal, candidatePaths);
}
