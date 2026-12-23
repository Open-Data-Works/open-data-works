// National files small enough to ship with the api instead of living in D1.
import type { BridgeBundle, BundledFiles } from "@gap-map/core";

// The bridge totals (~400 KB, built by scripts/load-nbi.mjs) load on first use, not at isolate start.
let bridges: Promise<BridgeBundle> | null = null;
export async function bundledFiles(): Promise<BundledFiles> {
  bridges ??= import("./data/bridges.json").then((m) => m.default as unknown as BridgeBundle);
  return { bridges: await bridges };
}
