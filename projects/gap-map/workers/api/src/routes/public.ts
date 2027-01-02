import { Hono } from "hono";
import {
  AGENDA_TITLES_MAX,
  EXPORT_MEETINGS_MAX,
  GOVERNMENT_FIELDS,
  MEETINGS_SHOWN,
  SEARCH_LIMIT,
  SEARCH_MAX_CHARS,
  EXPLORE_INSTANT_MAX,
  EXPLORE_PARAMS,
  EXPORT_LINK_DAYS,
  SEARCH_MIN_CHARS,
  SECTION_DOCS,
  SECTION_FIELDS,
  exportGovernment,
  foldName,
  governmentMeetings,
  governmentProfile,
  parseTitleIds,
  meetingPlatformDocs,
  publishedTitles,
  REPORT_BODY_MAX_BYTES,
  REPORT_KINDS,
  REPORT_SECTIONS,
  REPORT_STATS_DAYS,
  REPORTS_PUBLIC_MAX,
  UPCOMING_SHOWN,
  searchGovernments,
  storedCoverage,
  type SearchResult,
  type StoredCoverage,
} from "@gap-map/core";
import { createLogger } from "@open-data-works/logger";
import type { Env } from "../index.js";
import { bundledFiles } from "../bundled-files.js";
import { SHARED_ANSWER_CACHE_CONTROL, SharedAnswers } from "../shared-answers.js";
import { REPORTS_PER_MINUTE, REPORTS_READ_PER_MINUTE } from "./reports.js";
import { PUBLIC_WINDOW_MS, publicLimit } from "../middleware/public-limit.js";
import {
  EXPLORE_COUNT_PER_MINUTE,
  EXPLORE_DOWNLOAD_PER_MINUTE,
  EXPLORE_OPTIONS_PER_MINUTE,
  EXPLORE_EXPORT_PER_MINUTE,
  EXPLORE_REQUEST_PER_MINUTE,
} from "./explore.js";

/**
 * Public, read-only routes behind the site (Desk ruling odw-public-site-2026-12-14): no key, GET
 * only, every route rate-limited and bounded. Logic lives in core/src/public-site.ts.
 *
 * Limits per client per minute: search and a government page 60, an export 10.
 */
export const SEARCH_PER_MINUTE = 60;
export const PROFILE_PER_MINUTE = 60;
export const EXPORT_PER_MINUTE = 10;
export const COVERAGE_PER_MINUTE = 30;
export const DICTIONARY_PER_MINUTE = 30;
/** A government id is a short alphanumeric Census id; anything else is not looked up. */
export const GOVERNMENT_ID_RE = /^[A-Za-z0-9]{1,20}$/;

