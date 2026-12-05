/**
 * Push hooks (`src/hooks/push.ts`) with the real `git` pushing to the
 * storage code on the Node stand-ins. Dynamic Workers are stood in for by a
 * loader that runs the isolate's generated modules (`sandbox.gen.ts`) in
 * this process, and the CI store by a bucket holding a gofmt built here for
 * wasip1, so the code that reaches a tool is the code a Worker would load.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { R2Bucket, WorkerLoader } from "@cloudflare/workers-types/index";
import type { HookRule, HookTool } from "@infrawrench/git-contract";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { HookEnv } from "../src/hooks/checks";
import type { HookConfig } from "../src/hooks/push";
import { HOST_MODULES } from "../src/hooks/sandbox.gen";
import type { ToolRequest } from "../src/hooks/sandbox/protocol";
import { PRETTIER } from "../src/hooks/sources";
import type { PushPolicy } from "../src/repo/do/policy";
import { cleanupTempDirs, commitFile, git, hasGit, initRepo, tempDir } from "./support/git";
import { type NodeRepo, startNodeRepo } from "./support/node-server";

const hasGo = (() => {
  try {
    execFileSync("go", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

/** An R2 bucket of fixed objects, as much of one as the hooks read. */
const fixedBucket = (objects: Map<string, Uint8Array>): R2Bucket => {
  const body = (data: Uint8Array) => ({
    size: data.length,
    arrayBuffer: async () => data.slice().buffer,
    json: async () => JSON.parse(new TextDecoder().decode(data)),
  });
  return {
    list: async ({ prefix }: { prefix: string }) => ({
      objects: [...objects.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })),
      truncated: false,
    }),
    get: async (key: string) => {
      const data = objects.get(key);
      return data ? body(data) : null;
    },
    head: async (key: string) => (objects.has(key) ? { key } : null),
    put: async (key: string, value: string | Uint8Array) => {
      objects.set(key, typeof value === "string" ? new TextEncoder().encode(value) : value);
    },
  } as unknown as R2Bucket;
};

/**
 * Dynamic Workers in this process: the isolate's modules written to a
 * directory and imported, the entry's work done here (it only imports
 * `cloudflare:workers` and hands over). One "isolate" per name, as the
 * runtime keeps one warm, and a count of the code each one loaded.
 */
