#!/usr/bin/env node
/**
 * Builds the Worker into `dist/` as many ES modules rather than one, so an
 * isolate compiles only what it runs. wrangler.jsonc runs this as its
 * `build.command` (deploy, `wrangler dev`, `check startup`) and uploads
 * `dist/` as it is (`no_bundle`, `find_additional_modules`).
 *
 * Why: workerd compiles a module when it is first imported, and wrangler's
 * own bundler writes one file, so every isolate used to compile all of the
 * Worker (8.4 MB) before its first request, whatever that request needed.
 * The entry's `import()`s (`src/index.ts`) are where this build splits: the
 * code behind each is a module of its own, compiled the first time a request
 * takes that path. NOTES.md ("Start-up") has the measurements.
 *
 * The options are wrangler's (`bundleWorker` in wrangler's `cli.js`), with
 * its esbuild: the same target, conditions, loaders, `keepNames`, the same
 * `define`s it would apply from the old wrangler.jsonc, and Node's built-ins
 * left to the runtime as `node:` imports, which is all `nodejs_compat` asked
 * of wrangler's bundler here (nothing in the Worker needs unenv's
 * polyfills). WebAssembly and fonts are copied beside the modules and
 * imported by name, which wrangler's `rules` upload as compiled WebAssembly
 * and data. `src/__tests__/import-graph.test.ts` holds the result: what is
 * in it, and what an isolate compiles at start-up.
 *
 * Usage: `node scripts/build.mjs [--outdir dir] [--metafile file]`; the
 * metafile is `.wrangler/build-meta.json` unless `--metafile` or
 * `GIT_WORKER_BUILD_METAFILE` names another.
 */
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules, createRequire } from "node:module";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const { values: args } = parseArgs({
  options: {
    outdir: { type: "string", default: join(root, "dist") },
    metafile: {
      type: "string",
      // wrangler runs the build without arguments: the bundle test names its own file this way.
      default: process.env.GIT_WORKER_BUILD_METAFILE ?? join(root, ".wrangler/build-meta.json"),
    },
  },
});
const outdir = resolve(args.outdir);

// The esbuild wrangler itself bundles with, so a wrangler upgrade moves both.
const fromWrangler = createRequire(createRequire(import.meta.url).resolve("wrangler/package.json"));
const esbuild = fromWrangler("esbuild");

/** Node's built-in modules, bare (`buffer`) and prefixed (`node:buffer`), all `node:` imports at run time. */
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

/**
 * `.wasm` and `.woff` imports: the file is copied into the output under its
 * content hash, as wrangler names them, and imported by that name. Every
 * module is written to the top of `outdir`, so `./name` resolves from all of them.
 */
const ATTACHED = "attached-file";
const attachedFiles = {
  name: "attached-files",
  setup(build) {
    build.onResolve({ filter: /\.(wasm|woff)$/ }, async ({ path, resolveDir, pluginData }) => {
      // The `build.resolve` below comes back through here: let esbuild answer it.
      if (pluginData?.[ATTACHED] === true) return undefined;
      const found = await build.resolve(path, {
        resolveDir,
        kind: "import-statement",
        pluginData: { [ATTACHED]: true },
      });
      if (found.errors.length > 0) return { errors: found.errors };
      const bytes = readFileSync(found.path);
      const name = `${createHash("sha1").update(bytes).digest("hex")}-${basename(found.path)}`;
      mkdirSync(outdir, { recursive: true });
      copyFileSync(found.path, join(outdir, name));
      return { path: `./${name}`, external: true };
    });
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
  // Build-time constants. `__INFRAWRENCH_EDGE_PLUGINS__` says this build
  // carries no plugin code: server-core's CI dispatcher, which the queue
  // consumer calls, then leaves a run that lends something to the app's
  // gateway and drops the code that lends (`server-core/src/ci/runs.ts`
  // `lendingCode`). With it nothing here reaches the plugin loader or a
  // library that cannot run in a Worker, so there is no `alias` map to keep
  // in step with server-core/edge/gateway-only-modules.json;
  // `src/__tests__/import-graph.test.ts` fails when that stops being true.
  // The rest are what wrangler's bundler defines.
  define: {
    "process.env.NODE_ENV": '"production"',
    "global.process.env.NODE_ENV": '"production"',
    "globalThis.process.env.NODE_ENV": '"production"',
    "navigator.userAgent": '"Cloudflare-Workers"',
    "globalThis.__INFRAWRENCH_EDGE_PLUGINS__": "true",
  },
};

/**
 * A single bundle drops the code of a module that nothing live uses, even
 * one an `import()` names: the `import()` sits in code that is itself
 * dropped (effect's `HttpApiScalar` and `HttpApiSwagger` pages, 5.2 MB that
 * the forge never serves, are the large case). A split build cannot: every
 * `import()` it meets becomes a module of the upload. So the Worker is first
 * bundled whole, as wrangler would, and an `import()` of a module with no
 * code in that bundle loads an empty module instead. The upload then holds
 * the code wrangler's single bundle held, and no more.
 */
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
const DEAD = "dead-dynamic-import";

rmSync(outdir, { recursive: true, force: true });

const whole = await esbuild.build({
  ...options,
  write: false,
  plugins: [nodeBuiltins, attachedFiles],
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
  plugins: [nodeBuiltins, attachedFiles, deadDynamicImports(live)],
  logLevel: "warning",
});

mkdirSync(dirname(resolve(args.metafile)), { recursive: true });
writeFileSync(resolve(args.metafile), JSON.stringify(result.metafile));
