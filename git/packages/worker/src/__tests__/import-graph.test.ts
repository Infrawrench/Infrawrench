/**
 * What the deployed bundle is made of.
 *
 * The Worker calls the app's CI (`@infrawrench/server-core/ci/git-events`,
 * `ci/runs`), and that code can reach the plugin loader, the socket drivers
 * and through them libraries that cannot run in a Worker. The app's own
 * Workers live with that reach: each keeps an `alias` map in its
 * wrangler.jsonc that turns every library in server-core's
 * `edge/gateway-only-modules.json` into a stub, and a test that the map and
 * the list agree. This Worker has no such map, because its bundle reaches
 * none of them: with `__INFRAWRENCH_EDGE_PLUGINS__` defined, server-core's
 * dispatcher drops the code that lends (`ci/runs.ts` `lendingCode`), which
 * was the only path there.
 *
 * So the check here is the bundle itself: `wrangler deploy --dry-run` builds
 * what a deploy would upload (`scripts/build.mjs`, its `build.command`), and
 * the build's metafile lists every module in it. A new import that brings
 * the loader, a plugin or a gateway-only library back fails here, with the
 * chain of imports that did it, instead of shipping a Worker that dies when
 * it loads (or one three times the size).
 *
 * The build writes the Worker as many modules, and an isolate compiles only
 * the ones it imports. What the entry imports before its first request is
 * held here too: a static import that pulls the API, the Git storage or a
 * Durable Object's code back into start-up fails with the chain that did it.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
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

/**
 * The upload's script, uncompressed. It was 3.4 MB when the registry left
 * it (November 2026; 9.0 MB before), and 5.9 MB before the link preview
 * renderer, whose JavaScript (Satori and its text shaping, about 0.8 MB) is
 * evaluated only by the image route (`og/mount.ts`); its WebAssembly and
 * fonts are modules of their own, outside this file. The room above that is
 * for the forge to grow into, not for server-core: something that adds
 * megabytes at once is a reach worth looking at before it ships. It reached
 * 6 999 039 bytes of the 7 000 000 it was first held to with push mirrors
 * and issue import; the pack serving of #1447 added 16 kB of the forge's own
 * code and the bound moved with it. It reached 7 509 483 with secret files in
 * CI (about 30 kB: the internal CI route, its settings and server-core's
 * lending rules, which the Terraform path reaches) on top of handing failed
 * CI to agents (12 kB), and moved to 7 600 000. Chatting with a repository
 * took it to 7 698 806: the chat itself (its turn route, tools, container
 * object and API handlers) and the MCP server's branch-page tools it shares,
 * about 150 kB of the forge's own text with their descriptions, and the
 * bound moved to 7 800 000. Static checks and the cryptography inventory
 * took it to 7 992 121: client-core's scanner (166 kB: the classifier's
 * tables, the rules, the lexers, the ASN.1 reader and the CBOM writer, which
 * the repository's object runs beside the blobs) and 60 kB of the forge's
 * own, and the bound moved to 8 100 000. `wrangler check startup` put the
 * classifier's tables at about a millisecond of start-up (client-core's
 * barrel evaluates them with everything else it exports). The AI half of
 * that work took it to 8 079 703: the `crypto` review point and its tools,
 * the inventory's assessments (their run, store and endpoint), server-core's
 * prompts and assessment schema (`crypto/assess.ts`) and the generated
 * Terraform attribute map (3.5 kB of data, and none of the plugin code it
 * is derived from), about 88 kB together, and the bound moved to 8 200 000.
 * Push hooks took it to 8 271 297: 103 kB by the metafile, of which 41 kB is
 * the code a hook tool's isolate runs (`hooks/sandbox.gen.ts`, the WASI host
 * and Prettier's runner as strings, which are only parsed as string
 * literals here), and the bound moved to 8 350 000.
 * Two-way GitHub sync (`github/`, the fetch client in git-protocol and their
 * contract) added about 173 kB of the forge's own code on top, measured at
 * 8 444 737, and the bound moved to 8 550 000.
 * Since the build splits the Worker (`scripts/build.mjs`) the bound is on
 * every module's JavaScript together, the WebAssembly and fonts aside as
 * before. Split, the same code measured 7 638 692: a module scope of its own
 * per module leaves out the namespace objects the single bundle kept for
 * barrels nothing reads (most of `effect`'s index, for one), and the bound
 * moved to 7 750 000.
 * Sharded commit-change indexing (`commit-index.ts`, `RepoShardDO`, `shard-worker.ts`,
 * and `git-ops`'s `commit-index.ts` binary codecs and snapshot materialiser)
 * added about 153 kB of the forge's own code (measured at 7 791 869), and the
 * bound moved to 7 900 000.
 * Chats woken by what happens to their pages added three new modules of about
 * 14 kB together by the metafile (`chat/events.ts`, `chat/wake.ts` and
 * server-core's `git/chat-events.ts`) and the calls to them from the push
 * consumer, the status, findings and branch handlers, staying within 7 900 000.
 * One-click hosting (`@infrawrench/git-hosting`, `hosting/`, `api/handlers/hosting.ts`,
 * server-core's `hosting/{provider-clients,credentials,settings}.ts`, and the
 * `yaml` parser for `.infrawrench/deploy.yml`) added ~290 kB together (measured
 * at 8 098 128) with zero plugin or gateway-only reach, moving the bound to 8 200 000.
 * Claimable temporary accounts/orgs, `/auth.md`, free CI allowance and bulk
 * two-way GitHub sync (`auth/auth-md.ts`, `db/temporary.ts`, `api/handlers/temporary.ts`,
 * `ci/plan.ts`, `bulkLink`) added ~158 kB together (measured at 8 256 759) with zero
 * plugin or gateway-only reach, moving the bound to 8 350 000.
 */
