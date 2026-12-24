/**
 * Built files a public card reads from R2 instead of the repository, because they name people: the
 * repository is public, and a private person's name does not go into it (.claude/rules/sources.md,
 * "Built files with names"). Git holds a pin: the R2 key, the sha256, the size and counts. A loader
 * stores the file through the research archive, which records the raw snapshot it was built from.
 *
 * A file that is missing, or is not exactly the pinned one, is never shown.
 * @module
 */
import { sha256Hex } from "./sources.js";

/** What the repository says about one stored file. Counts are for people; only these are checked. */
export interface StoredFilePin {
  r2_key: string;
  sha256: string;
  bytes: number;
}

/** What the api's health check says about a pinned file. `unreadable`: R2 did not answer in time. */
export type StoredFileState = "ok" | "missing" | "different" | "unreadable";

/**
 * Whether R2 holds the pinned file, without reading it: its size, and the sha256 the archive
 * checked when it stored it (research-archive.ts keeps it on the object).
 */
export async function storedFileState(
  bucket: Pick<R2Bucket, "head">,
  pin: StoredFilePin,
  timeoutMs = 3_000,
): Promise<StoredFileState> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
    });
    const obj = await Promise.race([bucket.head(pin.r2_key), late]);
    if (!obj) return "missing";
    const same = obj.size === pin.bytes && obj.customMetadata?.["sha256"] === pin.sha256;
    return same ? "ok" : "different";
  } catch {
    return "unreadable";
  } finally {
    clearTimeout(timer);
  }
}

/** The slice of the Cache API used: a hit saves reading R2 again in the same data centre. */
export interface FileCache {
  match(url: string): Promise<Response | undefined>;
  put(url: string, response: Response): Promise<void>;
}

export type StoredFile =
  | { ok: true; value: unknown }
  | { ok: false; reason: "missing" | "mismatch" | "unreadable" };

const CACHE_SECONDS = 86_400;
/** Not a page anyone can open: a name for the copy, which changes with the file. */
const cacheUrl = (pin: StoredFilePin): string => `https://stored-files.internal/${pin.sha256}`;

async function parsePinned(data: ArrayBuffer, pin: StoredFilePin): Promise<StoredFile> {
  if (data.byteLength !== pin.bytes || (await sha256Hex(data)) !== pin.sha256)
    return { ok: false, reason: "mismatch" };
  try {
    return { ok: true, value: JSON.parse(new TextDecoder().decode(data)) as unknown };
  } catch {
    return { ok: false, reason: "unreadable" };
  }
}

/** Reads the pinned file from the cache or R2 and checks its size and hash either way. */
export async function readStoredFile(
  bucket: Pick<R2Bucket, "get">,
  pin: StoredFilePin,
  cache?: FileCache,
): Promise<StoredFile> {
  const url = cacheUrl(pin);
  const hit = await cache?.match(url).catch(() => undefined);
  if (hit) {
    const copy = await hit.arrayBuffer().catch(() => null);
    const cached = copy && (await parsePinned(copy, pin));
    if (cached?.ok) return cached;
  }
  const obj = await bucket.get(pin.r2_key);
  if (!obj) return { ok: false, reason: "missing" };
  const data = await obj.arrayBuffer();
  const file = await parsePinned(data, pin);
  if (file.ok)
    await cache
      ?.put(
        url,
        new Response(data, { headers: { "Cache-Control": `public, max-age=${CACHE_SECONDS}` } }),
      )
      .catch(() => undefined);
  return file;
}

/**
 * Keeps a file in memory once it has been read. Until then each request does its own read: one that
 * waited on another request's read would hang with it if that visitor left. A slow or failed read is
 * reported and gives nothing, and is not tried again for `retryMs`, so a page never waits on it long.
 */
export function storedFileReader(
  pin: StoredFilePin,
  onFailure: (reason: string, error?: unknown) => void,
  { retryMs = 60_000, timeoutMs = 3_000 } = {},
): (bucket: Pick<R2Bucket, "get">, cache?: FileCache, now?: number) => Promise<unknown> {
  let kept: { value: unknown } | null = null;
  let failedAt: number | null = null;
  return async (bucket, cache, now = Date.now()) => {
    if (kept) return kept.value;
    if (failedAt !== null && now - failedAt < retryMs) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<{ ok: false; reason: "timeout" }>((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, reason: "timeout" }), timeoutMs);
    });
    try {
      const file = await Promise.race([readStoredFile(bucket, pin, cache), late]);
      if (file.ok) {
        kept = { value: file.value };
        return file.value;
      }
      onFailure(file.reason);
    } catch (error) {
      onFailure("read_failed", error);
    } finally {
      clearTimeout(timer);
    }
    failedAt = now;
    return undefined;
  };
}
