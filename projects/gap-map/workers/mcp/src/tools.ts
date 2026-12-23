export interface Env {
  OAUTH_KV: KVNamespace;
  API_SVC: Fetcher;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
}

interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

function ok(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function err(message: string): ToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

// ── Diagnostic URL fetch (runs in mcp; no api/data involved) ─────────────────
// This worker has network egress; the agent's container does not. This helper
// lets the agent inspect raw vendor-directory responses (Socrata, ArcGIS) to
// find/validate the correct endpoints. It touches no D1 or queue, so it lives
// entirely in mcp rather than as an api admin route — gated by mcp's OAuth, with
// no public surface. SSRF guards below keep it from reaching internal hosts.

// 15MB — comfortably fits a full Socrata catalog page (limit=1000 ≈ 10MB) so the
// diagnostic tool can pull and parse real pages, not just peek. The harness spills
// large tool results to a file, and a Worker has ~128MB memory, so this is safe.
const MAX_FETCH_BODY = 15_000_000;

// Blocks loopback / private / link-local / metadata / single-label hosts so an
// authenticated caller cannot pivot to internal services.
function isBlockedFetchHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!h.includes(".") && !h.includes(":")) return true; // bare label, e.g. "localhost"
  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".internal") ||
    h.endsWith(".local")
  )
    return true;
  if (h === "::1" || h.startsWith("fe80:") || h.startsWith("fc") || h.startsWith("fd")) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local + cloud metadata
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  }
  return false;
}

async function safeFetch(args: Record<string, unknown>): Promise<ToolResult> {
  const url = typeof args["url"] === "string" ? args["url"].trim() : "";
  const method = typeof args["method"] === "string" ? args["method"].toUpperCase() : "GET";
  if (!url) return err("url is required");
  if (method !== "GET" && method !== "HEAD")
    return err(`method must be GET or HEAD, got ${method}`);

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return err(`invalid url: ${url}`);
  }
  if (parsed.protocol !== "https:") return err(`only https:// is allowed (got ${parsed.protocol})`);
  if (isBlockedFetchHost(parsed.hostname))
    return err(`host not allowed (private/internal): ${parsed.hostname}`);

  const headers: Record<string, string> = {
    "User-Agent": "OpenDataWorks/1.0 (+https://opendataworks.org/contact)",
  };
  if (typeof args["headers"] === "string" && args["headers"].trim()) {
    try {
      const extra = JSON.parse(args["headers"]) as Record<string, unknown>;
      for (const [k, v] of Object.entries(extra)) headers[k] = String(v);
    } catch {
      return err("headers must be a JSON object string");
    }
  }

  try {
    // redirect: manual — a 3xx Location is surfaced, not followed, so a redirect
    // cannot bounce the request to an internal host past the guard above.
    const res = await fetch(parsed.toString(), {
      method,
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(20_000),
    });
    const respHeaders: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      respHeaders[k] = v;
    });
    const bodyText = method === "HEAD" ? "" : await res.text();
    const truncated = bodyText.length > MAX_FETCH_BODY;
    return ok({
      url: parsed.toString(),
      status: res.status,
      statusText: res.statusText,
      redirected_to: respHeaders["location"] ?? null,
      headers: respHeaders,
      body_truncated: truncated,
      body: truncated ? bodyText.slice(0, MAX_FETCH_BODY) : bodyText,
    });
  } catch (e) {
    return err(`fetch failed: ${String(e)}`);
  }
}

// ── Tool definitions ─────────────────────────────────────────────────────────

export interface ToolAnnotations {
  /** Does not modify any state — safe to call without side effects. */
  readOnlyHint?: boolean;
  /** May perform destructive updates (delete/overwrite data). */
  destructiveHint?: boolean;
  /** Repeated calls with same args produce same result. */
  idempotentHint?: boolean;
  /** Interacts with external systems beyond this server. */
  openWorldHint?: boolean;
}

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<
      string,
      { type: string; description: string; enum?: string[]; items?: { type: string } }
    >;
    required?: string[];
  };
  annotations?: ToolAnnotations;
  handler(args: Record<string, unknown>, env: Env): Promise<ToolResult>;
}

export const TOOLS: ToolDef[] = [
  {
    name: "gapmap_fetch_url",
    description:
      "Diagnostic: fetch an arbitrary HTTPS URL from the mcp worker (which has network egress the agent container lacks) and return status, headers, and body. GET/HEAD only, https only; private/internal hosts blocked; redirects surfaced not followed; body capped at 15MB. Use to find and validate vendor-directory endpoints (Socrata catalog, ArcGIS Hub search) and inspect raw API responses before wiring them into discovery.",
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputSchema: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description:
            "Full https:// URL, e.g. https://api.us.socrata.com/api/catalog/v1/domains?limit=5",
        },
        method: { type: "string", description: "HTTP method (default GET)", enum: ["GET", "HEAD"] },
        headers: {
          type: "string",
          description:
            'Optional request headers as a JSON object string, e.g. \'{"X-App-Token":"..."}\'',
        },
      },
      required: ["url"],
    },
    handler: (args) => safeFetch(args),
  },
];

export const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]));
