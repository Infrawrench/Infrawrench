#!/usr/bin/env node
/**
 * Builds the Wakebox Worker into `dist/` as split ES modules so isolates
 * compile only what each request path imports. Mirrors `git/packages/worker/scripts/build.mjs`.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules, createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const { values: args } = parseArgs({
  options: {
    outdir: { type: "string", default: join(root, "dist") },
    metafile: {
      type: "string",
      default: process.env.WAKEBOX_WORKER_BUILD_METAFILE ?? join(root, ".wrangler/build-meta.json"),
    },
  },
});
const outdir = resolve(args.outdir);

const fromWrangler = createRequire(createRequire(import.meta.url).resolve("wrangler/package.json"));
const esbuild = fromWrangler("esbuild");

const NODE_BUILTIN = new RegExp(
  `^(node:.*|${builtinModules
    .filter((name) => !name.startsWith("_"))
    .map((name) => name.replace(/[/]/g, "\\/"))
    .join("|")})$`,
);

const nodeBuiltins = {
  name: "node-builtins",
  setup(build) {
    build.onResolve({ filter: NODE_BUILTIN }, ({ path }) => ({
      path: path.startsWith("node:") ? path : `node:${path}`,
      external: true,
    }));
  },
};

const options = {
  absWorkingDir: root,
  entryPoints: { index: "src/index.ts" },
  bundle: true,
  format: "esm",
  outdir,
  keepNames: true,
  target: "es2024",
  supported: { "import-source": true, using: true },
  loader: { ".js": "jsx", ".mjs": "jsx", ".cjs": "jsx" },
  conditions: ["workerd", "worker", "browser"],
  external: ["cloudflare:*"],
  sourcemap: true,
  metafile: true,
  define: {
    "process.env.NODE_ENV": '"production"',
    "global.process.env.NODE_ENV": '"production"',
    "globalThis.process.env.NODE_ENV": '"production"',
    "navigator.userAgent": '"Cloudflare-Workers"',
    "globalThis.__INFRAWRENCH_EDGE_PLUGINS__": "true",
  },
};

const DEAD = "dead-dynamic-import";
const deadDynamicImports = (live) => ({
  name: "dead-dynamic-imports",
  setup(build) {
    build.onResolve({ filter: /.*/ }, async ({ path, resolveDir, kind, pluginData }) => {
      if (kind !== "dynamic-import" || pluginData?.[DEAD] === true) return undefined;
      const found = await build.resolve(path, {
        resolveDir,
        kind,
        pluginData: { ...pluginData, [DEAD]: true },
      });
      if (found.errors.length > 0 || found.external || found.namespace !== "file") return found;
      if (live.has(relative(root, found.path).split(sep).join("/"))) return found;
      return { path: found.path, namespace: DEAD };
    });
    build.onLoad({ filter: /.*/, namespace: DEAD }, () => ({ contents: "export {};" }));
  },
});

rmSync(outdir, { recursive: true, force: true });

const whole = await esbuild.build({
  ...options,
  write: false,
  plugins: [nodeBuiltins],
  logLevel: "silent",
});
const live = new Set(
  Object.values(whole.metafile.outputs).flatMap((output) =>
    Object.entries(output.inputs)
      .filter(([, { bytesInOutput }]) => bytesInOutput > 0)
      .map(([path]) => path),
  ),
);

const result = await esbuild.build({
  ...options,
  splitting: true,
  chunkNames: "[name]-[hash]",
  plugins: [nodeBuiltins, deadDynamicImports(live)],
  logLevel: "warning",
});

mkdirSync(dirname(resolve(args.metafile)), { recursive: true });
writeFileSync(resolve(args.metafile), JSON.stringify(result.metafile));
