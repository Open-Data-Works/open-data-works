import { Hono, type Context } from "hono";
import {
  EXPLORE_INSTANT_MAX,
  countMatches,
  createExportRequest,
  exploreContentType,
  exploreOptions,
  exportFilename,
  fetchExploreRows,
  getExportDownload,
  normalizeEmail,
  parseExploreFilters,
  renderExploreRows,
  type ExploreFilters,
} from "@gap-map/core";
import { createLogger } from "@open-data-works/logger";
import type { Env } from "../index.js";
import { SHARED_ANSWER_CACHE_CONTROL, SharedAnswers } from "../shared-answers.js";
import { publicLimit } from "../middleware/public-limit.js";

const log = createLogger({ service: "gap-map-api" });

/**
 * The Explore page's routes (Desk spec 2026-12-14): a live count, an instant download of a small
 * result, and a request for a big one by emailed link. Logic lives in core/src/explore.ts and
 * explore-requests.ts. Public, no key, every route rate-limited and bounded.
 *
 * Limits per client per minute: count 40 (the page asks once per change of
 * the form, 250 ms after the last), instant download 10 (the export limiter), request 3.
 */
export const EXPLORE_COUNT_PER_MINUTE = 40;
export const EXPLORE_EXPORT_PER_MINUTE = 10;
export const EXPLORE_REQUEST_PER_MINUTE = 3;
export const EXPLORE_OPTIONS_PER_MINUTE = 30;
export const EXPLORE_DOWNLOAD_PER_MINUTE = 30;
/** A request body is a short JSON object: an address and a query string. */
export const EXPLORE_REQUEST_MAX_BYTES = 4096;

/** Emailed exports need the bucket and the send_email binding; without both the form says unavailable. */
export function emailedExportsAvailable(env: Pick<Env, "EXPORTS" | "EMAIL">): boolean {
  return Boolean(env.EXPORTS && env.EMAIL);
}

const exploreRoute = new Hono<{ Bindings: Env }>();

const counts = new SharedAnswers<number>();
/** The count of these filters, shared by the requests that ask for the same governments. */
function sharedCount(c: Context<{ Bindings: Env }>, f: ExploreFilters): Promise<number> {
  // What the file holds does not change how many match; nor does the order of a filter's values.
  const key = JSON.stringify(
    Object.entries({ ...f, sections: null, format: null }).map(([k, v]) => [
      k,
      Array.isArray(v) ? [...v].sort() : v,
    ]),
  );
  return counts.get(c, key, () => countMatches(c.env.GAPMAP_DB, f));
}

exploreRoute.get("/options", publicLimit("explore-options", EXPLORE_OPTIONS_PER_MINUTE), (c) => {
  c.header("Cache-Control", "public, max-age=300");
  return c.json({ ...exploreOptions(), emailed_exports: emailedExportsAvailable(c.env) });
});

exploreRoute.get(
  "/count",
  publicLimit("explore-count", EXPLORE_COUNT_PER_MINUTE, "EXPLORE_LIMITER"),
  async (c) => {
    const parsed = parseExploreFilters(new URL(c.req.url).searchParams);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const count = await sharedCount(c, parsed.filters);
    c.header("Cache-Control", SHARED_ANSWER_CACHE_CONTROL);
    return c.json({
      count,
      instant: count <= EXPLORE_INSTANT_MAX,
      instant_max: EXPLORE_INSTANT_MAX,
    });
  },
);

exploreRoute.get(
  "/export",
  publicLimit("explore-export", EXPLORE_EXPORT_PER_MINUTE, "EXPORT_LIMITER"),
  async (c) => {
    const parsed = parseExploreFilters(new URL(c.req.url).searchParams);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const f = parsed.filters;
    const rows = await fetchExploreRows(c.env.GAPMAP_DB, f, { limit: EXPLORE_INSTANT_MAX + 1 });
    if (rows.length > EXPLORE_INSTANT_MAX) {
      const count = await sharedCount(c, f);
      return c.json(
        {
          error: `More than ${EXPLORE_INSTANT_MAX} rows match. Narrow the filters, or ask for an emailed link.`,
          count,
          instant_max: EXPLORE_INSTANT_MAX,
        },
        413,
      );
    }
    return new Response(renderExploreRows(rows, f), {
      headers: {
        "Content-Type": exploreContentType(f.format),
        "Content-Disposition": `attachment; filename="${exportFilename(f, new Date().toISOString().slice(0, 10))}"`,
        "Cache-Control": "public, max-age=300",
        "Access-Control-Allow-Origin": "*",
      },
    });
  },
);

exploreRoute.post(
  "/requests",
  publicLimit("explore-request", EXPLORE_REQUEST_PER_MINUTE, "EXPLORE_REQUEST_LIMITER"),
  async (c) => {
    if (!emailedExportsAvailable(c.env)) {
      return c.json(
        {
          error:
            "Emailed exports are unavailable right now. Narrow the filters to download instantly.",
        },
        503,
      );
    }
    const text = await c.req.text();
    if (text.length > EXPLORE_REQUEST_MAX_BYTES)
      return c.json({ error: "Request too large." }, 413);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return c.json({ error: "Send JSON: { email, query }." }, 400);
    }
    const { email: rawEmail, query } = (body && typeof body === "object" ? body : {}) as {
      email?: unknown;
      query?: unknown;
    };
    const email = normalizeEmail(rawEmail);
    if (!email) return c.json({ error: "Enter a valid email address." }, 400);
    if (typeof query !== "string")
      return c.json({ error: "query must be the filter query string." }, 400);
    const parsed = parseExploreFilters(new URLSearchParams(query));
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const made = await createExportRequest(c.env.GAPMAP_DB, { email, filters: parsed.filters });
    if (!made.ok) {
      const answers = {
        empty: [400, "No governments match those filters."],
        busy: [503, "Many export requests are waiting. Try again in a few minutes."],
        daily_cap: [429, "Today's limit on emailed exports is reached. Try again tomorrow."],
        already_waiting: [
          429,
          "A link is already on its way to that address. Wait for it before asking again.",
        ],
      } as const;
      const [status, error] = answers[made.reason];
      return c.json({ error }, status);
    }
    log.info("export requested", { count: made.rows });
    // The id is the download token: it goes only in the email, never back to the requester.
    return c.json(
      { ok: true, rows: made.rows, message: "We will email the link in a few minutes." },
      202,
    );
  },
);

exploreRoute.get(
  "/download/:id",
  publicLimit("explore-download", EXPLORE_DOWNLOAD_PER_MINUTE),
  async (c) => {
    if (!c.env.EXPORTS) return c.json({ error: "Not found." }, 404);
    const res = await getExportDownload(c.env.GAPMAP_DB, c.env.EXPORTS, c.req.param("id"));
    if (res.status === "ok") {
      return new Response(res.body, {
        headers: {
          "Content-Type": res.contentType,
          "Content-Disposition": `attachment; filename="${res.filename}"`,
          "Cache-Control": "private, no-store",
          "X-Robots-Tag": "noindex",
        },
      });
    }
    const answers = {
      not_found: [404, "Not found."],
      not_ready: [409, "This export is not ready yet."],
      expired: [410, "This link has expired. Request the export again."],
    } as const;
    const [status, error] = answers[res.status];
    return c.json({ error }, status);
  },
);

export default exploreRoute;
