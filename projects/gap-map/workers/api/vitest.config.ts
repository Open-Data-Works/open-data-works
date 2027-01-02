import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
export default defineConfig({
  // Only the Workers runtime has this module.
  resolve: {
    alias: {
      "cloudflare:workers": fileURLToPath(
        new URL("./src/__tests__/cloudflare-workers.ts", import.meta.url),
      ),
    },
  },
  test: { environment: "node" },
});
