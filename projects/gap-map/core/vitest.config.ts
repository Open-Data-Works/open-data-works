import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    environment: "node",
    // One build of core for every test that runs a script (src/__tests__/global-build.ts).
    globalSetup: "src/__tests__/global-build.ts",
    // Most of the suite's time is scripts waiting politely between requests, not work: on four
    // cores six files at once took 148 s, vitest's own three 247 s, and no test ran slower.
    maxWorkers: Math.max(6, availableParallelism() - 1),
  },
});
