/**
 * Asserts the Wakebox Worker's bundled import graph carries zero plugin code,
 * zero gateway-only Node libraries, and keeps isolate startup tiny.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const WORKER_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const GATEWAY_ONLY = fileURLToPath(
  new URL(
    "../../node_modules/@infrawrench/server-core/edge/gateway-only-modules.json",
    import.meta.url,
  ),
);

const FORBIDDEN_SOURCES: ReadonlyArray<readonly [fragment: string, why: string]> = [
  ["/server-core/src/plugin-loader.ts", "the plugin loader"],
  ["/server-core/src/plugin-registry", "the plugin registry"],
  ["/server-core/src/drivers.ts", "the socket drivers"],
  ["/server-core/src/host-services.ts", "the plugin host services"],
  // ci-reads-ignore: a fragment matched against the bundle's module list, not a path read here
  ["/plugin-architecture/packages/", "a plugin or driver package"],
];

interface Metafile {
  readonly outputs: Record<
    string,
    {
      readonly bytes: number;
      readonly imports: ReadonlyArray<{
        readonly path: string;
        readonly kind: string;
        readonly external?: boolean;
      }>;
      readonly inputs?: Record<string, { readonly bytesInOutput: number }>;
    }
  >;
}

let dir = "";
let meta: Metafile;
let bundled: string[] = [];

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "wakebox-worker-bundle-"));
  const metafilePath = join(dir, "meta.json");
  const run = spawnSync(
    process.execPath,
    [
      join(WORKER_ROOT, "scripts/build.mjs"),
      "--outdir",
      join(dir, "out"),
      "--metafile",
      metafilePath,
    ],
    { cwd: WORKER_ROOT, encoding: "utf8" },
  );
  if (run.status !== 0) {
    throw new Error(`wakebox worker build failed:\n${run.stdout}\n${run.stderr}`);
  }
  meta = JSON.parse(readFileSync(metafilePath, "utf8")) as Metafile;
  bundled = Object.values(meta.outputs)
    .flatMap((out) => Object.keys(out.inputs ?? {}))
    .filter((p) => !p.startsWith("dead-dynamic-import:"));
});

afterAll(() => {
  if (dir !== "") rmSync(dir, { recursive: true, force: true });
});

describe("wakebox worker import graph", () => {
  it("bundles the Worker entry with zero plugin or gateway-only module reach", () => {
    expect(bundled).toContain("src/index.ts");

    const forbidden = FORBIDDEN_SOURCES.flatMap(([fragment, why]) =>
      bundled
        .filter((p) => `/${p}`.includes(fragment))
        .slice(0, 1)
        .map((p) => `${why}: ${p}`),
    );
    expect(forbidden).toEqual([]);

    const { modules } = JSON.parse(readFileSync(GATEWAY_ONLY, "utf8")) as { modules: string[] };
    const gatewayFound = modules.flatMap((name) =>
      bundled.filter((p) => p.includes(`/node_modules/${name}/`)).slice(0, 1),
    );
    expect(gatewayFound).toEqual([]);
  });

  it("keeps static startup footprint small via lazy dynamic imports", () => {
    const entry = Object.keys(meta.outputs).find((p) => p.endsWith("/index.js"));
    expect(entry).toBeDefined();
    const startup = new Set<string>([entry!]);
    const queue = [entry!];
    for (let at = queue.shift(); at !== undefined; at = queue.shift()) {
      for (const imp of meta.outputs[at]?.imports ?? []) {
        if (imp.external || imp.kind !== "import-statement" || startup.has(imp.path)) continue;
        startup.add(imp.path);
        queue.push(imp.path);
      }
    }
    const startupBytes = [...startup].reduce((sum, p) => sum + (meta.outputs[p]?.bytes ?? 0), 0);
    expect(startupBytes).toBeLessThan(128_000);
  });
});
