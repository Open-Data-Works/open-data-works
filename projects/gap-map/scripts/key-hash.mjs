#!/usr/bin/env node
// Prints the SHA-256 of the admin key this session would use (see lib/admin.mjs for where it is
// read from), never the key itself. The hash goes into ADMIN_KEY_SHA256 in
// workers/api/wrangler.toml, which is how a key is rotated without its value passing through a
// transcript (ops-admin skill, "Admin keys"). In a cloud session whose proxy injects the key, the
// local key is only a placeholder: use GET /v1/key-hash instead (ops-admin, "Admin keys").
//
//   node projects/gap-map/scripts/key-hash.mjs [--secret-file PATH]
import { createHash } from "node:crypto";
import { adminSecret } from "./lib/admin.mjs";

const MIN_KEY_LENGTH = 32; // workers/api/src/middleware/admin-auth.ts

const key = adminSecret(process.argv.slice(2));
if (key.length < MIN_KEY_LENGTH) {
  process.stderr.write(
    `admin key is shorter than ${MIN_KEY_LENGTH} characters; generate a longer one\n`,
  );
  process.exit(1);
}
process.stdout.write(`${createHash("sha256").update(key).digest("hex")}\n`);
