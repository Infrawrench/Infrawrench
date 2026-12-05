import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as prettier from "prettier/standalone";
import * as babel from "prettier/plugins/babel";
import * as estree from "prettier/plugins/estree";
import * as typescript from "prettier/plugins/typescript";
import * as markdown from "prettier/plugins/markdown";
import { beforeAll, describe, expect, it } from "vitest";
import { MemFs } from "../sandbox/memfs";
import type { ToolRequest } from "../sandbox/protocol";
import { runPrettierTool, runWasiTool } from "../sandbox/run";
import { fsCall } from "../sandbox/tsc-host";

const encoder = new TextEncoder();
const file = (path: string, text: string) => ({ path, data: encoder.encode(text) });
const request = (args: string[], files: ToolRequest["files"]): ToolRequest => ({
  args,
  files,
  maxOutputBytes: 64 * 1024,
});

/** Go's own gofmt for wasip1, as the CI builtin is built; skipped without Go. */
let gofmt: WebAssembly.Module | null = null;
const hasGo = (() => {
  try {
    execFileSync("go", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasGo)("the WASI host, running gofmt", () => {
  beforeAll(() => {
    const out = join(mkdtempSync(join(tmpdir(), "iw-hooks-")), "gofmt.wasm");
    execFileSync("go", ["build", "-o", out, "cmd/gofmt"], {
      env: { ...process.env, GOOS: "wasip1", GOARCH: "wasm" },
      stdio: "ignore",
    });
    gofmt = new WebAssembly.Module(readFileSync(out));
  }, 300_000);

  it("lists nothing when every file is formatted", () => {
    const result = runWasiTool(
      gofmt!,
      "gofmt",
      request(["-l", "a.go"], [file("a.go", "package a\n\nvar X = 1\n")]),
    );
    expect(result.error).toBeNull();
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("");
  });

  it("lists the files it would change, across directories", () => {
    const result = runWasiTool(
      gofmt!,
      "gofmt",
      request(
        ["-l", "a.go", "pkg/b.go"],
        [file("a.go", "package a\n\nvar X = 1\n"), file("pkg/b.go", "package b\nvar  Y=2\n")],
      ),
    );
    expect(result.error).toBeNull();
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("pkg/b.go\n");
  });

  it("reports a syntax error with its place", () => {
    const result = runWasiTool(
      gofmt!,
      "gofmt",
      request(["-l", "c.go"], [file("c.go", "package c\nfunc {\n")]),
    );
    expect(result.error).toBeNull();
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatch(/^c\.go:2:6: /);
  });

  it("walks a directory it is given", () => {
    const result = runWasiTool(
      gofmt!,
      "gofmt",
      request(
        ["-l", "."],
        [file("x/a.go", "package a\nvar  Y=2\n"), file("x/b.go", "package a\n")],
      ),
    );
    expect(result.error).toBeNull();
    expect(result.stdout).toBe("x/a.go\n");
  });
});

describe("Prettier in the isolate", () => {
  const plugins = [babel, estree, typescript, markdown];

  it("passes formatted files and names the rest", async () => {
    const result = await runPrettierTool(prettier, plugins, {
      ...request(
        [],
        [
          file("a.ts", "export const a = 1;\n"),
          file("b.ts", "export const  b=1\n"),
          file("c.md", "# Hi\n"),
        ],
      ),
      prettier: [
        { path: "a.ts", options: {} },
        { path: "b.ts", options: {} },
        { path: "c.md", options: {} },
      ],
    });
    expect(result.error).toBeNull();
    expect(result.problems.map((p) => p.path)).toEqual(["b.ts"]);
    expect(result.exitCode).toBe(1);
  });

  it("follows the options it is given", async () => {
    const result = await runPrettierTool(prettier, plugins, {
      ...request([], [file("a.js", "export const a = 'x'\n")]),
      prettier: [{ path: "a.js", options: { singleQuote: true, semi: false } }],
    });
    expect(result.problems).toEqual([]);
  });

  it("reports a parse error at its place and skips what it cannot parse", async () => {
    const result = await runPrettierTool(prettier, plugins, {
      ...request([], [file("bad.ts", "const = ;\n"), file("x.unknown", "???")]),
      prettier: [
        { path: "bad.ts", options: {} },
        { path: "x.unknown", options: {} },
      ],
    });
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toMatchObject({ path: "bad.ts", line: 1 });
  });
});

describe("the tsc host's file operations", () => {
  const fs = new MemFs();
  fs.write("/work/src/a.ts", encoder.encode("x"));
  const text = (reply: ReturnType<typeof fsCall>) =>
    reply && "ok" in reply ? new TextDecoder().decode(reply.ok) : reply;

  it("reads, stats and lists", () => {
    expect(text(fsCall(fs, 0, encoder.encode("/work/src/a.ts")))).toBe("x");
    expect(text(fsCall(fs, 1, encoder.encode("/work/src")))).toBe("d 0 0");
    expect(text(fsCall(fs, 1, encoder.encode("/work/src/a.ts")))).toMatch(/^f 1 \d+$/);
    expect(text(fsCall(fs, 2, encoder.encode("/work")))).toBe("dsrc\0");
    expect(fsCall(fs, 0, encoder.encode("/missing"))).toBeNull();
  });

  it("writes, making directories", () => {
    expect(text(fsCall(fs, 4, encoder.encode("/out/b.js\0hello")))).toBe("");
    expect(text(fsCall(fs, 5, encoder.encode("/out/b.js\0!")))).toBe("");
    expect(text(fsCall(fs, 0, encoder.encode("/out/b.js")))).toBe("hello!");
  });
});
