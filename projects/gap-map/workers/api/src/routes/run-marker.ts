// The run marker (core/src/run-marker.ts): one long load, re-read or reshape at a time. Mounted
// under /admin by routes/admin.ts, so the admin key guards both routes.
import { Hono } from "hono";
import { endRunMarker, holdRunMarker, parseRunMarker } from "@gap-map/core";
import { createLogger } from "@open-data-works/logger";
import type { Env } from "../index.js";

const log = createLogger({ service: "gap-map-api" });
const runMarker = new Hono<{ Bindings: Env }>();

// POST /admin/run-marker {token, script} — takes the marker, or refreshes the caller's own.
// `held: false` names the run that has it: the caller does not start.
runMarker.post("/", async (c) => {
  const input = parseRunMarker(await c.req.json().catch(() => null));
  if ("error" in input) return c.json(input, 400);
  const answer = await holdRunMarker(c.env.GAPMAP_DB, input, new Date());
  if (!answer.held)
    log.info("run marker refused", { script: input.script, holder: answer.holder.script });
  return c.json(answer);
});

// POST /admin/run-marker/end {token, script} — the run is over.
runMarker.post("/end", async (c) => {
  const input = parseRunMarker(await c.req.json().catch(() => null));
  if ("error" in input) return c.json(input, 400);
  return c.json({ ended: await endRunMarker(c.env.GAPMAP_DB, input.token, new Date()) });
});

export default runMarker;
