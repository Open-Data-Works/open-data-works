// National files that need no D1 table. Three ship with the api. The sewage plants name private permit
// holders, so that file stays out of the public repository: it is read from R2 against the sha256 in
// data/wastewater-file.json (.claude/rules/sources.md, "Built files with names").
import { maskPermits, recordKeysTakenDown, storedFileReader, storedFileState } from "@gap-map/core";
import type {
  BridgeBundle,
  CaliforniaReturnsBundle,
  CensusPensionBundle,
  BundledFiles,
  FileCache,
  GrantBundle,
  ElectricBundle,
  TransitBundle,
  HudBundle,
  LibraryBundle,
  PensionBundle,
  PropertyTaxBundle,
  TurnoutBundle,
  StoredFilePin,
  StoredFileState,
  WastewaterBundle,
} from "@gap-map/core";
import { createLogger } from "@open-data-works/logger";
import type { Env } from "./index.js";
import wastewaterPin from "./data/wastewater-file.json";

const log = createLogger({ service: "gap-map-api" });

/** Every pinned file the api reads from R2, by the name in data/<name>-file.json. */
export const STORED_FILES: Readonly<Record<string, StoredFilePin>> = { wastewater: wastewaterPin };

/** Whether each is in R2 as pinned: /health and the daily report say so. Names only, never a key. */
export const storedFileStates = async (
  env: Pick<Env, "SOURCES">,
): Promise<Record<string, StoredFileState>> =>
  Object.fromEntries(
    await Promise.all(
      Object.entries(STORED_FILES).map(
        async ([name, pin]) => [name, await storedFileState(env.SOURCES, pin)] as const,
      ),
    ),
  );

// The bridge totals (~400 KB, built by scripts/load-nbi.mjs) load on first use, not at isolate start.
// The grant totals (scripts/load-grants.mjs), turnout (scripts/load-turnout.mjs) and the
// libraries (scripts/load-libraries.mjs) do the same.
let bridges: Promise<BridgeBundle> | null = null;
let grants: Promise<GrantBundle> | null = null;
let turnout: Promise<TurnoutBundle> | null = null;
let libraries: Promise<LibraryBundle> | null = null;
let electric: Promise<ElectricBundle> | null = null; // scripts/load-electric.mjs
let transit: Promise<TransitBundle> | null = null; // scripts/load-transit.mjs
let property_tax: Promise<PropertyTaxBundle> | null = null; // scripts/load-state-files.mjs
let pensions: Promise<PensionBundle> | null = null; // the same script
let census_pensions: Promise<CensusPensionBundle> | null = null; // scripts/load-census-pensions.mjs
let california_returns: Promise<CaliforniaReturnsBundle> | null = null; // load-california-returns.mjs
let hud: Promise<HudBundle> | null = null; // scripts/load-hud.mjs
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

/** The sewage plants file as stored: for the takedown route only, which looks a permit up in it. */
export const storedPlants = async (
  env: Pick<Env, "SOURCES">,
): Promise<WastewaterBundle | undefined> =>
  (await wastewater(env.SOURCES, edgeCache())) as WastewaterBundle | undefined;

let masked: { from: WastewaterBundle; list: string; to: WastewaterBundle } | null = null;

/**
 * The file as the public may see it: names removed on request are masked (core/src/takedowns.ts).
 * When that list cannot be read there is no card, so a removed name never shows by accident.
 */
async function publicPlants(
  env: Pick<Env, "SOURCES" | "GAPMAP_DB">,
): Promise<WastewaterBundle | undefined> {
  const from = await storedPlants(env);
  if (!from) return undefined;
  try {
    const permits = await recordKeysTakenDown(env.GAPMAP_DB, "permit");
    const list = [...permits].sort().join();
    // Kept until the list or the file changes: masking walks the whole file.
    if (masked?.from !== from || masked.list !== list)
      masked = { from, list, to: maskPermits(from, permits) };
    return masked.to;
  } catch (error) {
    log.error("sewage plants not shown: the removed names could not be read", {
      error,
      error_kind: "takedown_read",
    });
    return undefined;
  }
}

export async function bundledFiles(env: Pick<Env, "SOURCES" | "GAPMAP_DB">): Promise<BundledFiles> {
  bridges ??= import("./data/bridges.json").then((m) => m.default as unknown as BridgeBundle);
  grants ??= import("./data/federal-grants.json").then((m) => m.default as unknown as GrantBundle);
  turnout ??= import("./data/voter-turnout.json").then(
    (m) => m.default as unknown as TurnoutBundle,
  );
  libraries ??= import("./data/libraries.json").then((m) => m.default as unknown as LibraryBundle);
  hud ??= import("./data/hud-allocations.json").then((m) => m.default as unknown as HudBundle);
  electric ??= import("./data/city-electric.json").then(
    (m) => m.default as unknown as ElectricBundle,
  );
  transit ??= import("./data/city-transit.json").then((m) => m.default as unknown as TransitBundle);
  property_tax ??= import("./data/property-tax.json").then(
    (m) => m.default as unknown as PropertyTaxBundle,
  );
  pensions ??= import("./data/pensions.json").then((m) => m.default as unknown as PensionBundle);
  census_pensions ??= import("./data/census-pensions.json").then(
    (m) => m.default as unknown as CensusPensionBundle,
  );
  california_returns ??= import("./data/california-returns.json").then(
    (m) => m.default as unknown as CaliforniaReturnsBundle,
  );
  const plants = await publicPlants(env);
  return {
    bridges: await bridges,
    grants: await grants,
    turnout: await turnout,
    libraries: await libraries,
    hud: await hud,
    electric: await electric,
    transit: await transit,
    property_tax: await property_tax,
    pensions: await pensions,
    census_pensions: await census_pensions,
    california_returns: await california_returns,
    ...(plants ? { wastewater: plants } : {}),
  };
}
