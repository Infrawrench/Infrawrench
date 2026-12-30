import { defineConfig } from "tsdown";

export default defineConfig({
  // Keep modules separate so browser and mobile builds can drop unused code.
  // The forge's Git secrets reader imports YAML and stays on its own entry.
  unbundle: true,
  root: "src",
  entry: {
    index: "src/index.ts",
    "providers/index": "src/providers/index.ts",
    "git-secret-files": "src/git-secret-files.ts",
  },
  format: ["esm", "cjs"],
  dts: true,
  outExtensions({ format }) {
    return {
      js: format === "cjs" ? ".cjs" : ".js",
      dts: format === "cjs" ? ".d.cts" : ".d.ts",
    };
  },
  sourcemap: true,
  clean: true,
});
