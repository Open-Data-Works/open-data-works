// scripts/lib/admin.mjs apiBase: the api url is configuration (--api, $GAPMAP_API_URL,
// ~/.config/gap-map/api_url), never a hostname in the repo (tasks/odw-public-prep-main-fixes).
// Runs a fixture script as a real child process with its own HOME, so the caller's config is not
// read; no network.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const LIB = resolve(__dirname, "../../../scripts/lib");
const DIR = mkdtempSync(join(tmpdir(), "gapmap-apibase-"));
const FIXTURE = join(DIR, "fixture.mjs");
writeFileSync(
  FIXTURE,
  `import { apiBase } from ${JSON.stringify(pathToFileURL(join(LIB, "admin.mjs")).href)};
process.stdout.write(apiBase(process.argv.slice(2)));
`,
);

afterAll(() => rmSync(DIR, { recursive: true, force: true }));

function run(opts: { args?: string[]; envUrl?: string; fileUrl?: string }) {
  const home = mkdtempSync(join(DIR, "home-"));
  if (opts.fileUrl !== undefined) {
    mkdirSync(join(home, ".config", "gap-map"), { recursive: true });
    writeFileSync(join(home, ".config", "gap-map", "api_url"), opts.fileUrl);
  }
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home };
  // No relaunch through a proxy (scripts/lib/proxy-relaunch.mjs): the fixture fetches nothing.
  for (const k of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "GAPMAP_API_URL"]) {
    delete env[k];
  }
  if (opts.envUrl !== undefined) env.GAPMAP_API_URL = opts.envUrl;
  const r = spawnSync(process.execPath, [FIXTURE, ...(opts.args ?? [])], { env, encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe("apiBase", () => {
  it("prefers --api, then $GAPMAP_API_URL, then ~/.config/gap-map/api_url", () => {
    const all = {
      args: ["--api", "https://flag.example"],
      envUrl: "https://env.example",
      fileUrl: "https://file.example\n",
    };
    expect(run(all).out).toBe("https://flag.example");
    expect(run({ ...all, args: [] }).out).toBe("https://env.example");
    expect(run({ ...all, args: [], envUrl: "" }).out).toBe("https://file.example");
  });

  it("trims whitespace and trailing slashes", () => {
    expect(run({ fileUrl: "  https://file.example//\n" }).out).toBe("https://file.example");
  });

  it("exits 2 with a clear message when no url is configured", () => {
    for (const r of [run({}), run({ fileUrl: "\n" }), run({ args: ["--api"] })]) {
      expect(r.code).toBe(2);
      expect(r.out).toBe("");
      expect(r.err).toContain("api url not found");
    }
  });
});
