import type { MiddlewareHandler } from "hono";
import type { Env } from "../index.js";
import { createLogger } from "@open-data-works/logger";

const log = createLogger({ service: "gap-map-api" });

/** Shortest key accepted by hash: a listed hash must not be guessable by brute force. */
export const MIN_KEY_LENGTH = 32;

/** Lower-case hex SHA-256 of a string. */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The bearer token in an Authorization header, or null when there is none (missing header, another
 * scheme, or an empty token). Shared by adminAuth and GET /v1/key-hash so a hash the route
 * reports is the hash the auth check compares.
 */
export function bearerToken(header: string | undefined): string | null {
  const auth = header ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  return token === "" ? null : token;
}

/** The SHA-256 hashes listed in ADMIN_KEY_SHA256 (comma-separated, wrangler.toml [vars]). */
export function keyHashes(env: Pick<Env, "ADMIN_KEY_SHA256">): string[] {
  return (env.ADMIN_KEY_SHA256 ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter((h) => /^[0-9a-f]{64}$/.test(h));
}

/**
 * Bearer-token guard shared by every /admin/* sub-app (routes/admin.ts and
 * the smaller admin route modules mounted beside it).
 *
 * A key is accepted only when its SHA-256 is listed in ADMIN_KEY_SHA256 (a plain var: a hash of a
 * long random key is safe to commit). Hashes let a key be rotated without its value ever passing
 * through a transcript: the operator stores the key as a network secret of the agent environment,
 * a session reads only its hash (GET /v1/key-hash, through the proxy), and a PR lists it.
 * The legacy ADMIN_SECRET worker secret is no longer read (it leaked on 2026-10-09; see
 * docs/decisions.md). If no hash is listed (first deploy), auth is disabled — the worker must
 * still be usable before keys exist (.claude/rules/deploy-and-provision.md). Except once the trust
 * pages are public (TRUST_PAGES = "public", routes/trust.ts TRUST_PAGES_PUBLIC): admin routes read
 * raw stored bytes that can name private individuals, so with no key they are closed (404).
 */
export const adminAuth: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  const hashes = keyHashes(c.env);
  if (hashes.length === 0) {
    return c.env.TRUST_PAGES === "public" ? c.json({ error: "Not found" }, 404) : next();
  }
  const auth = c.req.header("Authorization") ?? "";
  const token = bearerToken(auth);
  const ok =
    token !== null && token.length >= MIN_KEY_LENGTH && hashes.includes(await sha256Hex(token));
  if (!ok) {
    log.warn("admin auth failed", {
      path: c.req.path,
      method: c.req.method,
      has_auth_header: auth !== "",
      token_length: token?.length ?? -1,
      key_hashes: hashes.length,
    });
    return c.json({ error: "Unauthorized" }, 401);
  }
  return next();
};
