import { randomBytes } from "node:crypto";
import fs, { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// esbuild inlines the binary for the standalone bundle. Give Vitest the
// identical bytes so this exercises the real SQL and encryption code.
vi.mock("sql.js/dist/sql-wasm.wasm", () => ({
  default: new Uint8Array(
    readFileSync(createRequire(import.meta.url).resolve("sql.js/dist/sql-wasm.wasm")),
  ),
}));

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "iw-cli-session-"));
  vi.stubEnv("INFRAWRENCH_CONFIG_DIR", dir);
  vi.resetModules();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it("reopens a standalone profile and persists logout across invocations", async () => {
  const key = randomBytes(32).toString("base64");
  const keyFile = join(dir, "master.key");
  const dbFile = join(dir, "infrawrench.db");
  writeFileSync(keyFile, key, { mode: 0o600 });
  const authenticate = vi.fn(async () =>
    Response.json({
      access_token: "fixture-access",
      refresh_token: "fixture-refresh",
      user: { email: "user@example.test" },
      organization_id: "org_example",
    }),
  );
  vi.stubGlobal("fetch", authenticate);
  const login = await import("../cloud-tokens");
  expect(await login.getAuthStatus()).toEqual({ authenticated: false });
  await login.exchangeAuthorizationCode("fixture-code", "verifier");
  expect(readFileSync(keyFile, "utf8")).toBe(key);
  const saved = readFileSync(dbFile);
  expect(saved.includes("fixture-access")).toBe(false);
  expect(saved.includes("fixture-refresh")).toBe(false);
  if (process.platform !== "win32") expect(statSync(dbFile).mode & 0o077).toBe(0);

  vi.resetModules();
  const session = await import("../cloud-tokens");
  expect(await session.getAccessToken()).toBe("fixture-access");
  expect(await session.getAuthStatus()).toEqual({
    authenticated: true,
    email: "user@example.test",
    organizationId: "org_example",
  });
  await session.clearStoredTokens();
  vi.resetModules();
  expect(await (await import("../cloud-tokens")).getAuthStatus()).toEqual({ authenticated: false });
  const { getSyncState } = await import("../db");
  expect(await getSyncState("email")).toBeNull();
  expect(await getSyncState("organization_id")).toBeNull();
  expect(authenticate).toHaveBeenCalledTimes(1);
});

it("replaces the session in one write and keeps unrelated profile data", async () => {
  const { getSyncState, setSyncState } = await import("../db");
  await setSyncState({ organization_id: "previous-org", other_setting: "keep" });
  vi.stubGlobal("fetch", async () =>
    Response.json({
      access_token: "access",
      refresh_token: "refresh",
      user: { email: "new@example.test" },
    }),
  );
  const session = await import("../cloud-tokens");
  const replace = vi.spyOn(fs, "renameSync");
  await session.exchangeAuthorizationCode("code", "verifier");
  expect(replace).toHaveBeenCalledTimes(1);
  expect(await session.getAuthStatus()).toEqual({
    authenticated: true,
    email: "new@example.test",
    organizationId: undefined,
  });
  expect(await getSyncState("other_setting")).toBe("keep");
});

it("keeps the previous database intact when a write fails", async () => {
  const { getSyncState, setSyncState } = await import("../db");
  await setSyncState({ email: "previous@example.test" });
  const saved = readFileSync(join(dir, "infrawrench.db"));
  vi.spyOn(fs, "renameSync").mockImplementationOnce(() => {
    throw new Error("failed to replace profile");
  });
  await expect(setSyncState({ email: "new@example.test" })).rejects.toThrow(
    "failed to replace profile",
  );
  expect(await getSyncState("email")).toBe("previous@example.test");
  expect(readFileSync(join(dir, "infrawrench.db"))).toEqual(saved);
  expect(fs.readdirSync(dir)).toEqual(["infrawrench.db"]);
});

it("does not replace an unreadable profile key", async () => {
  const file = join(dir, "master.key");
  writeFileSync(file, "damaged");
  const { getEncryptionKey } = await import("../main-utils");
  expect(getEncryptionKey).toThrow(/invalid/);
  expect(readFileSync(file, "utf8")).toEqual("damaged");
});
