import { createLogger } from "@open-data-works/logger";

const log = createLogger({ service: "gap-map-site" });

export interface Env {
  /** Static files (wrangler.toml [assets]). */
  ASSETS: Fetcher;
  /** Service binding to gap-map-api: the only way this worker reaches data. */
  API_SVC: Fetcher;
}

/**
 * The only API paths the site forwards: search, coverage counts, one government, its export. Everything else under
 * /v1 (key-hash, future routes) and all of /admin stay unreachable from the site's address.
 */
export const PUBLIC_API_PATHS: readonly RegExp[] = [
  /^\/v1\/search$/,
  /^\/v1\/coverage$/,
  /^\/v1\/governments\/[A-Za-z0-9]{1,20}$/,
  /^\/v1\/governments\/[A-Za-z0-9]{1,20}\/export$/,
];

export function isPublicApiPath(pathname: string): boolean {
  return PUBLIC_API_PATHS.some((re) => re.test(pathname));
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/v1/")) return env.ASSETS.fetch(request);
    if (request.method !== "GET" && request.method !== "HEAD") {
      return Response.json(
        { error: "Method not allowed" },
        { status: 405, headers: { Allow: "GET, HEAD" } },
      );
    }
    if (!isPublicApiPath(url.pathname))
      return Response.json({ error: "Not found" }, { status: 404 });
    try {
      return await env.API_SVC.fetch(request);
    } catch (err) {
      log.error("api call failed", {
        error: err,
        error_kind: "service_binding",
        path: url.pathname,
      });
      return Response.json(
        { error: "The directory is briefly unavailable. Try again." },
        { status: 503 },
      );
    }
  },
} satisfies ExportedHandler<Env>;
