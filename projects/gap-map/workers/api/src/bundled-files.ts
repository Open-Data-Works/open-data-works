// National files small enough to ship with the api instead of living in D1.
import type {
  BridgeBundle,
  BundledFiles,
  GrantBundle,
  PensionBundle,
  PropertyTaxBundle,
} from "@gap-map/core";

// The bridge totals (~400 KB, built by scripts/load-nbi.mjs) load on first use, not at isolate start.
// The grant totals come from scripts/load-grants.mjs the same way.
let bridges: Promise<BridgeBundle> | null = null;
let grants: Promise<GrantBundle> | null = null;
export async function bundledFiles(): Promise<BundledFiles> {
  bridges ??= import("./data/bridges.json").then((m) => m.default as unknown as BridgeBundle);
  grants ??= import("./data/federal-grants.json").then((m) => m.default as unknown as GrantBundle);
  return { bridges: await bridges, grants: await grants };
}

// Files of draft cards (NUMBER_DRAFTS), empty in git: scripts/load-state-files.mjs fills them once
// the cards may be public. Each variable is named as its key in BundledFiles: the check run with
// --local reads the names from this file (scripts/lib/local-numbers.mjs). Only GET /admin/numbers-check asks for these; a public route never does.
let property_tax: Promise<PropertyTaxBundle> | null = null;
let pensions: Promise<PensionBundle> | null = null;
export async function bundledFilesWithDrafts(): Promise<BundledFiles> {
  property_tax ??= import("./data/property-tax.json").then(
    (m) => m.default as unknown as PropertyTaxBundle,
  );
  pensions ??= import("./data/pensions.json").then((m) => m.default as unknown as PensionBundle);
  return {
    ...(await bundledFiles()),
    property_tax: await property_tax,
    pensions: await pensions,
  };
}
