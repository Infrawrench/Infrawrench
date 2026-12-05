/**
 * TypeScript's hook check on ts-rust's compiler, the CI builtin
 * (`ci-runner/builtins/typescript/build.sh`), through the tsc host: in Node,
 * and in a Dynamic Worker under workerd.
 *
 * The module is built from ts-rust's source with Rust, and the builtin store
 * it is published to is private, so this file runs only where
 * `IW_TEST_TS_RUST_WASM` names a built module (the workerd cases also want
 * `GIT_WORKER_E2E=1`), and the forge's CI allows it to skip. Build one with
 * ts-rust's `scripts/wasm/build.sh <out>.wasm` (wasm32-wasip1).
 */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TSC_ARGS } from "../src/hooks/checks/typescript";
import type { ToolRequest } from "../src/hooks/sandbox/protocol";
import { runTscTool } from "../src/hooks/sandbox/run";
import { type HooksHost, startHooksHost } from "./support/hooks-host";

const modulePath = process.env["IW_TEST_TS_RUST_WASM"];
const e2e = process.env.GIT_WORKER_E2E === "1";

const BROKEN = { path: "a.ts", text: "export const a = {\n  b: 1,,\n;\n" };
const UNTYPED = {
  path: "c.ts",
  text: 'import { x } from "./missing";\nexport const y: number = x + "s";\n',
};
const JSX = { path: "src/b.tsx", text: "export const B = () => <div>hi</div>;\n" };

const encoder = new TextEncoder();
const request = (files: { path: string; text: string }[]): ToolRequest => ({
  args: [...TSC_ARGS, ...files.map((file) => file.path)],
  files: files.map((file) => ({ path: file.path, data: encoder.encode(file.text) })),
  maxOutputBytes: 64 * 1024,
});

describe.skipIf(!modulePath)("ts-rust through the tsc host, in Node", () => {
  let tsc: WebAssembly.Module;
  beforeAll(() => {
    tsc = new WebAssembly.Module(readFileSync(modulePath!));
  });

  it("passes files whose syntax is sound, whatever their types", () => {
    const out = runTscTool(tsc, request([UNTYPED, JSX]));
    expect(out.error).toBeNull();
    expect(out.stdout).not.toMatch(/error TS1\d{3}/);
  });

  it("reports a syntax error with its place", () => {
    const out = runTscTool(tsc, request([BROKEN]));
    expect(out.error).toBeNull();
    expect(out.exitCode).not.toBe(0);
    expect(out.stdout).toMatch(/^a\.ts\(2,8\): error TS1136:/m);
  });
});

describe.skipIf(!modulePath || !e2e)("ts-rust through the tsc host, in a Dynamic Worker", () => {
  let host: HooksHost | undefined;
  beforeAll(async () => {
    host = await startHooksHost();
  }, 120_000);
  afterAll(async () => {
    await host?.dispose();
  });

  it("reports a syntax error and passes sound files", async () => {
    const result = await host!.call({
      kind: "tsc",
      wasm: readFileSync(modulePath!).toString("base64"),
      tool: {
        args: [...TSC_ARGS, BROKEN.path, JSX.path],
        files: [BROKEN, JSX],
        maxOutputBytes: 65536,
      },
    });
    expect(result.error ?? result.thrown ?? null).toBeNull();
    expect(result.stdout).toMatch(/^a\.ts\(2,8\): error TS1136:/m);
    expect(result.stdout).not.toMatch(/^src\/b\.tsx/m);
  }, 120_000);
});
