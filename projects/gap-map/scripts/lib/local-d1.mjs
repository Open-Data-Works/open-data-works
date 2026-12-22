// An in-memory SQLite database with the repo's migrations applied, behind the part of the D1 API
// core uses (prepare/bind/first/all/run, batch): core's own code can run on stored data with no
// Cloudflare and nothing to write to. Node's built-in node:sqlite, no dependency.
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const MIGRATIONS = new URL("../../migrations/", import.meta.url);

/** @returns {{ db: D1Database, sqlite: DatabaseSync }} */
export function localD1() {
  const sqlite = new DatabaseSync(":memory:");
  for (const file of readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith(".sql"))
    .sort())
    sqlite.exec(readFileSync(new URL(file, MIGRATIONS), "utf8"));
  const run = (sql, params) => {
    const results = sqlite.prepare(sql).all(...params);
    const changes = Number(sqlite.prepare("SELECT changes() c").get().c);
    return { results, success: true, meta: { changes } };
  };
  const statement = (sql, params = []) => ({
    bind: (...next) => statement(sql, next),
    first: async (column) => {
      const row = run(sql, params).results[0] ?? null;
      return row && column ? row[column] : row;
    },
    all: async () => run(sql, params),
    run: async () => run(sql, params),
  });
  const db = {
    prepare: (sql) => statement(sql),
    batch: async (list) => {
      const out = [];
      for (const s of list) out.push(await s.all());
      return out;
    },
  };
  return { db, sqlite };
}
