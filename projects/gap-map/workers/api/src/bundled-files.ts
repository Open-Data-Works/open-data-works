// National files that need no D1 table. Two ship with the api. The sewage plants name private permit
// holders, so that file stays out of the public repository: it is read from R2 against the sha256 in
// data/wastewater-file.json (.claude/rules/sources.md, "Built files with names").
import { storedFileReader } from "@gap-map/core";
import type {
  BridgeBundle,
  BundledFiles,
  FileCache,
  GrantBundle,
  WastewaterBundle,
} from "@gap-map/core";
import { createLogger } from "@open-data-works/logger";
import type { Env } from "./index.js";
import wastewaterPin from "./data/wastewater-file.json";

const log = createLogger({ service: "gap-map-api" });

// The bridge totals (~400 KB, built by scripts/load-nbi.mjs) load on first use, not at isolate start.
// The grant totals come from scripts/load-grants.mjs the same way.
let bridges: Promise<BridgeBundle> | null = null;
let grants: Promise<GrantBundle> | null = null;
const wastewater = storedFileReader(wastewaterPin, (reason, error) =>
  log.warn("stored file not shown", {
    r2_key: wastewaterPin.r2_key,
    reason,
    error,
    error_kind: "stored_file",
  }),
);

/** The Workers cache; Node (tests) has none. */
const edgeCache = (): FileCache | undefined =>
  (globalThis as { caches?: { default?: FileCache } }).caches?.default;

export async function bundledFiles(env: Pick<Env, "SOURCES">): Promise<BundledFiles> {
  bridges ??= import("./data/bridges.json").then((m) => m.default as unknown as BridgeBundle);
  grants ??= import("./data/federal-grants.json").then((m) => m.default as unknown as GrantBundle);
  const plants = (await wastewater(env.SOURCES, edgeCache())) as WastewaterBundle | undefined;
  return {
    bridges: await bridges,
    grants: await grants,
    ...(plants ? { wastewater: plants } : {}),
  };
}
