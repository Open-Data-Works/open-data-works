import { Hono } from "hono";
import {
  SEARCH_MAX_CHARS,
  SEARCH_MIN_CHARS,
  exportGovernment,
  foldName,
  governmentProfile,
  publicCoverage,
  type Coverage,
  searchGovernments,
} from "@gap-map/core";
import type { Env } from "../index.js";
import { publicLimit } from "../middleware/public-limit.js";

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
/** The coverage counts are recomputed at most this often per isolate (and cached by clients). */
export const COVERAGE_CACHE_MS = 15 * 60 * 1000;
/** A government id is a short alphanumeric Census id; anything else is not looked up. */
export const GOVERNMENT_ID_RE = /^[A-Za-z0-9]{1,20}$/;

const publicRoute = new Hono<{ Bindings: Env }>();

let coverageCache: { at: number; value: Coverage } | null = null;
export function resetCoverageCache(): void {
  coverageCache = null;
}

publicRoute.get(
  "/coverage",
  publicLimit("coverage", COVERAGE_PER_MINUTE, "COVERAGE_LIMITER"),
  async (c) => {
    const now = Date.now();
    if (!coverageCache || now - coverageCache.at > COVERAGE_CACHE_MS) {
      coverageCache = { at: now, value: await publicCoverage(c.env.GAPMAP_DB) };
    }
    c.header("Cache-Control", "public, max-age=900");
    return c.json(coverageCache.value);
  },
);

publicRoute.get(
  "/search",
  publicLimit("search", SEARCH_PER_MINUTE, "SEARCH_LIMITER"),
  async (c) => {
    const q = c.req.query("q") ?? "";
    if (foldName(q.slice(0, SEARCH_MAX_CHARS)).replace(/ /g, "").length < SEARCH_MIN_CHARS) {
      return c.json({ error: `Type at least ${SEARCH_MIN_CHARS} characters.` }, 400);
    }
    const results = await searchGovernments(c.env.GAPMAP_DB, q);
    c.header("Cache-Control", "public, max-age=60");
    return c.json({ query: q.slice(0, SEARCH_MAX_CHARS), results });
  },
);

publicRoute.get(
  "/governments/:id",
  publicLimit("profile", PROFILE_PER_MINUTE, "PROFILE_LIMITER"),
  async (c) => {
    const id = c.req.param("id");
    if (!GOVERNMENT_ID_RE.test(id)) return c.json({ error: "Government not found." }, 404);
    const profile = await governmentProfile(c.env.GAPMAP_DB, id);
    if (!profile) return c.json({ error: "Government not found." }, 404);
    c.header("Cache-Control", "public, max-age=300");
    return c.json(profile);
  },
);

publicRoute.get(
  "/governments/:id/export",
  publicLimit("export", EXPORT_PER_MINUTE, "EXPORT_LIMITER"),
  async (c) => {
    const id = c.req.param("id");
    if (!GOVERNMENT_ID_RE.test(id)) return c.json({ error: "Government not found." }, 404);
    const file = await exportGovernment(c.env.GAPMAP_DB, id);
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
