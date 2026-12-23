#!/usr/bin/env node
// Switches what the public sees of a government's own words: core/src/screen-mode.ts, and the
// files that repeat it (data dictionary, trust page, topics.json).
// Writes local files only; publishes nothing. Commit the result and deploy it.
//
//   node projects/gap-map/scripts/set-screen-mode.mjs full|names
//
// full:  text exactly as published. The export can run right after the deploy.
// names: detected private names are masked. After the deploy, run
//        agenda-name-screen.mjs --apply; the export refuses until every item is screened.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const mode = process.argv[2];
if (mode !== "full" && mode !== "names") {
  process.stderr.write("usage: set-screen-mode.mjs full|names\n");
  process.exit(2);
}
const root = new URL("../../../", import.meta.url).pathname;
const core = join(root, "projects/gap-map/core");
const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, stdio: "inherit" });

const setting = join(core, "src/screen-mode.ts");
const before = readFileSync(setting, "utf8");
const line = /^export const SCREEN_MODE = "(?:full|names)" as ScreenMode;$/m;
if (!line.test(before)) throw new Error(`no SCREEN_MODE line in ${setting}`);
writeFileSync(setting, before.replace(line, `export const SCREEN_MODE = "${mode}" as ScreenMode;`));

run("pnpm", ["turbo", "build", "--filter=@gap-map/core"]);
run("node", ["projects/gap-map/scripts/release-v1-docs.mjs"]);

const { NAME_SCREEN_VERSION } = await import(join(core, "dist/index.js"));
run("node", ["projects/gap-map/scripts/topic-pages.mjs"]);

const changed = [
  "projects/gap-map/core/src/screen-mode.ts",
  "projects/gap-map/core/src/nightly-dictionary.ts",
  "projects/gap-map/workers/site/src/data/topics.json",
  "projects/gap-map/workers/site/public/accuracy.html",
  "release/v1/DATA-DICTIONARY.md",
  "release/v1/TRUST.md",
];
run("npx", ["prettier", "--write", ...changed]);
process.stdout.write(`screen mode is now ${mode} (${NAME_SCREEN_VERSION})\n`);
process.stdout.write(
  "By hand: these say how the text shows, so check them against the setting: " +
    "projects/gap-map/workers/site/public/privacy.html and data.html, docs/CONTENT-POLICY.md, " +
    "docs/data-card.md, docs/FUNDER_BRIEF.md, docs/digital-public-good.md, CONTRIBUTING.md. " +
    'A Zenodo deposit is refused in "names".\n',
);