/** The public routes as the Data page documents them (GET /v1/dictionary); limits come from the constants above. */
export function publicRouteDocs() {
  return [
    {
      method: "GET",
      path: "/v1/search",
      summary: "Find governments by name. Fuzzy; also lists governments with no website.",
      params: [
        { name: "q", description: `Name, ${SEARCH_MIN_CHARS} to ${SEARCH_MAX_CHARS} characters.` },
      ],
      per_minute: SEARCH_PER_MINUTE,
      response: `{ query, results: [{ id, label, ... }] }, at most ${SEARCH_LIMIT} results, no paging: refine the name instead.`,
    },
    {
      method: "GET",
      path: "/v1/governments/{id}",
      summary: "One government with every section, each with its source and date.",
      params: [
        { name: "id", description: "Census government id, letters and digits, 20 at most." },
      ],
      per_minute: PROFILE_PER_MINUTE,
      response: `A government record with its sections; meetings show the last ${MEETINGS_SHOWN} and the true total.`,
    },
    {
      method: "GET",
      path: "/v1/governments/{id}/meetings",
      summary: "Every published meeting of one government, by board, newest first.",
      params: [{ name: "id", description: "Census government id." }],
      per_minute: PROFILE_PER_MINUTE,
      response: `{ total, upcoming: { shown, more }, bodies: [{ name, count, meetings }], sources }; the next ${UPCOMING_SHOWN} upcoming meetings, up to ${EXPORT_MEETINGS_MAX} in all.`,
    },
    {
      method: "GET",
      path: "/v1/agenda-items/titles",
      summary: "The published titles of agenda items, by item id (the ids of the nightly files).",
      params: [{ name: "ids", description: `Item ids, by commas, ${AGENDA_TITLES_MAX} at most.` }],
      per_minute: PROFILE_PER_MINUTE,
      response: "{ titles: { [id]: title } }; an item that is not public is left out.",
    },
    {
      method: "POST",
      path: "/v1/reports",
      summary:
        "Report something on a town page: missing, wrong, out of date, or more data to read. No name or email.",
      params: [
        {
          name: "government_id, section, kind, note, url",
          description: `JSON body, at most ${REPORT_BODY_MAX_BYTES} bytes. kind: ${REPORT_KINDS.join(", ")}. section: ${REPORT_SECTIONS.join(", ")}. note and url optional.`,
        },
      ],
      per_minute: REPORTS_PER_MINUTE,
      response: "HTTP 202. The note and link are kept private; only our reply is published.",
    },
    {
      method: "GET",
      path: "/v1/reports",
      summary: "Reports filed and what we did about them, with response times.",
      params: [
        { name: "government", description: "Optional: one government's reports." },
        { name: "limit", description: `Optional: how many, ${REPORTS_PUBLIC_MAX} at most.` },
      ],
      per_minute: REPORTS_READ_PER_MINUTE,
      response: `{ summary, reports, labels }; medians cover reports filed in the last ${REPORT_STATS_DAYS} days.`,
    },
    {
      method: "GET",
      path: "/v1/governments/{id}/export",
      summary: "One government as a zip: one CSV per section plus government.json.",
      params: [{ name: "id", description: "Census government id." }],
      per_minute: EXPORT_PER_MINUTE,
      response: `application/zip; up to ${EXPORT_MEETINGS_MAX} meetings.`,
    },
    {
      method: "GET",
      path: "/v1/coverage",
      summary: "How many governments each kind of data covers.",
      params: [],
      per_minute: COVERAGE_PER_MINUTE,
      response: "{ as_of, total, items: [{ key, label, count }] }; counted once a day, at as_of.",
    },
    {
      method: "GET",
      path: "/v1/explore/options",
      summary:
        "The values the Explore filters accept (states, types, essentials, platforms, sections).",
      params: [],
      per_minute: EXPLORE_OPTIONS_PER_MINUTE,
      response:
        "{ states, types, website, essentials, platforms, checked, sections, emailed_exports }",
    },
    {
      method: "GET",
      path: "/v1/explore/count",
      summary: "How many governments match the filters.",
      params: [
        { name: EXPLORE_PARAMS.join(", "), description: "The Explore filters, as on /explore." },
      ],
      per_minute: EXPLORE_COUNT_PER_MINUTE,
      response: `{ count, instant, instant_max: ${EXPLORE_INSTANT_MAX} }`,
    },
    {
      method: "GET",
      path: "/v1/explore/export",
      summary: "The matching governments as CSV or JSON, at once.",
      params: [
        {
          name: EXPLORE_PARAMS.join(", "),
          description: "The Explore filters; format=csv|json; sections.",
        },
      ],
      per_minute: EXPLORE_EXPORT_PER_MINUTE,
      response: `text/csv or application/json, up to ${EXPLORE_INSTANT_MAX} rows; more is HTTP 413 with the count.`,
    },
    {
      method: "POST",
      path: "/v1/explore/requests",
      summary:
        "Ask for a large export by emailed link. The address is used only to send that link.",
      params: [
        {
          name: "email, query",
          description: "JSON body: the address and the filter query string.",
        },
      ],
      per_minute: EXPLORE_REQUEST_PER_MINUTE,
      response: `HTTP 202; the link works ${EXPORT_LINK_DAYS} days. HTTP 503 while emailed exports are unavailable.`,
    },
    {
      method: "GET",
      path: "/v1/explore/download/{id}",
      summary: "An emailed export, by the token in the email.",
      params: [{ name: "id", description: "The token from the email." }],
      per_minute: EXPLORE_DOWNLOAD_PER_MINUTE,
      response: "The file; 410 once the link has expired.",
    },
    {
      method: "GET",
      path: "/v1/dictionary",
      summary: "This documentation as data: routes, limits and every field.",
      params: [],
      per_minute: DICTIONARY_PER_MINUTE,
      response:
        "{ rate_limit, routes, government_fields, section_fields, sections, meeting_platforms }",
    },
  ];
}

const log = createLogger({ service: "gap-map-api" });
const publicRoute = new Hono<{ Bindings: Env }>();

const coverageRead = new SharedAnswers<StoredCoverage>();
const searches = new SharedAnswers<SearchResult[]>();

