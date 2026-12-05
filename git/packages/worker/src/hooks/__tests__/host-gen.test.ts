import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import * as prettier from "prettier/standalone";
import * as babel from "prettier/plugins/babel";
import * as estree from "prettier/plugins/estree";
import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain script, without declarations.
import { sandboxSources, sourceDigest } from "../../../scripts/build-hook-host.mjs";
import { HOST_MODULES, HOST_SOURCE_DIGEST } from "../sandbox.gen";

describe("sandbox.gen.ts", () => {
  it("was generated from the current sandbox sources", () => {
    expect(
      HOST_SOURCE_DIGEST,
      "src/hooks/sandbox/ changed: run `pnpm --filter @infrawrench/git-worker generate:hook-host`",
    ).toBe(sourceDigest(sandboxSources()));
  });

  it("loads as modules on their own and runs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "iw-hook-host-"));
    for (const [name, code] of Object.entries(HOST_MODULES)) writeFileSync(join(dir, name), code);
    const run = await import(pathToFileURL(join(dir, "run.js")).href);
    const result = await run.runPrettierTool(prettier, [babel, estree], {
      args: [],
      files: [{ path: "a.js", data: new TextEncoder().encode("let  a=1\n") }],
      maxOutputBytes: 1024,
      prettier: [{ path: "a.js", options: {} }],
    });
    expect(result.problems.map((p: { path: string }) => p.path)).toEqual(["a.js"]);
  });
});
