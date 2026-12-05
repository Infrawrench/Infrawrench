/**
 * Hook tools in real Dynamic Workers: `hooks/loader.ts` bundled into a
 * small host Worker and run in workerd through wrangler, with the
 * `worker_loaders` binding the forge has. What the Node tests cannot show
 * is shown here: that the isolate's generated modules load in workerd, that
 * a `{ wasm }` module compiles there, that a request and its bytes cross the
 * RPC, and that the tool has no network.
 *
 * Opt-in, because it starts workerd: `GIT_WORKER_E2E=1 pnpm --filter
 * @infrawrench/git-worker test test/e2e/hooks-isolate.test.ts`. The gofmt
 * case also needs Go, to build gofmt for wasip1. ts-rust's cases are in
 * `test/ts-rust.test.ts`, since they need a module CI does not build.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tempDir } from "../support/git";
import { type HooksHost, startHooksHost } from "../support/hooks-host";

const enabled = process.env.GIT_WORKER_E2E === "1";
const hasGo = (() => {
  try {
    execFileSync("go", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!enabled)("hook tools in Dynamic Workers", () => {
  let host: HooksHost | undefined;
  beforeAll(async () => {
    host = await startHooksHost();
  }, 120_000);
  afterAll(async () => {
    await host?.dispose();
  });
  const call = (body: unknown) => host!.call(body);

  it.skipIf(!hasGo)(
    "runs gofmt's wasip1 module",
    async () => {
      const out = join(tempDir("hooks-gofmt"), "gofmt.wasm");
      execFileSync("go", ["build", "-o", out, "cmd/gofmt"], {
        env: { ...process.env, GOOS: "wasip1", GOARCH: "wasm" },
        stdio: "ignore",
      });
      const result = await call({
        kind: "wasi",
        name: "gofmt",
        wasm: readFileSync(out).toString("base64"),
        tool: {
          args: ["-l", "a.go", "b.go", "c.go"],
          files: [
            { path: "a.go", text: "package a\n\nvar X = 1\n" },
            { path: "b.go", text: "package b\nvar  Y=2\n" },
            { path: "c.go", text: "package c\nfunc {\n" },
          ],
          maxOutputBytes: 65536,
        },
      });
      expect(result.error ?? result.thrown ?? null).toBeNull();
      expect(result.stdout).toBe("b.go\n");
      expect(result.stderr).toMatch(/^c\.go:2:6: /);
    },
    120_000,
  );

  it("runs Prettier from its files", async () => {
    const root = dirname(createRequire(import.meta.url).resolve("prettier/package.json"));
    const prettier: Record<string, string> = {
      "standalone.mjs": readFileSync(join(root, "standalone.mjs"), "utf8"),
    };
    for (const name of readdirSync(join(root, "plugins"))) {
      if (name.endsWith(".mjs"))
        prettier[`plugins/${name}`] = readFileSync(join(root, "plugins", name), "utf8");
    }
    const result = await call({
      kind: "prettier",
      version: "test",
      prettier,
      tool: {
        args: [],
        files: [
          { path: "a.ts", text: "export const a = 1;\n" },
          { path: "b.ts", text: "export const  b=1\n" },
        ],
        maxOutputBytes: 65536,
        prettier: [
          { path: "a.ts", options: {} },
          { path: "b.ts", options: {} },
        ],
      },
    });
    expect(result.error ?? result.thrown ?? null).toBeNull();
    expect((result.problems as Array<{ path: string }>).map((p) => p.path)).toEqual(["b.ts"]);
  }, 120_000);
});
