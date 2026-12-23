// Stores one downloaded file byte for byte in R2 `civic-sources` and registers it in
// source_snapshots, through the api's multipart archive (/admin/research-archive/*). The api
// re-hashes the stored object and registers it only when it is exactly this file. A file already
// stored comes back as a duplicate, so this is safe to run again.
import { open } from "node:fs/promises";
import { adminClient, adminSecret, apiBase } from "./admin.mjs";

/** Every part but the last is this size (the api's largest part). */
const PART_BYTES = 32 * 1024 * 1024;

/** @returns {Promise<{snapshotId: number, r2Key: string, duplicate: boolean}>} */
export async function archiveFile(args, path, file) {
  const admin = adminClient(args, { timeoutMs: 600_000 });
  const api = apiBase(args);
  const secret = adminSecret(args);
  const begin = await admin("POST", "/admin/research-archive/begin", file);
  if (begin.duplicate) return { snapshotId: begin.snapshotId, r2Key: begin.r2Key, duplicate: true };
  const ref = { key: begin.r2Key, upload_id: begin.uploadId };
  const fd = await open(path, "r");
  try {
    const parts = [];
    for (let offset = 0, n = 1; offset < file.bytes; offset += PART_BYTES, n++) {
      const buf = Buffer.alloc(Math.min(PART_BYTES, file.bytes - offset));
      await fd.read(buf, 0, buf.length, offset);
      const q = new URLSearchParams({ ...ref, part: String(n) });
      const res = await fetch(`${api}/admin/research-archive/part?${q}`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/octet-stream" },
        body: buf,
        signal: AbortSignal.timeout(300_000),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(`part ${n} → ${res.status} ${JSON.stringify(json)}`);
      parts.push(json);
    }
    const done = await admin("POST", "/admin/research-archive/complete", { ...ref, parts });
    return { snapshotId: done.snapshotId, r2Key: done.r2Key, duplicate: false };
  } catch (err) {
    await admin("POST", "/admin/research-archive/abort", ref).catch(() => undefined);
    throw err;
  } finally {
    await fd.close();
  }
}
