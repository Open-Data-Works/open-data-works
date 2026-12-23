// National files small enough to ship with the api instead of living in D1.
import type { BridgeBundle, BundledFiles, GrantBundle } from "@gap-map/core";

// The bridge totals (~400 KB, built by scripts/load-nbi.mjs) load on first use, not at isolate start.
// The grant totals come from scripts/load-grants.mjs the same way.
let bridges: Promise<BridgeBundle> | null = null;
let grants: Promise<GrantBundle> | null = null;
export async function bundledFiles(): Promise<BundledFiles> {
  bridges ??= import("./data/bridges.json").then((m) => m.default as unknown as BridgeBundle);
  grants ??= import("./data/federal-grants.json").then((m) => m.default as unknown as GrantBundle);
  return { bridges: await bridges, grants: await grants };
}