const localLoader = () => {
  const loads: string[] = [];
  const calls: string[] = [];
  const isolates = new Map<string, Promise<(request: ToolRequest) => Promise<unknown>>>();
  const load = async (
    name: string,
    getCode: () => Promise<{ modules: Record<string, unknown>; mainModule: string }>,
  ) => {
    loads.push(name);
    const code = await getCode();
    const dir = tempDir("hook-isolate");
    for (const [path, module] of Object.entries(code.modules)) {
      const value = module as { js?: string; wasm?: ArrayBuffer };
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      if (value.js !== undefined) writeFileSync(join(dir, path), value.js);
      else if (value.wasm) writeFileSync(join(dir, path), new Uint8Array(value.wasm));
    }
    const entry = (code.modules[code.mainModule] as { js: string }).js;
    const run = await import(pathToFileURL(join(dir, "run.js")).href);
    const wasm = code.modules["tool.wasm"] as { wasm?: ArrayBuffer } | undefined;
    if (entry.includes("runWasiTool")) {
      const module = new WebAssembly.Module(wasm!.wasm!);
      const argv0 = JSON.parse(/runWasiTool\(tool, ("[^"]*")/.exec(entry)![1]!) as string;
      return async (request: ToolRequest) => run.runWasiTool(module, argv0, request);
    }
    if (entry.includes("runTscTool")) {
      const module = new WebAssembly.Module(wasm!.wasm!);
      return async (request: ToolRequest) => run.runTscTool(module, request);
    }
    const prettier = await import(pathToFileURL(join(dir, "prettier/standalone.mjs")).href);
    const plugins = await Promise.all(
      [...entry.matchAll(/from "\.\/(prettier\/plugins\/[a-z]+\.mjs)"/g)].map(
        (match) => import(pathToFileURL(join(dir, match[1]!)).href),
      ),
    );
    return async (request: ToolRequest) => run.runPrettierTool(prettier, plugins, request);
  };
  const loader = {
    get: (name: string, getCode: () => Promise<never>) => ({
      getEntrypoint: () => ({
        run: async (request: ToolRequest) => {
          calls.push(name);
          let isolate = isolates.get(name);
          if (!isolate) {
            isolate = load(name, getCode);
            isolates.set(name, isolate);
          }
          return (await isolate)(request);
        },
      }),
    }),
  } as unknown as WorkerLoader;
  return { loader, loads, calls };
};

/** Prettier's files from this checkout's node_modules, as `prettierFiles` keeps them. */
const localPrettierFiles = (): Record<string, string> => {
  const root = dirname(createRequire(import.meta.url).resolve("prettier/package.json"));
  const files: Record<string, string> = {
    "standalone.mjs": readFileSync(join(root, "standalone.mjs"), "utf8"),
  };
  for (const name of readdirSync(join(root, "plugins"))) {
    if (name.endsWith(".mjs"))
      files[`plugins/${name}`] = readFileSync(join(root, "plugins", name), "utf8");
  }
  return files;
};

const rule = (uses: string, paths: string[], extra: Partial<HookRule> = {}): HookRule => ({
  id: `${uses}-${paths.join(",")}`,
  name: null,
  uses,
  paths,
  exclude: [],
  mode: "block",
  enabled: true,
  ...extra,
});

const policy = (hooks: HookConfig, admin = false): PushPolicy => ({
  rules: [],
  userId: "u1",
  admin,
  hooks,
});

async function push(work: string, ...extra: string[]): Promise<{ ok: boolean; stderr: string }> {
  const result = await git(["push", ...extra, "origin", "HEAD:main"], {
    cwd: work,
    allowFailure: true,
  });
  return { ok: result.status === 0, stderr: result.stderr };
}

describe.skipIf(!hasGit)("push hooks", () => {
  let gofmt: Uint8Array | null = null;
  let ciObjects: Map<string, Uint8Array>;
  let repo: NodeRepo;
  let work: string;
  let local: ReturnType<typeof localLoader>;

  beforeAll(() => {
    if (!hasGo) return;
    const out = join(tempDir("hook-gofmt"), "gofmt.wasm");
    execFileSync("go", ["build", "-o", out, "cmd/gofmt"], {
      env: { ...process.env, GOOS: "wasip1", GOARCH: "wasm" },
      stdio: "ignore",
    });
    gofmt = new Uint8Array(readFileSync(out));
  }, 300_000);

  beforeEach(async () => {
    ciObjects = new Map();
    if (gofmt) {
      const sha256 = createHash("sha256").update(gofmt).digest("hex");
      ciObjects.set(`blobs/sha256/${sha256}`, gofmt);
      ciObjects.set(
        "builtins/gofmt/1.27.3.json",
        new TextEncoder().encode(
          JSON.stringify({
            schema: 1,
            name: "gofmt",
            version: "1.27.3",
            abi: "wasi",
            module: { sha256, size: gofmt.length },
          }),
        ),
      );
    }
    const objects = new Map([
      [
        `hooks/prettier/${PRETTIER.version}.json`,
        new TextEncoder().encode(JSON.stringify(localPrettierFiles())),
      ],
    ]);
    local = localLoader();
    const env: HookEnv = {
      loader: local.loader,
      ciTools: fixedBucket(ciObjects),
      objects: fixedBucket(objects),
    };
    repo = await startNodeRepo("repo-1", { hookEnv: env });
    await repo.repository.init({ defaultBranch: "main" });
    work = await initRepo("push-hooks");
    await git(["remote", "add", "origin", repo.url], { cwd: work });
    await commitFile(work, "README.md", "# Hello\n", "first");
    expect((await push(work)).ok).toBe(true);
  });
  afterEach(async () => {
    await repo.close();
  });
  afterAll(() => cleanupTempDirs());

  it.skipIf(!hasGo)(
    "refuses a branch whose Go files gofmt would change, and says which",
    async () => {
      repo.policy = policy({ rules: [rule("gofmt", ["**/*.go"])], tools: [] });
      await commitFile(work, "cmd/a.go", "package main\nvar  x=1\n", "go");
      const result = await push(work);
      expect(result.ok).toBe(false);
      expect(result.stderr).toContain("remote: Running push hooks: gofmt (1 file)");
      expect(result.stderr).toContain("remote: gofmt failed on 1 problem:");
      expect(result.stderr).toContain("cmd/a.go: is not formatted (run gofmt -w)");
      expect(result.stderr).toContain("push hook gofmt failed (see above)");

      await commitFile(work, "cmd/a.go", "package main\n\nvar x = 1\n", "fmt");
      const fixed = await push(work);
      expect(fixed.ok).toBe(true);
      expect(fixed.stderr).toContain("remote: Push hooks passed.");
    },
  );

  it.skipIf(!hasGo)("reports a file that does not parse at its line", async () => {
    repo.policy = policy({ rules: [rule("gofmt", ["**/*.go"])], tools: [] });
    await commitFile(work, "b.go", "package b\nfunc {\n", "broken");
    const result = await push(work);
    expect(result.ok).toBe(false);
    expect(result.stderr).toMatch(/b\.go:2:6: /);
  });

  it.skipIf(!hasGo)("runs a builtin a repository names as its own tool", async () => {
    const tool: HookTool = {
      id: "fmt",
      name: "Go format",
      source: { kind: "builtin", name: "gofmt", version: "1.27" },
      abi: "wasi",
      args: ["-l"],
    };
    repo.policy = policy({
      rules: [rule("tool:fmt", ["*.go"], { name: "go-format" })],
      tools: [tool],
    });
    await commitFile(work, "c.go", "package c\nfunc {\n", "broken");
    const result = await push(work);
    expect(result.ok).toBe(false);
    expect(result.stderr).toContain("go-format failed on 1 problem");
    expect(result.stderr).toMatch(/c\.go:2:6: /);
  });

  it("only checks what the push changes", async () => {
    repo.policy = null;
    await commitFile(work, "old.ts", "const  a=1\n", "before hooks");
    expect((await push(work)).ok).toBe(true);
    repo.policy = policy({ rules: [rule("prettier", ["**/*.ts"])], tools: [] });
    await commitFile(work, "new.ts", "export const b = 1;\n", "formatted");
    const result = await push(work);
    expect(result.ok, result.stderr).toBe(true);
    expect(result.stderr).toContain("Running push hooks: prettier (1 file)");
  });

  it("checks a new branch against where it left the default branch, not its tip", async () => {
    repo.policy = null;
    await commitFile(work, "a.ts", "export const a = 1;\n", "a");
    expect((await push(work)).ok).toBe(true);
    await commitFile(work, "a.ts", "export const a = 2;\n", "a moves on");
    expect((await push(work)).ok).toBe(true);
    // A branch cut before main's last commit, as from a checkout that has not pulled.
    await git(["checkout", "-q", "-b", "feature", "HEAD~1"], { cwd: work });
    await commitFile(work, "b.ts", "export const b = 1;\n", "b");
    repo.policy = policy({ rules: [rule("prettier", ["**/*.ts"])], tools: [] });
    const result = await git(["push", "origin", "HEAD:feature"], { cwd: work, allowFailure: true });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("Running push hooks: prettier (1 file)");
  });

  it("gives rules that use the same check one run, each seeing its own files", async () => {
    repo.policy = policy({
      rules: [
        rule("prettier", ["src/**"], { name: "src" }),
        rule("prettier", ["docs/**"], { name: "docs", mode: "warn" }),
      ],
      tools: [],
    });
    await commitFile(work, "src/a.ts", "export const a = 1;\n", "a");
    await commitFile(work, "docs/b.md", "#  Title\n", "b");
    const result = await push(work);
    expect(result.ok, result.stderr).toBe(true);
    expect(result.stderr).toContain("Running push hooks: prettier (2 files)");
    expect(result.stderr).toContain("docs warned on 1 problem:");
    expect(result.stderr).toContain("docs/b.md: is not formatted as Prettier would write it");
    expect(result.stderr).not.toContain("src failed");
    expect(local.calls).toHaveLength(1);
  });

  it("follows the repository's .prettierrc and .prettierignore", async () => {
    repo.policy = policy({ rules: [rule("prettier", ["**/*.js"])], tools: [] });
    await commitFile(work, ".prettierrc", '{ "singleQuote": true, "semi": false }\n', "config");
    await commitFile(work, ".prettierignore", "vendor/\n", "ignore");
    await commitFile(work, "a.js", "export const a = 'x'\n", "a");
    await commitFile(work, "vendor/b.js", "export  const b=1\n", "b");
    const result = await push(work);
    expect(result.ok, result.stderr).toBe(true);
  });

  it("refuses conflict markers without an isolate", async () => {
    repo.policy = policy({ rules: [rule("conflict-markers", ["**"])], tools: [] });
    await commitFile(work, "x.txt", "a\n<<<<<<< HEAD\nb\n=======\nc\n>>>>>>> other\n", "oops");
    const result = await push(work);
    expect(result.ok).toBe(false);
    expect(result.stderr).toContain("x.txt:2:1: conflict marker <<<<<<<");
    expect(local.calls).toHaveLength(0);
  });

  it("lets an administrator skip them, and nobody else", async () => {
    await commitFile(work, "bad.json", "{ nope\n", "bad");
    repo.policy = policy({ rules: [rule("json", ["**/*.json"])], tools: [] });
    const refused = await push(work, "-o", "skip-hooks");
    expect(refused.ok).toBe(false);
    expect(refused.stderr).toContain("Only an administrator may skip push hooks");
    repo.policy = policy({ rules: [rule("json", ["**/*.json"])], tools: [] }, true);
    const skipped = await push(work, "-o", "skip-hooks");
    expect(skipped.ok, skipped.stderr).toBe(true);
    expect(skipped.stderr).toContain("Push hooks skipped (-o skip-hooks).");
  });

  it("goes on without a check it cannot run, and says why", async () => {
    repo.policy = policy({ rules: [rule("typescript", ["**/*.ts"])], tools: [] });
    await commitFile(work, "a.ts", "const = ;\n", "a");
    const result = await push(work);
    expect(result.ok, result.stderr).toBe(true);
    expect(result.stderr).toContain("typescript skipped: the typescript builtin is not published");
  });
});
