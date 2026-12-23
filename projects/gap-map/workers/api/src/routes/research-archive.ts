// Research archive (core/src/research-archive.ts): raw files a research pass fetched, stored in
// R2 civic-sources and registered in source_snapshots. Mounted under /admin by routes/admin.ts, so
// the admin key guards every route. Files run to ~200 MB, so each one is a multipart upload:
//   POST /admin/research-archive/begin     {topic (or source), source_url, filename, sha256,
//                                           bytes, fetched_at, content_type}
//        A file we built from a raw one (epa_npdes_built) also gives built_from, build.
//        topic is one of core's RESEARCH_TOPICS (datacenter, tax_incentives, ...); each stores
//        under its own source, sources/<source>/<fetch date>/<filename>.
//   PUT  /admin/research-archive/part?key=&upload_id=&part=N   (body: the part's bytes)
//   POST /admin/research-archive/complete  {key, upload_id, parts: [{partNumber, etag}]}
//   POST /admin/research-archive/abort     {key, upload_id}
// scripts/research-snapshots.mjs --topic <topic> drives it.
import { Hono } from "hono";
import {
  ArchiveUploadError,
  abortArchiveUpload,
  beginArchiveUpload,
  completeArchiveUpload,
  parseArchiveBegin,
  parseArchiveParts,
  parseArchiveRef,
  uploadArchivePart,
} from "@gap-map/core";
import { createLogger } from "@open-data-works/logger";
import type { Context } from "hono";
import type { Env } from "../index.js";

const log = createLogger({ service: "gap-map-api" });
const archive = new Hono<{ Bindings: Env }>();

async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = await req.json();
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function refused(c: Context<{ Bindings: Env }>, err: unknown) {
  if (err instanceof ArchiveUploadError) return c.json({ error: err.message }, err.status);
  throw err;
}

archive.post("/begin", async (c) => {
  try {
    const input = parseArchiveBegin(await readJson(c.req.raw));
    const r = await beginArchiveUpload(c.env.GAPMAP_DB, c.env.SOURCES, input);
    log.info("archive begin", { source: input.source, r2_key: r.r2Key, duplicate: r.duplicate });
    return c.json(r);
  } catch (err) {
    return refused(c, err);
  }
});

archive.put("/part", async (c) => {
  try {
    const ref = parseArchiveRef(c.req.query("key"), c.req.query("upload_id"));
    const part = await uploadArchivePart(
      c.env.SOURCES,
      ref,
      Number(c.req.query("part")),
      await c.req.arrayBuffer(),
    );
    return c.json(part);
  } catch (err) {
    return refused(c, err);
  }
});

archive.post("/complete", async (c) => {
  const body = await readJson(c.req.raw);
  try {
    const ref = parseArchiveRef(body["key"], body["upload_id"]);
    const r = await completeArchiveUpload(
      c.env.GAPMAP_DB,
      c.env.SOURCES,
      ref,
      parseArchiveParts(body["parts"]),
    );
    log.info("archive stored", { r2_key: r.r2Key, snapshot_id: r.snapshotId, bytes: r.bytes });
    return c.json(r);
  } catch (err) {
    if (err instanceof ArchiveUploadError && err.status === 422) {
      log.warn("archive refused", { r2_key: body["key"], error: err, error_kind: "integrity" });
    }
    return refused(c, err);
  }
});

archive.post("/abort", async (c) => {
  try {
    const body = await readJson(c.req.raw);
    await abortArchiveUpload(c.env.SOURCES, parseArchiveRef(body["key"], body["upload_id"]));
    return c.json({ ok: true });
  } catch (err) {
    return refused(c, err);
  }
});

export default archive;
