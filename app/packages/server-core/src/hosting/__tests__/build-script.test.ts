/**
 * The Workers half of the build script: the Node step that writes
 * `iw-worker.json` from a Wrangler config, run for real against a temporary
 * directory (no network: it only reads files).
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../db/client.js", () => ({ db: {} }));

const { BUILD_SCRIPT, hostingBuildPipeline } = await import("../build.js");

/** The script's `node - "$WORK/w" <<'NODE' ... NODE` step. */
const NODE_STEP = /<<'NODE'\n([\s\S]*?)\nNODE\n/.exec(BUILD_SCRIPT)![1]!;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function workerJson(files: Record<string, string>): Record<string, unknown> {
  const root = mkdtempSync(join(tmpdir(), "iw-build-"));
  dirs.push(root);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, name, ".."), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  const out = join(root, "w");
  mkdirSync(join(out, "worker"), { recursive: true });
  writeFileSync(join(out, "worker", "index.js"), "export default {}");
  execFileSync(process.execPath, ["-", out], { cwd: root, input: NODE_STEP });
  return JSON.parse(readFileSync(join(out, "iw-worker.json"), "utf8")) as Record<string, unknown>;
}

describe("the Workers build step", () => {
  it("reads a single-page app's assets from wrangler.toml", () => {
    const meta = workerJson({
      "wrangler.toml": [
        'main = "src/index.ts"',
        'compatibility_date = "2026-10-01"',
        "",
        "[assets]",
        'directory = "./public"',
        'not_found_handling = "single-page-application"',
        "",
      ].join("\n"),
      "public/index.html": "<!doctype html>",
    });
    expect(meta).toEqual({
      main_module: "index.js",
      compatibility_date: "2026-10-01",
      compatibility_flags: [],
      assets_spa: true,
    });
  });

  it("reads it from wrangler.jsonc, and says no when the assets are not an app", () => {
    const spa = workerJson({
      "wrangler.jsonc": `{
        // comment
        "main": "src/index.ts",
        "compatibility_date": "2026-10-01",
        "assets": { "directory": "./dist", "not_found_handling": "single-page-application" },
      }`,
      "dist/index.html": "<!doctype html>",
    });
    expect(spa["assets_spa"]).toBe(true);
    const pages = workerJson({
      "wrangler.json": JSON.stringify({
        main: "src/index.ts",
        compatibility_date: "2026-10-01",
        assets: { directory: "./dist", not_found_handling: "404-page" },
      }),
      "dist/index.html": "<!doctype html>",
    });
    expect(pages["assets_spa"]).toBe(false);
    const none = workerJson({ "wrangler.toml": 'main = "src/index.ts"\n' });
    expect(none["assets_spa"]).toBe(false);
  });
});

describe("the build pipeline", () => {
  it("quotes each job id, so a service named like a YAML value is still a name", () => {
    const service = (name: string) => ({
      id: name,
      name,
      shape: "request" as const,
      build: { path: ".", command: null, outputDir: null, dockerfile: null, start: null },
      scaling: { policy: "fluid", minInstances: 0, maxInstances: 1 } as never,
      port: null,
      healthCheck: null,
      schedule: null,
      placement: { kind: "infrawrench" as const },
      location: null,
      migrate: null,
      contract: null,
    });
    const { yaml, problems } = hostingBuildPipeline({
      releaseId: "r1",
      releaseNumber: 1,
      jobs: ["null", "true", "1e3"].map((name) => ({ service: service(name), preferZip: false })),
    });
    expect(problems).toEqual([]);
    expect(yaml).toContain('\n  "null":\n');
    expect(yaml).toContain('\n  "true":\n');
    expect(yaml).toContain('\n  "1e3":\n');
  });
});