const MAX_BUNDLE_BYTES = 8_350_000;

/**
 * What an isolate compiles before its first request: the entry and the
 * modules it imports statically (the router, the admission check, the
 * Durable Object stand-ins). Everything else arrives through an `import()`.
 * 52 506 bytes when the build was split (December 2026), against the
 * 8 444 737 of the single bundle every isolate compiled before. A request
 * pays for the code it uses on first use, once per isolate.
 */
const MAX_STARTUP_BYTES = 64_000;

/** Parts of server-core this Worker must never carry, each with what it would bring. */
const FORBIDDEN_SOURCES: ReadonlyArray<readonly [fragment: string, why: string]> = [
  ["/server-core/src/plugin-loader.ts", "the plugin loader"],
  ["/server-core/src/plugin-registry", "the plugin registry (3.5 MB of metadata, or every plugin)"],
  ["/server-core/src/drivers.ts", "the socket drivers"],
  ["/server-core/src/host-services.ts", "the plugin host services"],
  ["/server-core/src/ci/lend.ts", "CI's lending, which calls plugins"],
  ["/server-core/edge/gateway-only-stub.cjs", "a gateway-only library's stub"],
  // ci-reads-ignore: a fragment matched against the bundle's module list, not a path read here
  ["/plugin-architecture/packages/", "a plugin, a driver or plugin-base"],
];

interface Import {
  readonly path: string;
  readonly kind: string;
  readonly external?: boolean;
}

interface Metafile {
  readonly inputs: Record<string, { readonly imports: ReadonlyArray<Import> }>;
  readonly outputs: Record<
    string,
    {
      readonly bytes: number;
      readonly imports: ReadonlyArray<Import>;
      readonly inputs?: Record<string, { readonly bytesInOutput: number }>;
    }
  >;
}

/** The namespace `scripts/build.mjs` gives an `import()` of a module with no live code: nothing of it ships. */
const DEAD_IMPORT = "dead-dynamic-import:";

let dir = "";
let meta: Metafile;
let bundled: string[] = [];
let output = "";

/**
 * The imports that lead from the entry to `target`, for a failure that says
 * what to undo; with `staticOnly`, through static imports alone.
 */
