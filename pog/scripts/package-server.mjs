#!/usr/bin/env node
// Puts everything the Pog server needs to run into dist/server, for Node 24:
//   server.mjs           the API, web app host and background work
//   workflow-runner.mjs  the program workflow code runs in
//   web/                 the web app
//   node_modules/        the packages that can't be bundled
//
//   pog build . && node scripts/package-server.mjs
//   docker build -f server.Dockerfile dist/server
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const out = join(root, "dist/server");
const web = join(root, "dist/infrawrench__pog-web/web");
const poller = process.argv.includes("--poller");
const parallel = process.argv.includes("--parallel");
if (poller && parallel) throw new Error("Choose a single server role");
for (const built of [
  join(root, "dist/infrawrench__pog-api-app/src/main.ts"),
  ...(poller ? [] : [join(web, "index.html")]),
]) {
  if (!existsSync(built)) throw new Error(`${built} is missing: run \`pog build .\` first`);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "node_modules"), { recursive: true });

const bundle = (entry, name) =>
  execFileSync(
    "bun",
    [
      "build",
      join(root, "apps/api/adapters", entry),
      "--target",
      "node",
      "--format",
      "esm",
      "--outfile",
      join(out, name),
      "--external",
      "ssh2",
      "--external",
      "cpu-features",
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
if (parallel || poller) {
  const flag = poller ? "--poller" : "--parallel";
  const release = process.argv[process.argv.indexOf(flag) + 1] ?? "local";
  if (!/^(local|pog-[0-9a-f]{40}-[0-9]+-[0-9]+)$/.test(release)) throw new Error("Invalid release");
  writeFileSync(join(out, "release"), release + "\n");
  bundle("node.ts", "api.mjs");
  cpSync(
    join(root, poller ? "production/poller.mjs" : "production/session.mjs"),
    join(out, "server.mjs"),
  );
} else {
  bundle("node.ts", "server.mjs");
}
bundle("workflow-runner.ts", "workflow-runner.mjs");
if (!poller) cpSync(web, join(out, "web"), { recursive: true });

// The sandbox reads its WebAssembly from beside itself.
const sandbox = createRequire(
  realpathSync(join(root, "node_modules/@infrawrench/workflow-runtime/package.json")),
);
cpSync(
  sandbox.resolve("@jitl/quickjs-ng-wasmfile-release-asyncify/wasm"),
  join(out, "emscripten-module.wasm"),
);

// Copied rather than installed: ssh2 and postgres carry this repository's patches.
const copied = new Set();
function copy(name, from) {
  if (copied.has(name)) return;
  copied.add(name);
  const folder = realpathSync(join(from, name));
  cpSync(folder, join(out, "node_modules", name), {
    recursive: true,
    // A compiled add-on belongs to this machine; ssh2 works without its own.
    filter: (path) =>
      !path
        .slice(folder.length)
        .split(/[\\/]/)
        .some((part) => part === "node_modules" || part === "build" || part === "test"),
  });
  const { dependencies = {} } = createRequire(import.meta.url)(join(folder, "package.json"));
  for (const next of Object.keys(dependencies)) copy(next, dirname(folder));
}
for (const name of ["ssh2", "postgres"]) copy(name, join(root, "node_modules"));

writeFileSync(
  join(out, "package.json"),
  JSON.stringify(
    {
      name: "infrawrench-server",
      private: true,
      type: "module",
      scripts: { start: "node server.mjs" },
    },
    null,
    2,
  ) + "\n",
);
console.log(`Packaged ${out} (${[...copied].join(", ")})`);
