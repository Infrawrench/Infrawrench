import { defineConfig } from "vitest/config";
import path from "path";
import { prebundle } from "../server-core/vitest.prebundle";

// Reflecting the SDK contract loads all endpoints. Bundle its shared
// dependencies once per test run, including on the WebAssembly CI runner.
const prebundled = [
  "@infrawrench/client-core",
  "effect",
  "effect/http",
  "effect/http-api",
  "@infrawrench/api-contract",
  "@infrawrench/api-contract/schemas",
];

export default defineConfig({
  test: {
    environment: "node",
    deps: prebundle(prebundled),
    include: ["src/**/*.test.ts", "scripts/**/*.test.ts"],
    // SDK generation reflects every domain in the API contract.
    testTimeout: 20_000,
  },
  resolve: {
    alias: [{ find: "@", replacement: path.resolve(__dirname, "src") }],
  },
});
