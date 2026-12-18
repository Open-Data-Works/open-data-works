import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv from "ajv";
import { describe, expect, it } from "vitest";

// funding.json is served at /funding.json and listed at /.well-known/funding-manifest-urls
// (fundingjson.org). The schema is vendored from https://fundingjson.org/schema/v1.1.1.json so the
// test runs offline; update both together when the manifest moves to a newer schema.
const here = dirname(fileURLToPath(import.meta.url));
const publicDir = join(here, "../../public");
const repoRoot = join(here, "../../../../../..");
const manifest = JSON.parse(readFileSync(join(publicDir, "funding.json"), "utf8")) as {
  $schema: string;
  version: string;
  entity: { type: string; role: string; name: string; email: string; webpageUrl: { url: string } };
  projects: { licenses: string[]; repositoryUrl: { url: string; wellKnown?: string } }[];
  funding: {
    channels: { guid: string; type: string; address?: string }[];
    plans: { guid: string; channels: string[]; status: string; description: string }[];
  };
};
const schema = JSON.parse(readFileSync(join(here, "funding-schema-v1.1.1.json"), "utf8")) as object;

describe("funding.json", () => {
  it("validates against the fundingjson.org v1.1.1 schema", () => {
    const ajv = new Ajv({ allErrors: true, strict: false });
    const validate = ajv.compile(schema);
    const ok = validate(manifest);
    expect(validate.errors ?? []).toEqual([]);
    expect(ok).toBe(true);
  });

  it("declares the schema version it was written for", () => {
    expect(manifest.$schema).toBe("https://fundingjson.org/schema/v1.1.1.json");
    expect(manifest.version).toBe("v1.1.1");
  });

  it("names the maintainer, the one contact address and the site", () => {
    expect(manifest.entity).toMatchObject({
      type: "individual",
      name: "Tuan Vu",
      email: "contact@opendataworks.org",
      webpageUrl: { url: "https://opendataworks.org" },
    });
    const emails = JSON.stringify(manifest).match(/[\w.+-]+@[\w-]+\.[\w.]+/g);
    expect(emails).toEqual(["contact@opendataworks.org"]);
  });

  it("lists exactly the three licenses in DATA-LICENSE.md", () => {
    expect(manifest.projects[0]?.licenses).toEqual([
      "spdx:Apache-2.0",
      "spdx:CC0-1.0",
      "spdx:CC-BY-4.0",
    ]);
    const dataLicense = readFileSync(join(repoRoot, "DATA-LICENSE.md"), "utf8");
    for (const name of ["Apache-2.0", "CC0 1.0", "CC BY 4.0"]) expect(dataLicense).toContain(name);
  });

  it("publishes no payment address or account details: bank details go out by email on an award", () => {
    for (const c of manifest.funding.channels) {
      expect(c.address ?? "", c.guid).toBe("");
      expect(["other", "bank"], c.guid).toContain(c.type);
    }
    expect(JSON.stringify(manifest)).not.toMatch(
      /https?:\/\/(?!(?:opendataworks\.org|github\.com|fundingjson\.org)[/"])/,
    );
  });

  it("marks a plan active only if it can be paid through a bank channel", () => {
    const bank = new Set(
      manifest.funding.channels.filter((c) => c.type === "bank").map((c) => c.guid),
    );
    for (const p of manifest.funding.plans)
      if (p.status === "active")
        expect(
          p.channels.some((id) => bank.has(id)),
          p.guid,
        ).toBe(true);
  });

  it("does not claim complete coverage or published bulk files", () => {
    const text = JSON.stringify(manifest);
    expect(text).toMatch(/still being built/);
    expect(text).not.toMatch(/\b(complete|every one of|all 38,736)\b/i);
    expect(readFileSync(join(repoRoot, "CITATION.cff"), "utf8")).not.toMatch(
      /^(version|date-released):/m,
    );
  });

  it("points every plan at a channel that exists and says it is a plan, not a link", () => {
    const channelIds = manifest.funding.channels.map((c) => c.guid);
    for (const p of manifest.funding.plans) {
      expect(p.channels.length, p.guid).toBeGreaterThan(0);
      for (const id of p.channels) expect(channelIds, p.guid).toContain(id);
      expect(p.description, p.guid).toMatch(/Plan, not a payment link/);
    }
  });

  it("is listed in /.well-known/funding-manifest-urls on the site and in the repository", () => {
    const site = readFileSync(join(publicDir, ".well-known/funding-manifest-urls"), "utf8");
    const repo = readFileSync(join(repoRoot, ".well-known/funding-manifest-urls"), "utf8");
    expect(site.trim().split("\n")).toEqual(["https://opendataworks.org/funding.json"]);
    expect(repo).toBe(site);
    expect(manifest.projects[0]?.repositoryUrl.wellKnown).toBe(
      "https://github.com/Open-Data-Works/open-data-works/blob/main/.well-known/funding-manifest-urls",
    );
  });

  it("serves the well-known file as text and the manifest as JSON", () => {
    const headers = readFileSync(join(publicDir, "_headers"), "utf8");
    expect(headers).toMatch(/\/\.well-known\/funding-manifest-urls\s+Content-Type: text\/plain/);
    expect(headers).toMatch(/\/funding\.json\s+Content-Type: application\/json/);
  });
});
