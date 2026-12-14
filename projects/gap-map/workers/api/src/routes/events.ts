import { Hono } from "hono";
import { createLogger } from "@open-data-works/logger";
import {
  EVENTS_BODY_MAX_BYTES,
  EVENTS_DAILY_CAP,
  parseEventBatch,
  recordSiteEvents,
  siteEventsOnDay,
} from "@gap-map/core";
import type { Env } from "../index.js";
import { publicLimit } from "../middleware/public-limit.js";

const log = createLogger({ service: "gap-map-api" });

/** The site's analytics beacon posts here (core/src/site-events.ts; the Privacy page says what). */
export const EVENTS_PER_MINUTE = 30;
/** The daily-cap count is re-read at most this often per isolate. */
export const CAP_CHECK_MS = 60_000;

let cap: { at: number; day: string; count: number } | null = null;
export function resetEventsCap(): void {
  cap = null;
}

/** The body as text, or null once it passes `max` bytes (reading stops there, so a chunked body cannot fill memory). */
export async function readCapped(
  body: ReadableStream<Uint8Array> | null,
  max: number,
): Promise<string | null> {
  if (!body) return "";
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const ch of chunks) {
    all.set(ch, at);
    at += ch.byteLength;
  }
  return new TextDecoder().decode(all);
}

const eventsRoute = new Hono<{ Bindings: Env }>();

/**
 * POST /v1/events: JSON `{ tab, device, events: [...] }`, at most 4 KiB, 30 requests a minute per
 * client. Nothing in the response says what was stored; 204 on success. Bad bodies are 400, big
 * ones 413, and past the day's cap events are dropped with a 204 and one warning per check (the
 * beacon must never retry-storm). Errors in storing are logged and answered 500 (the page ignores
 * them, but they are not swallowed here).
 */
eventsRoute.post("/", publicLimit("events", EVENTS_PER_MINUTE, "EVENTS_LIMITER"), async (c) => {
  const declared = Number(c.req.header("content-length") ?? "0");
  if (declared > EVENTS_BODY_MAX_BYTES) return c.json({ error: "Too large." }, 413);
  const text = await readCapped(c.req.raw.body, EVENTS_BODY_MAX_BYTES);
  if (text === null) return c.json({ error: "Too large." }, 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return c.json({ error: "Expected JSON." }, 400);
  }
  const parsed = parseEventBatch(body);
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);

  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  if (!cap || cap.day !== day || now.getTime() - cap.at > CAP_CHECK_MS) {
    cap = { at: now.getTime(), day, count: await siteEventsOnDay(c.env.GAPMAP_DB, day) };
  }
  if (cap.count >= EVENTS_DAILY_CAP) {
    log.warn("site events dropped: daily cap reached", {
      error_kind: "events_cap",
      count: cap.count,
    });
    return c.body(null, 204);
  }
  const stored = await recordSiteEvents(c.env.GAPMAP_DB, parsed.batch, now);
  cap.count += stored;
  if (parsed.batch.rejected > 0) {
    log.info("site events: some events rejected", { count: parsed.batch.rejected });
  }
  return c.body(null, 204);
});

export default eventsRoute;
