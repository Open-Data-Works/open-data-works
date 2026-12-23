// scripts/lib/stop-list.mjs: hosts that refused us, shared by commands for a day.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

interface Stop {
  status: number;
  url: string;
  at: string;
}
interface List {
  get: (service: string) => Stop | null;
  add: (service: string, stop: Stop) => void;
  summary: () => string;
}
interface Lib {
  stopList: (dir: string, clock?: () => number) => List;
  serviceOf: (host: string) => string;
}
const lib = import(
  pathToFileURL(resolve(__dirname, "../../../scripts/lib/stop-list.mjs")).href
) as Promise<Lib>;
const at = "2026-12-23T11:00:00Z";
const clock = (iso: string) => () => Date.parse(iso);
const folder = () => join(mkdtempSync(join(tmpdir(), "stops-")), "stops");

describe("stop list", () => {
  it("shows a running command what another one met, and forgets it after a day", async () => {
    const { stopList } = await lib;
    const dir = folder();
    const long = stopList(dir, clock("2026-12-23T12:00:00Z"));
    expect(long.get("a.gov:8080")).toBeNull();
    stopList(dir).add("a.gov:8080", { status: 403, url: "http://a.gov:8080/x", at });
    expect(long.get("a.gov:8080")).toMatchObject({ status: 403 });
    expect(long.get("b.gov")).toBeNull();
    expect(stopList(dir, clock("2026-12-24T11:30:00Z")).get("a.gov:8080")).toBeNull();
  });

  it("ends a host with or without www, and every CivicClerk tenant", async () => {
    const { serviceOf } = await lib;
    expect(serviceOf("www.A.gov")).toBe("a.gov");
    expect(serviceOf("x.api.civicclerk.com")).toBe(serviceOf("y.portal.civicclerk.com"));
    expect(serviceOf("clerk.a.gov")).toBe("clerk.a.gov");
  });

  it("counts this run's refusals, and those met at robots.txt", async () => {
    const { stopList } = await lib;
    const dir = folder();
    const list = stopList(dir);
    expect(list.summary()).toBe("");
    list.add("a.gov", { status: 403, url: "https://a.gov/x", at });
    list.add("b.gov", { status: 403, url: "https://b.gov/robots.txt", at });
    expect(list.summary()).toMatch(/^2 host\(s\) refused us in this run, 1 at robots\.txt/);
    expect(stopList(dir).summary()).toBe("");
  });
});
