#!/usr/bin/env node
// Replaces the database_id sentinel in a wrangler.toml with the real id of the D1 database
// named by its database_name, looked up with the deploy token. Keeps real ids out of git and
// out of repository settings. Fails (exit 1) when the database does not exist.
// Usage: node .github/scripts/resolve-d1-id.mjs <path/to/wrangler.toml>
import { readFileSync, writeFileSync } from "node:fs";

const SENTINEL = "D1_ID_RESOLVED_IN_CI";
const file = process.argv[2];
const token = process.env.CLOUDFLARE_API_TOKEN;
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!file || !token || !account) {
  console.error(
    "usage: resolve-d1-id.mjs <wrangler.toml> (needs CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID)",
  );
  process.exit(1);
}

const toml = readFileSync(file, "utf8");
const name = /database_name\s*=\s*"([^"]+)"/.exec(toml)?.[1];
if (!name) {
  console.error(`no database_name in ${file}`);
  process.exit(1);
}

const res = await fetch(
  `https://api.cloudflare.com/client/v4/accounts/${account}/d1/database?name=${encodeURIComponent(name)}`,
  { headers: { Authorization: `Bearer ${token}` } },
);
const body = await res.json();
const db = (body.result ?? []).find((d) => d.name === name);
if (!res.ok || !db) {
  console.error(`D1 database "${name}" not found (HTTP ${res.status})`);
  process.exit(1);
}

writeFileSync(file, toml.replaceAll(SENTINEL, db.uuid));
console.log(`resolved D1 "${name}" for ${file}`);
