// Zip packaging for the nightly public files. Own entry point (@gap-map/core/nightly-pack): it
// pulls in fflate, which the Workers do not need.
import { unzipSync, zipSync } from "fflate";
import {
  nightlyVersionText,
  type NightlyFormat,
  type NightlyPackId,
} from "./nightly-fingerprint.js";

/** 1980-01-01 00:00 UTC, the zip format's epoch: a fixed stamp keeps a zip byte-identical per input. */
const ZIP_EPOCH = Date.UTC(1980, 0, 1);

export interface PackMember {
  name: string;
  data: Uint8Array;
}

/**
 * One deterministic zip: members in the order given then VERSION.txt, fixed timestamps, so the
 * same data and build date always give the same bytes. CSV is deflated; Parquet is already
 * compressed and is stored.
 */
export function packZip(
  buildDate: string,
  pack: NightlyPackId,
  format: NightlyFormat,
  members: readonly PackMember[],
): Uint8Array {
  if (members.length === 0) throw new Error(`${pack} ${format}: no members to pack`);
  const seen = new Set<string>();
  const tree: Record<string, [Uint8Array, { level: 0 | 6; mtime: number }]> = {};
  const level: 0 | 6 = format === "csv" ? 6 : 0;
  for (const m of [
    ...members,
    {
      name: "VERSION.txt",
      data: new TextEncoder().encode(nightlyVersionText(buildDate, pack, format)),
    },
  ]) {
    if (seen.has(m.name)) throw new Error(`${pack} ${format}: duplicate member ${m.name}`);
    if (!/^[A-Za-z0-9._-]+$/.test(m.name)) throw new Error(`bad member name ${m.name}`);
    seen.add(m.name);
    tree[m.name] = [m.data, { level, mtime: ZIP_EPOCH }];
  }
  return zipSync(tree);
}

/** The members of a published zip, by name. Throws when it does not open. */
export const openZip = (zip: Uint8Array): Record<string, Uint8Array> => unzipSync(zip);