// The day's stored counts (core/src/stored-coverage.ts). Never counted here.
publicRoute.get(
  "/coverage",
  publicLimit("coverage", COVERAGE_PER_MINUTE, "COVERAGE_LIMITER"),
  async (c) => {
    const bucket = c.env.EXPORTS;
    try {
      const value = await coverageRead.get(c, "", async () => {
        const stored = bucket ? await storedCoverage(bucket) : null;
        if (!stored) throw new Error("no stored coverage counts");
        return stored;
      });
      c.header("Cache-Control", "public, max-age=900");
      return c.json(value);
    } catch (err) {
      log.warn("coverage counts unavailable", { error: err, error_kind: "stored_file" });
      return c.json({ error: "Not counted yet. Try again later." }, 503);
    }
  },
);

publicRoute.get("/dictionary", publicLimit("dictionary", DICTIONARY_PER_MINUTE), (c) => {
  c.header("Cache-Control", "public, max-age=3600");
  return c.json({
    rate_limit: {
      window_seconds: PUBLIC_WINDOW_MS / 1000,
      key: "client IP address, per route",
      exceeded: "HTTP 429 with a Retry-After header (seconds)",
      note: "Counted per Cloudflare location, so approximate.",
    },
    routes: publicRouteDocs(),
    government_fields: GOVERNMENT_FIELDS,
    section_fields: SECTION_FIELDS,
    sections: SECTION_DOCS,
    meeting_platforms: meetingPlatformDocs(),
  });
});

publicRoute.get(
  "/search",
  publicLimit("search", SEARCH_PER_MINUTE, "SEARCH_LIMITER"),
  async (c) => {
    const q = c.req.query("q") ?? "";
    if (foldName(q.slice(0, SEARCH_MAX_CHARS)).replace(/ /g, "").length < SEARCH_MIN_CHARS) {
      return c.json({ error: `Type at least ${SEARCH_MIN_CHARS} characters.` }, 400);
    }
    // The search reads nothing but the folded name, so "Daphne" and "daphne " share an answer.
    const results = await searches.get(c, foldName(q.slice(0, SEARCH_MAX_CHARS)), () =>
      searchGovernments(c.env.GAPMAP_DB, q),
    );
    c.header("Cache-Control", SHARED_ANSWER_CACHE_CONTROL);
    return c.json({ query: q.slice(0, SEARCH_MAX_CHARS), results });
  },
);

publicRoute.get(
  "/governments/:id",
  publicLimit("profile", PROFILE_PER_MINUTE, "PROFILE_LIMITER"),
  async (c) => {
    const id = c.req.param("id");
    if (!GOVERNMENT_ID_RE.test(id)) return c.json({ error: "Government not found." }, 404);
    const profile = await governmentProfile(
      c.env.GAPMAP_DB,
      id,
      new Date(),
      await bundledFiles(c.env),
    );
    if (!profile) return c.json({ error: "Government not found." }, 404);
    c.header("Cache-Control", "public, max-age=300");
    return c.json(profile);
  },
);

publicRoute.get(
  "/governments/:id/meetings",
  publicLimit("meetings", PROFILE_PER_MINUTE, "PROFILE_LIMITER"),
  async (c) => {
    const id = c.req.param("id");
    if (!GOVERNMENT_ID_RE.test(id)) return c.json({ error: "Government not found." }, 404);
    const page = await governmentMeetings(c.env.GAPMAP_DB, id);
    if (!page) return c.json({ error: "Government not found." }, 404);
    c.header("Cache-Control", "public, max-age=300");
    return c.json(page);
  },
);

publicRoute.get(
  "/agenda-items/titles",
  publicLimit("agenda-titles", PROFILE_PER_MINUTE, "PROFILE_LIMITER"),
  async (c) => {
    const ids = parseTitleIds(c.req.query("ids"));
    if (!ids)
      return c.json({ error: `ids must be 1 to ${AGENDA_TITLES_MAX} item ids, by commas.` }, 400);
    c.header("Cache-Control", "public, max-age=300");
    return c.json({ titles: await publishedTitles(c.env.GAPMAP_DB, ids) });
  },
);

publicRoute.get(
  "/governments/:id/export",
  publicLimit("export", EXPORT_PER_MINUTE, "EXPORT_LIMITER"),
  async (c) => {
    const id = c.req.param("id");
    if (!GOVERNMENT_ID_RE.test(id)) return c.json({ error: "Government not found." }, 404);
    const file = await exportGovernment(c.env.GAPMAP_DB, id, await bundledFiles(c.env));
    if (!file) return c.json({ error: "Government not found." }, 404);
    return new Response(file.zip, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${file.filename}"`,
        "Cache-Control": "public, max-age=300",
        "Access-Control-Allow-Origin": "*",
      },
    });
  },
);

export default publicRoute;
