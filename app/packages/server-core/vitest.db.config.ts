import { defineConfig } from "vitest/config";

// Each worker gets its own migrated database when DATABASE_URLS is set.
const servers = (process.env["DATABASE_URLS"] ?? "").split(",").filter((url) => url.trim());

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/__tests__/db/**/*.test.ts"],
    setupFiles: ["src/__tests__/helpers/worker-database.ts"],
    fileParallelism: servers.length > 1,
    ...(servers.length > 0 ? { maxWorkers: servers.length } : {}),
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
