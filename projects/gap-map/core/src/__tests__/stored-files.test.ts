import { describe, expect, it, vi } from "vitest";
import { sha256Hex } from "../sources.js";
import {
  type FileCache,
  readStoredFile,
  storedFileReader,
  storedFileState,
} from "../stored-files.js";

const bytes = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
const pinOf = async (s: string) => ({
  r2_key: "sources/x/2026-12-23/f.json",
  sha256: await sha256Hex(bytes(s)),
  bytes: s.length,
});
function bucketOf(content: string | null) {
  const get = vi.fn(() =>
    Promise.resolve(
      content === null ? null : { arrayBuffer: () => Promise.resolve(bytes(content)) },
    ),
  );
  return { get, bucket: { get } as unknown as R2Bucket };
}
function cacheOf() {
  const kept = new Map<string, Response>();
  const cache: FileCache = {
    match: (url) => Promise.resolve(kept.get(url)?.clone()),
    put: (url, r) => Promise.resolve(void kept.set(url, r)),
  };
  return { kept, cache };
}
const FILE = '{"a":1}';

describe("readStoredFile", () => {
  it("reads the pinned file, and next time from the cache", async () => {
    const { get, bucket } = bucketOf(FILE);
    const { cache } = cacheOf();
    const pin = await pinOf(FILE);
    expect(await readStoredFile(bucket, pin, cache)).toEqual({ ok: true, value: { a: 1 } });
    expect(await readStoredFile(bucket, pin, cache)).toEqual({ ok: true, value: { a: 1 } });
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("refuses a missing file, another file of the same size, and one that is not JSON", async () => {
    const pin = await pinOf(FILE);
    const read = (c: string | null, p = pin) => readStoredFile(bucketOf(c).bucket, p);
    expect(await read(null)).toEqual({ ok: false, reason: "missing" });
    expect(await read('{"a":2}')).toEqual({ ok: false, reason: "mismatch" });
    expect(await read("{", await pinOf("{"))).toEqual({ ok: false, reason: "unreadable" });
  });

  it("does not trust the cache: a wrong copy is replaced from R2, a refused file is not kept", async () => {
    const pin = await pinOf(FILE);
    const { kept, cache } = cacheOf();
    kept.set(`https://stored-files.internal/${pin.sha256}`, new Response('{"a":9}'));
    expect(await readStoredFile(bucketOf(FILE).bucket, pin, cache)).toMatchObject({ ok: true });
    kept.clear();
    const torn = { arrayBuffer: () => Promise.reject(new Error("cut off")) } as Response;
    const broken: FileCache = { match: () => Promise.resolve(torn), put: () => Promise.resolve() };
    expect(await readStoredFile(bucketOf(FILE).bucket, pin, broken)).toMatchObject({ ok: true });
    await readStoredFile(bucketOf('{"a":2}').bucket, pin, cache);
    expect(kept.size).toBe(0);
  });

  it("works when the cache fails", async () => {
    const down = () => Promise.reject(new Error("cache down"));
    const cache: FileCache = { match: down, put: down };
    const file = await readStoredFile(bucketOf(FILE).bucket, await pinOf(FILE), cache);
    expect(file.ok).toBe(true);
  });
});

describe("storedFileReader", () => {
  it("keeps a file it read", async () => {
    const { get, bucket } = bucketOf(FILE);
    const read = storedFileReader(await pinOf(FILE), () => undefined);
    expect(await read(bucket)).toEqual({ a: 1 });
    await read(bucket, undefined, Date.now() + 1e9);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("gives nothing for a missing file or a failing bucket, says so once, and asks again later", async () => {
    const failed: string[] = [];
    const read = storedFileReader(await pinOf(FILE), (reason) => failed.push(reason), {
      retryMs: 1000,
    });
    const none = bucketOf(null);
    expect(await read(none.bucket, undefined, 0)).toBeUndefined();
    expect(await read(none.bucket, undefined, 999)).toBeUndefined();
    expect(none.get).toHaveBeenCalledTimes(1);
    const down = { get: () => Promise.reject(new Error("R2 down")) } as unknown as R2Bucket;
    expect(await read(down, undefined, 1000)).toBeUndefined();
    expect(failed).toEqual(["missing", "read_failed"]);
    expect(await read(bucketOf(FILE).bucket, undefined, 2000)).toEqual({ a: 1 });
  });

  it("does not make a page wait on a read that never ends, its own or another visitor's", async () => {
    const failed: string[] = [];
    const read = storedFileReader(await pinOf(FILE), (r) => failed.push(r), { timeoutMs: 50 });
    const stuck = { get: () => new Promise(() => undefined) } as unknown as R2Bucket;
    const first = read(stuck);
    expect(await read(bucketOf(FILE).bucket)).toEqual({ a: 1 });
    expect(await first).toBeUndefined();
    expect(failed).toEqual(["timeout"]);
    expect(await read(stuck)).toEqual({ a: 1 });
  });
});

describe("storedFileState", () => {
  it("compares size and the sha256 kept at storing, without reading the file", async () => {
    const pin = await pinOf(FILE);
    const state = (head: unknown) =>
      storedFileState({ head: () => head } as unknown as R2Bucket, pin);
    const customMetadata = { sha256: pin.sha256 };
    expect(await state(Promise.resolve({ size: pin.bytes, customMetadata }))).toBe("ok");
    expect(await state(Promise.resolve(null))).toBe("missing");
    expect(await state(Promise.resolve({ size: 1, customMetadata }))).toBe("different");
    expect(await state(Promise.resolve({ size: pin.bytes }))).toBe("different");
    expect(await state(Promise.reject(new Error("R2 down")))).toBe("unreadable");
    const stuck = { head: () => new Promise(() => undefined) } as unknown as R2Bucket;
    expect(await storedFileState(stuck, pin, 20)).toBe("unreadable");
  });
});
