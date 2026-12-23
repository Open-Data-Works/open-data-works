import { defineConfig } from "vitest/config";
export default defineConfig({
  // One build of core for every test that runs a script (src/__tests__/global-build.ts).
  test: { environment: "node", globalSetup: "src/__tests__/global-build.ts" },
});
