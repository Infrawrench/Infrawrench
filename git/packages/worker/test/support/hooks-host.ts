/**
 * A host Worker for hook tools: `hooks/loader.ts` bundled into a small
 * Worker with the `worker_loaders` binding the forge has, started in workerd
 * through wrangler. It runs whatever it is posted through `runInIsolate`.
 */
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "./git";

const WORKER_ROOT = fileURLToPath(new URL("../..", import.meta.url));

const fromWrangler = createRequire(createRequire(import.meta.url).resolve("wrangler"));

const HOST = `
import { runInIsolate } from "${join(WORKER_ROOT, "src/hooks/loader.ts")}";
export default {
  async fetch(request, env) {
    const { kind, name, wasm, prettier, version, tool } = await request.json();
    const code =
      kind === "prettier"
        ? { kind, version, files: async () => prettier }
        : { kind, name, digest: "test-" + kind + "-" + wasm.length, module: async () => Uint8Array.from(atob(wasm), (c) => c.charCodeAt(0)).buffer };
    try {
      const result = await runInIsolate(env.LOADER, code, {
        ...tool,
        files: tool.files.map((f) => ({ path: f.path, data: new TextEncoder().encode(f.text) })),
      });
      return Response.json(result);
    } catch (error) {
      return Response.json({ thrown: String(error) }, { status: 500 });
    }
  },
};
`;

/** The part of esbuild's API used here; esbuild is wrangler's dependency, not this package's. */
interface EsbuildApi {
  build(options: Record<string, unknown>): Promise<unknown>;
}

export interface HooksHost {
  /** Posts one run (`kind`, the tool's code, and `tool`: the request) and answers its result. */
  call(body: unknown): Promise<Record<string, unknown>>;
  dispose(): Promise<void>;
}

export async function startHooksHost(): Promise<HooksHost> {
  const esbuild = fromWrangler("esbuild") as EsbuildApi;
  const dir = tempDir("hooks-host");
  await esbuild.build({
    stdin: { contents: HOST, resolveDir: WORKER_ROOT, loader: "js" },
    bundle: true,
    format: "esm",
    platform: "neutral",
    outfile: join(dir, "host.js"),
  });
  writeFileSync(
    join(dir, "wrangler.jsonc"),
    JSON.stringify({
      name: "hooks-host",
      main: "host.js",
      compatibility_date: "2026-11-01",
      compatibility_flags: ["nodejs_compat"],
      worker_loaders: [{ binding: "LOADER" }],
    }),
  );
  const { unstable_startWorker } = fromWrangler("wrangler") as typeof import("wrangler");
  const worker = await unstable_startWorker({
    config: join(dir, "wrangler.jsonc"),
    dev: { server: { hostname: "127.0.0.1", port: 0 }, inspector: false, logLevel: "error" },
  });
  await worker.ready;
  return {
    call: async (body) => {
      const response = await worker.fetch("http://hooks.test/", {
        method: "POST",
        body: JSON.stringify(body),
      });
      return (await response.json()) as Record<string, unknown>;
    },
    dispose: () => worker.dispose(),
  };
}
