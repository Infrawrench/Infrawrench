import { randomBytes, createHash } from "node:crypto";
import fs, { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import http from "node:http";
import initSql from "sql.js";
import { services } from "@cli/common.ts";
import { plain, json, unwrap } from "./bindings.mjs";
import { readState, updateState, encryptionKey } from "@cli/profile.ts";
const wasmBinary = readFileSync(
  createRequire(import.meta.url).resolve("sql.js/dist/sql-wasm.wasm"),
);
const bindings = { loadSqlJs: () => initSql({ wasmBinary }) };
const profileHost = services(bindings);
const getSyncState = async (key) => plain(unwrap(await readState(profileHost)))[key] ?? null;
const setSyncState = async (value) => unwrap(await updateState(profileHost, json(value)));
const getEncryptionKey = () => unwrap(encryptionKey(true));
async function loadSession() {
  const { services } = await import("@cli/common.ts");
  const host = services(bindings);
  const session = await import("@cli/session.ts");
  return {
    getAuthStatus: async () => plain(unwrap(await session.getAuthStatus(host))),
    exchangeAuthorizationCode: async (code, verifier) =>
      unwrap(await session.exchangeAuthorizationCode(host, code, verifier)),
    getAccessToken: async () => unwrap(await session.getAccessToken(host)),
    clearStoredTokens: async () => unwrap(await session.clearStoredTokens(host)),
  };
}
let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "iw-cli-session-"));
  vi.stubEnv("INFRAWRENCH_CONFIG_DIR", dir);
  vi.resetModules();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(dir, {
    recursive: true,
    force: true,
  });
});
it("reopens a standalone profile and persists logout across invocations", async () => {
  const key = randomBytes(32).toString("base64");
  const keyFile = join(dir, "master.key");
  const dbFile = join(dir, "infrawrench.db");
  writeFileSync(keyFile, key, {
    mode: 0o600,
  });
  const authenticate = vi.fn(async () =>
    Response.json({
      access_token: "fixture-access",
      refresh_token: "fixture-refresh",
      user: {
        email: "user@example.test",
      },
      organization_id: "org_example",
    }),
  );
  vi.stubGlobal("fetch", authenticate);
  const login = await loadSession();
  expect(await login.getAuthStatus()).toEqual({
    authenticated: false,
  });
  await login.exchangeAuthorizationCode("fixture-code", "verifier");
  expect(readFileSync(keyFile, "utf8")).toBe(key);
  const saved = readFileSync(dbFile);
  expect(saved.includes("fixture-access")).toBe(false);
  expect(saved.includes("fixture-refresh")).toBe(false);
  if (process.platform !== "win32") expect(statSync(dbFile).mode & 0o077).toBe(0);
  vi.resetModules();
  const session = await loadSession();
  expect(await session.getAccessToken()).toBe("fixture-access");
  expect(await session.getAuthStatus()).toEqual({
    authenticated: true,
    email: "user@example.test",
    organizationId: "org_example",
  });
  await session.clearStoredTokens();
  vi.resetModules();
  expect(await (await loadSession()).getAuthStatus()).toEqual({
    authenticated: false,
  });
  expect(await getSyncState("email")).toBeNull();
  expect(await getSyncState("organization_id")).toBeNull();
  expect(authenticate).toHaveBeenCalledTimes(1);
});
it("replaces the session in one write and keeps unrelated profile data", async () => {
  await setSyncState({
    organization_id: "previous-org",
    other_setting: "keep",
  });
  vi.stubGlobal("fetch", async () =>
    Response.json({
      access_token: "access",
      refresh_token: "refresh",
      user: {
        email: "new@example.test",
      },
    }),
  );
  const session = await loadSession();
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
  await setSyncState({
    email: "previous@example.test",
  });
  const saved = readFileSync(join(dir, "infrawrench.db"));
  vi.spyOn(fs, "renameSync").mockImplementationOnce(() => {
    throw new Error("failed to replace profile");
  });
  await expect(
    setSyncState({
      email: "new@example.test",
    }),
  ).rejects.toThrow("failed to replace profile");
  expect(await getSyncState("email")).toBe("previous@example.test");
  expect(readFileSync(join(dir, "infrawrench.db"))).toEqual(saved);
  expect(fs.readdirSync(dir)).toEqual(["infrawrench.db"]);
});
it("does not replace an unreadable profile key", async () => {
  const file = join(dir, "master.key");
  writeFileSync(file, "damaged");
  expect(getEncryptionKey).toThrow(/invalid/);
  expect(readFileSync(file, "utf8")).toEqual("damaged");
});

