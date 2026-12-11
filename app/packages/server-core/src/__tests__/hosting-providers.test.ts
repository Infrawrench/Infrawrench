import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CloudflareHostingClient,
  buildAutoDurableObjectMigration,
  buildWorkerMigrationsMetadata,
  isMutatingSql,
  parseDatabaseOriginUrl,
  signAwsRequest,
} from "../hosting/provider-clients.js";

describe("hosting provider clients", () => {
  it("parses Postgres and MySQL URIs into Hyperdrive origins", () => {
    const pg = parseDatabaseOriginUrl(
      "postgresql://neondb_owner:secret%21pass@ep-cool-123.us-east-2.aws.neon.tech:5432/neondb?sslmode=require",
    );
    expect(pg).toEqual({
      scheme: "postgres",
      host: "ep-cool-123.us-east-2.aws.neon.tech",
      port: 5432,
      database: "neondb",
      user: "neondb_owner",
      password: "secret!pass",
    });

    const mysql = parseDatabaseOriginUrl("mysql://admin:pw@db.example.com/shop");
    expect(mysql.scheme).toBe("mysql");
    expect(mysql.port).toBe(3306);
    expect(mysql.database).toBe("shop");

    expect(() => parseDatabaseOriginUrl("redis://localhost:6379")).toThrow(/Unsupported database/);
  });

  it("classifies read-only vs mutating SQL statements safely", () => {
    expect(isMutatingSql("SELECT id, name FROM users LIMIT 20")).toBe(false);
    expect(isMutatingSql("EXPLAIN ANALYZE SELECT count(*) FROM orders")).toBe(false);
    expect(isMutatingSql("-- DELETE comment\nSELECT 1")).toBe(false);
    expect(isMutatingSql("DELETE FROM users WHERE id = 1")).toBe(true);
    expect(isMutatingSql("DROP TABLE sessions")).toBe(true);
    expect(isMutatingSql("UPDATE accounts SET active = false")).toBe(true);
    expect(isMutatingSql("ALTER TABLE posts ADD COLUMN slug text")).toBe(true);
  });

  it("signs AWS Lambda SnapStart requests with SigV4 via WebCrypto", async () => {
    const headers = await signAwsRequest({
      method: "POST",
      url: "https://lambda.us-east-2.amazonaws.com/2015-03-31/functions",
      service: "lambda",
      auth: {
        accessKeyId: "AKIAIOSFODNN7EXAMPLE",
        secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
        region: "us-east-2",
      },
      body: JSON.stringify({ FunctionName: "test-fn", PackageType: "Image" }),
      headers: { "content-type": "application/json" },
      now: new Date("2026-12-10T15:00:00.000Z"),
    });
    const authHeader = headers.get("authorization") ?? "";
    expect(authHeader).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\/20261210\/us-east-2\/lambda\/aws4_request/,
    );
    expect(authHeader).toContain("SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date");
    expect(headers.get("x-amz-date")).toBe("20261210T150000Z");
    expect(headers.get("x-amz-content-sha256")).toMatch(/^[0-9a-f]{64}$/);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("uploads static assets via assets-upload-session and attaches them to a multi-module dispatch Worker", async () => {
    const calls: Array<{ url: string; method: string; body: unknown; auth: string }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      calls.push({ url, method, body: init?.body, auth: headers.get("authorization") ?? "" });

      if (url.endsWith("/assets-upload-session")) {
        const parsed = JSON.parse(String(init?.body)) as {
          manifest: Record<string, { hash: string; size: number }>;
        };
        const hashes = Object.values(parsed.manifest).map((m) => m.hash);
        return new Response(
          JSON.stringify({ success: true, result: { jwt: "upload-jwt", buckets: [hashes] } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/workers/assets/upload?base64=true")) {
        return new Response(JSON.stringify({ success: true, result: { jwt: "completion-jwt" } }), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({ success: true, result: { id: "demo--d-1", etag: "etag-1" } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const client = new CloudflareHostingClient({
      apiToken: "cf-token",
      accountId: "acc123",
      apiBaseUrl: "https://api.cloudflare.test/client/v4",
    });

    const htmlB64 = btoa("<h1>Hello</h1>");
    const modB64 = btoa("export default { fetch() { return new Response('ok'); } };");

    const deployed = await client.deployWorkerScript({
      scriptName: "demo--d-1",
      dispatchNamespace: "ombud-hosting",
      mainModule: "index.js",
      modules: [
        { name: "index.js", contentBase64: modB64, contentType: "application/javascript+module" },
      ],
      assets: {
        binding: "ASSETS",
        notFoundHandling: "single-page-application",
        files: [
          {
            path: "/index.html",
            contentBase64: htmlB64,
            size: 14,
            contentType: "text/html; charset=utf-8",
          },
        ],
      },
      hyperdriveBindings: [{ name: "HYPERDRIVE", id: "hd-1" }],
      envVars: { BETTER_AUTH_SECRET: "test" },
    });

    expect(deployed).toEqual({ id: "demo--d-1", etag: "etag-1" });
    expect(calls).toHaveLength(3);
    expect(calls[0]!.url).toBe(
      "https://api.cloudflare.test/client/v4/accounts/acc123/workers/dispatch/namespaces/ombud-hosting/scripts/demo--d-1/assets-upload-session",
    );
    expect(calls[1]!.url).toBe(
      "https://api.cloudflare.test/client/v4/accounts/acc123/workers/assets/upload?base64=true",
    );
    expect(calls[1]!.auth).toBe("Bearer upload-jwt");
    expect(calls[2]!.url).toBe(
      "https://api.cloudflare.test/client/v4/accounts/acc123/workers/dispatch/namespaces/ombud-hosting/scripts/demo--d-1",
    );
    const putForm = calls[2]!.body as FormData;
    const metadataRaw = await (putForm.get("metadata") as Blob).text();
    const metadata = JSON.parse(metadataRaw) as Record<string, unknown>;
    expect(metadata["main_module"]).toBe("index.js");
    expect(metadata["assets"]).toEqual({
      jwt: "completion-jwt",
      config: { not_found_handling: "single-page-application" },
    });
    expect(metadata["bindings"]).toEqual([
      { type: "assets", name: "ASSETS" },
      { type: "hyperdrive", name: "HYPERDRIVE", id: "hd-1" },
      { type: "plain_text", name: "BETTER_AUTH_SECRET", text: "test" },
    ]);
  });

  it("supports static-only deployments with assets and no Worker script modules", async () => {
    let putForm: FormData | null = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/assets-upload-session")) {
        return new Response(
          JSON.stringify({ success: true, result: { jwt: "cached-jwt", buckets: [] } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      putForm = init?.body as FormData;
      return new Response(
        JSON.stringify({ success: true, result: { id: "site--d-1", etag: "etag-2" } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const client = new CloudflareHostingClient({
      apiToken: "cf-token",
      accountId: "acc123",
      apiBaseUrl: "https://api.cloudflare.test/client/v4",
    });

    await client.deployWorkerScript({
      scriptName: "site--d-1",
      dispatchNamespace: "ombud-hosting",
      modules: [],
      assets: {
        notFoundHandling: "single-page-application",
        files: [
          {
            path: "/index.html",
            contentBase64: btoa("<h1>Static</h1>"),
            size: 15,
            contentType: "text/html; charset=utf-8",
          },
        ],
      },
    });

    expect(putForm).not.toBeNull();
    const metadata = JSON.parse(await (putForm!.get("metadata") as Blob).text()) as Record<
      string,
      unknown
    >;
    expect(metadata["main_module"]).toBeUndefined();
    expect(metadata["assets"]).toEqual({
      jwt: "cached-jwt",
      config: { not_found_handling: "single-page-application" },
    });
  });

  it("computes single-step, multi-step, no-op, and error Durable Object migrations from live tag", () => {
    const history = [
      { tag: "v1", newSqliteClasses: ["ChatRoom"] },
      { tag: "v2", renamedClasses: [{ from: "ChatRoom", to: "Room" }] },
      { tag: "v3", newClasses: ["LegacyCache"], deletedClasses: ["OldObj"] },
    ];

    // Brand new script applies all steps in one multi-step migration
    expect(buildWorkerMigrationsMetadata(history, null, "chat")).toEqual({
      new_tag: "v3",
      steps: [
        { new_sqlite_classes: ["ChatRoom"] },
        { renamed_classes: [{ from: "ChatRoom", to: "Room" }] },
        { new_classes: ["LegacyCache"], deleted_classes: ["OldObj"] },
      ],
    });

    // Script at v2 sends only v3 as a single-step migration with old_tag: "v2"
    expect(buildWorkerMigrationsMetadata(history, "v2", "chat")).toEqual({
      old_tag: "v2",
      new_tag: "v3",
      new_classes: ["LegacyCache"],
      deleted_classes: ["OldObj"],
    });

    // Script already at v3 sends no migration (avoids Cloudflare 10079 precondition failure)
    expect(buildWorkerMigrationsMetadata(history, "v3", "chat")).toBeUndefined();

    // Unknown live tag fails fast with descriptive 412 error
    expect(() => buildWorkerMigrationsMetadata(history, "v0", "chat")).toThrow(
      /migration tag "v0"/,
    );

    // Auto-synthesized migrations: initial deploy + idempotent re-deploy + adding a second class
    const initial = buildAutoDurableObjectMigration(
      [{ name: "CHAT_ROOM", className: "ChatRoom", storage: "sqlite" }],
      { exists: false, migrationTag: null, durableObjectClasses: [] },
    );
    expect(initial).toMatchObject({ new_sqlite_classes: ["ChatRoom"] });
    expect(initial?.old_tag).toBeUndefined();

    const unchanged = buildAutoDurableObjectMigration(
      [{ name: "CHAT_ROOM", className: "ChatRoom", storage: "sqlite" }],
      { exists: true, migrationTag: initial!.new_tag, durableObjectClasses: ["ChatRoom"] },
    );
    expect(unchanged).toBeUndefined();

    const added = buildAutoDurableObjectMigration(
      [
        { name: "CHAT_ROOM", className: "ChatRoom", storage: "sqlite" },
        { name: "COUNTER", className: "Counter", storage: "kv" },
      ],
      { exists: true, migrationTag: initial!.new_tag, durableObjectClasses: ["ChatRoom"] },
    );
    expect(added).toMatchObject({
      old_tag: initial!.new_tag,
      new_classes: ["Counter"],
    });
  });

  it("deploys a dispatch Worker with Durable Object bindings and incremental migrations", async () => {
    const putMetadatas: Array<Record<string, unknown>> = [];
    let liveTag: string | null = null;
    let liveClasses: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";

      if (
        method === "GET" &&
        url.endsWith("/workers/dispatch/namespaces/ombud-hosting/scripts/chat-acme")
      ) {
        if (liveTag === null) {
          return new Response(
            JSON.stringify({ success: false, errors: [{ code: 10007, message: "not found" }] }),
            { status: 404, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            success: true,
            result: {
              id: "chat-acme",
              script: {
                id: "chat-acme",
                migration_tag: liveTag,
                named_handlers: liveClasses.map((name) => ({ name, handlers: ["class"] })),
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (method === "PUT") {
        const form = init?.body as FormData;
        const meta = JSON.parse(await (form.get("metadata") as Blob).text()) as Record<
          string,
          unknown
        >;
        putMetadatas.push(meta);
        const mig = meta["migrations"] as { new_tag?: string } | undefined;
        if (mig?.new_tag) liveTag = mig.new_tag;
        liveClasses = ["ChatRoom"];
        return new Response(
          JSON.stringify({
            success: true,
            result: {
              id: "chat-acme",
              etag: `etag-${putMetadatas.length}`,
              migration_tag: liveTag,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      throw new Error(`Unexpected request: ${method} ${url}`);
    });

    const client = new CloudflareHostingClient({
      apiToken: "cf-token",
      accountId: "acc123",
      apiBaseUrl: "https://api.cloudflare.test/client/v4",
    });

    const modB64 = btoa(
      "export class ChatRoom {} export default { fetch() { return new Response('ok'); } };",
    );
    const bindings = [{ name: "CHAT_ROOM", className: "ChatRoom", storage: "sqlite" as const }];
    const migrations = [{ tag: "v1", newSqliteClasses: ["ChatRoom"] }];

    // First deploy: script 404 -> attaches new_tag: "v1" + new_sqlite_classes: ["ChatRoom"]
    const first = await client.deployWorkerScript({
      scriptName: "chat-acme",
      dispatchNamespace: "ombud-hosting",
      mainModule: "index.js",
      modules: [
        { name: "index.js", contentBase64: modB64, contentType: "application/javascript+module" },
      ],
      durableObjectBindings: bindings,
      durableObjectMigrations: migrations,
    });
    expect(first.migrationTag).toBe("v1");
    expect(putMetadatas[0]?.["bindings"]).toEqual([
      { type: "durable_object_namespace", name: "CHAT_ROOM", class_name: "ChatRoom" },
    ]);
    expect(putMetadatas[0]?.["migrations"]).toEqual({
      new_tag: "v1",
      new_sqlite_classes: ["ChatRoom"],
    });

    // Second deploy with same v1 migration: live script is already at v1 -> omits metadata.migrations
    await client.deployWorkerScript({
      scriptName: "chat-acme",
      dispatchNamespace: "ombud-hosting",
      mainModule: "index.js",
      modules: [
        { name: "index.js", contentBase64: modB64, contentType: "application/javascript+module" },
      ],
      durableObjectBindings: bindings,
      durableObjectMigrations: migrations,
    });
    expect(putMetadatas[1]?.["migrations"]).toBeUndefined();

    // Third deploy adding v2 migration -> sends old_tag: "v1", new_tag: "v2"
    await client.deployWorkerScript({
      scriptName: "chat-acme",
      dispatchNamespace: "ombud-hosting",
      mainModule: "index.js",
      modules: [
        { name: "index.js", contentBase64: modB64, contentType: "application/javascript+module" },
      ],
      durableObjectBindings: [
        ...bindings,
        { name: "PRESENCE", className: "Presence", storage: "sqlite" },
      ],
      durableObjectMigrations: [...migrations, { tag: "v2", newSqliteClasses: ["Presence"] }],
    });
    expect(putMetadatas[2]?.["migrations"]).toEqual({
      old_tag: "v1",
      new_tag: "v2",
      new_sqlite_classes: ["Presence"],
    });
  });
});
