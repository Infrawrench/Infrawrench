import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      // ci-reads-ignore: the same uncached job compiles this directory before Vitest runs.
      "@cli": fileURLToPath(new URL("../../../pog/dist/infrawrench__cli/src", import.meta.url)),
    },
  },
  test: { environment: "node", testTimeout: 30_000, include: ["tests/**/*.test.mjs"] },
});
