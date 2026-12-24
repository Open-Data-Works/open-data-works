// vitest's global setup: builds core once, before the tests, into a temporary folder that every test
// needing core's build copies (copyCoreBuild in script-tree.ts). Twenty test files used to compile
// core each on their own, which slowed the gate until vitest itself timed out (2026-12-23). Never
// core/dist, which turbo may be rewriting. Types are the type-check task's job, so not checked here.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CORE_BUILD_ENV } from "./script-tree.js";

export default function setup(): () => void {
  const core = resolve(__dirname, "../..");
  const dir = mkdtempSync(join(tmpdir(), "gapmap-core-build-"));
  const remove = () => rmSync(dir, { recursive: true, force: true });
  const tsc = spawnSync(
    join(core, "node_modules/.bin/tsc"),
    ["--project", "tsconfig.json", "--outDir", dir, "--noCheck"],
    { cwd: core, encoding: "utf8" },
  );
  if (tsc.status !== 0) {
    remove();
    throw new Error(`core build failed: ${tsc.error?.message ?? ""}${tsc.stdout}${tsc.stderr}`);
  }
  process.env[CORE_BUILD_ENV] = dir;
  return remove;
}
