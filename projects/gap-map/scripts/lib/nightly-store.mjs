// Where the nightly files live: R2 bucket civic-exports through wrangler (production), or a local
// folder (--store-dir: tests and dry runs). Same three calls either way.
//
// wrangler 4 writes to a simulated local R2 unless told --remote, and the "upload" silently goes
// nowhere (the D1 backup did that for months, see gap-map-backup.yml): every wrangler call here
// passes --remote.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// Only a missing OBJECT counts as absent: a missing bucket or account must stay an error.
const NOT_FOUND = /specified key does not exist|NoSuchKey/i;

/** A key is a relative path of safe segments: never absolute, never `..`. */
export function checkKey(key) {
  if (!/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(key) || key.split("/").includes(".."))
    throw new Error(`bad store key ${JSON.stringify(key)}`);
}

export function localStore(dir) {
  const at = (key) => {
    checkKey(key);
    return join(dir, key);
  };
  return {
    describe: `folder ${dir}`,
    async get(key) {
      const p = at(key);
      return existsSync(p) ? readFileSync(p) : null;
    },
    async put(key, buf) {
      const p = at(key);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, buf);
    },
    async delete(key) {
      const p = at(key);
      if (existsSync(p)) unlinkSync(p);
    },
  };
}

function wrangler(args) {
  const r = spawnSync("pnpm", ["exec", "wrangler", ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

export function r2Store(bucket) {
  if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(bucket)) throw new Error(`bad bucket name ${bucket}`);
  const tmp = mkdtempSync(join(tmpdir(), "odw-r2-"));
  const target = (key) => {
    checkKey(key);
    return `${bucket}/${key}`;
  };
  return {
    describe: `R2 bucket ${bucket}`,
    async get(key) {
      const file = join(tmp, "get.bin");
      const r = wrangler(["r2", "object", "get", target(key), "--file", file, "--remote"]);
      if (r.status === 0) {
        const buf = readFileSync(file);
        rmSync(file);
        return buf;
      }
      if (NOT_FOUND.test(r.out)) return null;
      throw new Error(`r2 get ${key} failed (${r.status}): ${r.out.slice(-500)}`);
    },
    async put(key, buf, contentType = "application/octet-stream") {
      const file = join(tmp, "put.bin");
      writeFileSync(file, buf);
      const r = wrangler([
        "r2",
        "object",
        "put",
        target(key),
        "--file",
        file,
        "--content-type",
        contentType,
        "--remote",
      ]);
      rmSync(file);
      // wrangler refuses over 300 MiB; the zips are far below it, and a failure here must be loud.
      if (r.status !== 0)
        throw new Error(`r2 put ${key} failed (${r.status}): ${r.out.slice(-500)}`);
    },
    async delete(key) {
      const r = wrangler(["r2", "object", "delete", target(key), "--remote"]);
      if (r.status !== 0 && !NOT_FOUND.test(r.out))
        throw new Error(`r2 delete ${key} failed (${r.status}): ${r.out.slice(-500)}`);
    },
  };
}
