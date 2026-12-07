// GET /v1/key-hash — the SHA-256 of the bearer key the caller presents, so an admin key can be
// enrolled in ADMIN_KEY_SHA256 without its value passing through a transcript: the session's
// egress proxy injects the key as `Authorization: Bearer <key>` (a network secret for the api
// host) and the session sees only the hash (ops-admin skill, "Admin keys").
//
// Unauthenticated on purpose: it returns only a hash of what the caller already holds. It never
// echoes, logs or stores the token, nor its hash.
import { Hono } from "hono";
import { createLogger } from "@open-data-works/logger";
import type { Env } from "../index.js";
import { bearerToken, MIN_KEY_LENGTH, sha256Hex } from "../middleware/admin-auth.js";

const log = createLogger({ service: "gap-map-api" });
const keyHash = new Hono<{ Bindings: Env }>();

keyHash.get("/", async (c) => {
  const token = bearerToken(c.req.header("Authorization"));
  log.info("key-hash requested", { has_token: token !== null });
  c.header("Cache-Control", "no-store");
  if (token === null) {
    return c.json({ error: "send the key as Authorization: Bearer <key>" }, 400);
  }
  // length_ok: adminAuth refuses a hashed key shorter than MIN_KEY_LENGTH, so enrolling it would not work.
  return c.json({ sha256: await sha256Hex(token), length_ok: token.length >= MIN_KEY_LENGTH });
});

export default keyHash;