function chainTo(target: string, staticOnly = false): string {
  const entry = "src/index.ts";
  if (meta.inputs[entry] === undefined) return target;
  const from = new Map<string, string | null>([[entry, null]]);
  const queue: string[] = [entry];
  for (let at = queue.shift(); at !== undefined; at = queue.shift()) {
    for (const { path, kind } of meta.inputs[at]?.imports ?? []) {
      if (staticOnly && kind !== "import-statement") continue;
      if (from.has(path) || meta.inputs[path] === undefined) continue;
      from.set(path, at);
      queue.push(path);
    }
  }
  const chain: string[] = [];
  for (let at: string | null | undefined = target; at != null; at = from.get(at)) chain.push(at);
  return chain
    .reverse()
    .map((path) => path.replace(/^(\.\.\/)+/, ""))
    .join("\n  -> ");
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "git-worker-bundle-"));
  // The UI's build is not this test's business: an empty directory stands in for `../web/dist`.
  mkdirSync(join(dir, "assets"));
  const run = spawnSync(
    process.execPath,
    [
      join(WORKER_ROOT, "node_modules/wrangler/bin/wrangler.js"),
      "deploy",
      "--dry-run",
      "--assets",
      join(dir, "assets"),
      "--outdir",
      join(dir, "out"),
    ],
    {
      cwd: WORKER_ROOT,
      encoding: "utf8",
      env: {
        ...process.env,
        CI: "1",
        WRANGLER_SEND_METRICS: "false",
        FORCE_COLOR: "0",
        GIT_WORKER_BUILD_METAFILE: join(dir, "meta.json"),
      },
    },
  );
  output = `${run.stdout}${run.stderr}`;
  if (run.status !== 0) throw new Error(`wrangler deploy --dry-run failed:\n${output}`);
  meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")) as Metafile;
  bundled = Object.values(meta.outputs)
    .flatMap((out) => Object.keys(out.inputs ?? {}))
    .filter((path) => !path.startsWith(DEAD_IMPORT));
});

afterAll(() => {
  if (dir !== "") rmSync(dir, { recursive: true, force: true });
});

describe("the deployed bundle", () => {
  it("is the Worker", () => {
    expect(bundled).toContain("src/index.ts");
    expect(bundled.length).toBeGreaterThan(100);
  });

  it("carries no plugin code and nothing that loads it", () => {
    const found = FORBIDDEN_SOURCES.flatMap(([fragment, why]) =>
      bundled
        .filter((path) => `/${path}`.includes(fragment))
        .slice(0, 1)
        .map((path) => `${why}:\n  ${chainTo(path)}`),
    );
    expect(found).toEqual([]);
  });

  it("reaches no library that cannot run in a Worker, so it needs no alias map", () => {
    const { modules } = JSON.parse(readFileSync(GATEWAY_ONLY, "utf8")) as { modules: string[] };
    expect(modules.length).toBeGreaterThan(10);
    const found = modules.flatMap((name) =>
      bundled
        .filter((path) => path.includes(`/node_modules/${name}/`))
        .slice(0, 1)
        .map((path) => `${name}:\n  ${chainTo(path)}`),
    );
    expect(found).toEqual([]);
    // And nothing to drift: an alias here would be a third copy of the app's map.
    expect(readFileSync(join(WORKER_ROOT, "wrangler.jsonc"), "utf8")).not.toMatch(/"alias"\s*:/);
  });

  it("stays the size it was measured at", () => {
    const modules = readdirSync(join(dir, "out")).filter((name) => name.endsWith(".js"));
    expect(modules).toContain("index.js");
    const size = modules.reduce((sum, name) => sum + statSync(join(dir, "out", name)).size, 0);
    expect(size).toBeLessThan(MAX_BUNDLE_BYTES);
  });

  it("compiles only the entry's own few modules at start-up", () => {
    const entry = Object.keys(meta.outputs).find((path) => path.endsWith("/index.js"));
    expect(entry).toBeDefined();
    const startup = new Set<string>([entry!]);
    const queue = [entry!];
    for (let at = queue.shift(); at !== undefined; at = queue.shift()) {
      for (const { path, kind, external } of meta.outputs[at]?.imports ?? []) {
        if (external || kind !== "import-statement" || startup.has(path)) continue;
        startup.add(path);
        queue.push(path);
      }
    }
    const bytes = [...startup].reduce((sum, path) => sum + (meta.outputs[path]?.bytes ?? 0), 0);
    // On failure: the largest sources compiled at start-up, and how the entry reaches each.
    const largest = [...startup]
      .flatMap((path) => Object.entries(meta.outputs[path]?.inputs ?? {}))
      .sort(([, a], [, b]) => b.bytesInOutput - a.bytesInOutput)
      .slice(0, 5)
      .map(([path, { bytesInOutput }]) => `${bytesInOutput} bytes:\n  ${chainTo(path, true)}`);
    expect(bytes, largest.join("\n")).toBeLessThan(MAX_STARTUP_BYTES);
  });
});
