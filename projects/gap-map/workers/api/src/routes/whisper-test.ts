import { Hono } from "hono";
import {
  WhisperTestError,
  parseWhisperTestRequest,
  runWhisperTest,
  runWhisperTestBytes,
  WHISPER_TEST_BUDGET_USD,
} from "@gap-map/core";
import { createLogger } from "@open-data-works/logger";
import type { Env } from "../index.js";

const log = createLogger({ service: "gap-map-api" });

/**
 * POST /admin/whisper-test (JSON { audio_url, byte_start?, byte_end, duration_seconds } or an audio/* body with ?duration_seconds=N): transcribe one
 * slice of public research audio with Workers AI Whisper and return the text with its estimated
 * cost. The caller adds the costs up and stops before budget_usd (the route keeps no state).
 */
const route = new Hono<{ Bindings: Env }>();

route.post("/", async (c) => {
  if (!c.env.AI) return c.json({ error: "Workers AI binding not configured" }, 503);
  try {
    // Upload mode: the body is the audio itself (Content-Type audio/*), ?duration_seconds=N.
    // URL mode: a JSON body naming an allowed host and a byte range.
    const result = (c.req.header("Content-Type") ?? "").startsWith("audio/")
      ? await runWhisperTestBytes(
          c.env.AI,
          new Uint8Array(await c.req.arrayBuffer()),
          Number(c.req.query("duration_seconds")),
        )
      : await runWhisperTest(
          c.env.AI,
          parseWhisperTestRequest(await c.req.json().catch(() => null)),
        );
    log.info("whisper test slice", {
      count: 1,
      bytes: result.bytes,
      durationMs: Math.round(result.duration_seconds * 1000),
    });
    return c.json({ ...result, budget_usd: WHISPER_TEST_BUDGET_USD });
  } catch (err) {
    if (err instanceof WhisperTestError) return c.json({ error: err.message }, err.status);
    throw err;
  }
});

export default route;
