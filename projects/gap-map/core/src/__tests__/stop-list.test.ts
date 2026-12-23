// scripts/lib/stop-list.mjs: hosts that refused us, shared by commands for a day.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

type Stops = Record<string, { status: number; url: string; at: string }>;
interface Lib {
  readStops: (file: string, now?: number) => Stops;
  saveStops: (stops: Stops, file: string, now?: number) => void;
}
const lib = import(
  pathToFileURL(resolve(__dirname, "../../../scripts/lib/stop-list.mjs")).href
) as Promise<Lib>;
const NOW = Date.parse("2026-12-23T12:00:00Z");
const stop = (at: string) => ({ status: 403, url: "https://a.gov/", at });
const file = () => join(mkdtempSync(join(tmpdir(), "stops-")), "stops.json");

describe("stop list", () => {
  it("adds to what another command wrote, and forgets a refusal after a day", async () => {
    const { readStops, saveStops } = await lib;
    const f = file();
    saveStops({ "a.gov": stop("2026-12-23T11:00:00Z") }, f, NOW);
    saveStops({ "b.gov": stop("2026-12-23T12:00:00Z") }, f, NOW);
    expect(Object.keys(readStops(f, NOW)).sort()).toEqual(["a.gov", "b.gov"]);
    const nextDay = Date.parse("2026-12-24T11:30:00Z");
    expect(Object.keys(readStops(f, nextDay))).toEqual(["b.gov"]);
  });

  it("is empty without a file, and refuses to start on one it cannot read", async () => {
    const { readStops } = await lib;
    const f = file();
    expect(readStops(f)).toEqual({});
    writeFileSync(f, "{broken");
    expect(() => readStops(f)).toThrow(/cannot be read/);
  });
});