it("binds only to loopback, rejects other states and exchanges the PKCE verifier once", async () => {
  const external = vi.fn();
  vi.doMock("@cli/platform.ts", async (original) => ({
    ...(await original()),
    openExternal: external,
  }));
  const output = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const auth = vi.fn(async () =>
    Response.json({
      access_token: "fixture-access",
      refresh_token: "fixture-refresh",
      user: { email: "user@example.test" },
    }),
  );
  const request = global.fetch;
  vi.stubGlobal("fetch", auth);
  const create = http.createServer;
  let listener, listenOn;
  vi.spyOn(http, "createServer").mockImplementation(() => {
    const server = create();
    const listen = server.listen.bind(server);
    // Use an ephemeral port for the test so it can run beside a real CLI.
    server.listen = (port, host, done) => {
      listenOn = [port, host];
      return listen(0, host, done);
    };
    listener = server;
    return server;
  });
  try {
    const { run } = await import("@cli/main.ts");
    const { services } = await import("@cli/common.ts");
    const host = services(bindings);
    const pending = run(["login", "--no-color"], "9.9.9", host);
    await vi.waitFor(() => expect(external).toHaveBeenCalledTimes(1));
    expect(listenOn).toEqual([43117, "127.0.0.1"]);
    const params = new URL(external.mock.calls[0][0]).searchParams;
    expect(params.get("code_challenge_method")).toBe("S256");
    expect(params.get("redirect_uri")).toBe("http://127.0.0.1:43117/callback");
    const url = "http://127.0.0.1:" + listener.address().port;
    expect((await request(url + "/other")).status).toBe(404);
    expect((await request(url + "/callback?code=test&state=wrong")).status).toBe(400);
    expect(auth).not.toHaveBeenCalled();
    const response = await request(url + "/callback?code=test&state=" + params.get("state"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await pending).toBe(0);
    expect(auth).toHaveBeenCalledTimes(1);
    const grant = JSON.parse(auth.mock.calls[0][1].body);
    expect(grant).toMatchObject({ grant_type: "authorization_code", code: "test" });
    expect(createHash("sha256").update(grant.code_verifier).digest("base64url")).toBe(
      params.get("code_challenge"),
    );
    expect(output.mock.calls.flat().join("")).not.toContain(grant.code_verifier);
    expect(await (await loadSession()).getAccessToken()).toBe("fixture-access");
    await (await loadSession()).clearStoredTokens();
  } finally {
    listener?.close();
    vi.doUnmock("@cli/platform.ts");
  }
});

it("shares one refresh and ignores a late refresh after logout", async () => {
  const { services } = await import("@cli/common.ts");
  const host = services(bindings);
  const { forceRefreshAccessToken } = await import("@cli/session.ts");
  const session = await loadSession();
  const tokens = (n) =>
    Response.json({
      access_token: "a" + n,
      refresh_token: "r" + n,
      user: { email: "user@example.test" },
    });
  const exchange = vi.fn().mockResolvedValueOnce(tokens(1)).mockResolvedValueOnce(tokens(2));
  vi.stubGlobal("fetch", exchange);
  await session.exchangeAuthorizationCode("code", "verifier");
  const refresh = async () => unwrap(await forceRefreshAccessToken(host));
  expect(await Promise.all([refresh(), refresh(), refresh()])).toEqual(["a2", "a2", "a2"]);
  expect(exchange).toHaveBeenCalledTimes(2);
  expect(JSON.parse(exchange.mock.calls[1][1].body)).toMatchObject({
    grant_type: "refresh_token",
    refresh_token: "r1",
  });
  const late = Promise.withResolvers();
  exchange.mockReturnValueOnce(late.promise);
  const pending = refresh();
  await vi.waitFor(() => expect(exchange).toHaveBeenCalledTimes(3));
  await session.clearStoredTokens();
  late.resolve(tokens(3));
  expect(await pending).toBe("");
  expect(await session.getAuthStatus()).toEqual({ authenticated: false });
  expect(await getSyncState("refresh_token_encrypted")).toBeNull();
});
