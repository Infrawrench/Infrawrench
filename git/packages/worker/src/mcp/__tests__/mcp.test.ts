/**
 * The MCP server at the protocol's level, driven by the SDK's own client
 * over the site's `fetch` (`harness.ts`): both protocol eras, every tool
 * against a mocked JSON API, what a refusal looks like, and a client's whole
 * OAuth sign-in (discovery, registration, PKCE, the consent page, refresh,
 * revocation) as that client performs it.
 */
import {
  Client,
  type OAuthClientProvider,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import type { Principal } from "../../auth/principal";
import { mintAccessToken } from "../../auth/tokens";
import { clientNameOf } from "../http";
import { OAUTH_LIFETIMES } from "../oauth/protocol";
import { MCP_SERVER_NAME } from "../server";
import { TOOLS, repositoryPath } from "../tools";
import { ORIGIN, type Site, type SiteOptions, browse, makeSite } from "./harness";

const MCP_URL = `${ORIGIN}/mcp`;
const REPO = "/api/repos/acme/infra";

type Era = "legacy" | "modern";

/** A site with one personal token already made, as a headless agent would have. */
const siteWithToken = async (
  options: SiteOptions = {},
  scopes: Array<"repo:read" | "repo:write"> = ["repo:read", "repo:write"],
) => {
  const site = makeSite(options);
  const minted = await mintAccessToken();
  await site.store.insert({
    id: "token-1",
    userId: "alice",
    name: "agent",
    prefix: minted.prefix,
    hash: minted.hash,
    scopes,
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  });
  return { site, token: minted.secret };
};

const connect = async (
  site: Site,
  authorization: string,
  era: Era = "legacy",
  headers: Record<string, string> = {},
) => {
  const client = new Client(
    { name: "test-agent", version: "1.0.0" },
    era === "modern" ? { versionNegotiation: { mode: "auto" } } : {},
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(MCP_URL), {
      fetch: (input, init) => site.fetch(input as string | URL, init),
      requestInit: { headers: { authorization, ...headers } },
    }),
  );
  return client;
};

/** A JSON API that answers each `METHOD path` with what the table says. */
const apiOf =
  (table: Record<string, unknown | ((request: Request) => unknown | Promise<unknown>)>) =>
  async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const answer = table[`${request.method} ${url.pathname}`];
    if (answer === undefined) return Response.json({ error: "Not found" }, { status: 404 });
    const body = typeof answer === "function" ? await answer(request) : answer;
    return body instanceof Response ? body : Response.json(body);
  };

/** `branches.get` for the branch `feature`: what every branch tool reads first. */
const PAGE_PATH = `${REPO}/branches/feature`;
const PAGE = { key: "feature", number: 7, title: "Add rate limits", headRef: "feature" };
const textOf = (result: { content?: unknown }): string =>
  ((result.content as Array<{ text?: string }> | undefined) ?? [])
    .map((part) => part.text ?? "")
    .join("\n");

describe("the endpoint", () => {
  it("tells a caller without a credential where to get one", async () => {
    const site = makeSite();
    const response = await site.fetch(MCP_URL, { method: "POST", body: "{}" });
    expect(response.status).toBe(401);
    const challenge = response.headers.get("www-authenticate")!;
    expect(challenge).toContain(
      `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`,
    );
    expect(challenge).toContain('scope="repo:read repo:write"');
    expect(challenge).not.toContain("error=");
    // A browser-based client must be able to read the challenge.
    expect(response.headers.get("access-control-expose-headers")).toContain("www-authenticate");
    expect(site.apiCalls).toEqual([]);
  });

  it("says a refused credential is invalid, whatever kind it was", async () => {
    const { site, token } = await siteWithToken();
    await site.store.revoke("token-1");
    for (const authorization of [
      `Bearer ${token}`,
      "Bearer iwg_nope",
      "Bearer nonsense",
      "Basic eDp5",
    ]) {
      const response = await site.fetch(MCP_URL, {
        method: "POST",
        headers: { authorization },
        body: "{}",
      });
      expect([authorization, response.status]).toEqual([authorization, 401]);
      expect(response.headers.get("www-authenticate")).toContain('error="invalid_token"');
    }
  });

  it("never takes the session cookie", async () => {
    const site = makeSite();
    const response = await site.fetch(MCP_URL, {
      method: "POST",
      headers: { cookie: "session=alice", origin: ORIGIN, "content-type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(401);
  });

  it("answers any origin, and a preflight without a credential", async () => {
    const { site, token } = await siteWithToken();
    const preflight = await site.fetch(MCP_URL, {
      method: "OPTIONS",
      headers: {
        origin: "https://inspector.example",
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization, content-type, mcp-protocol-version",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
    expect(preflight.headers.get("access-control-allow-headers")).toContain("authorization");
    expect(preflight.headers.get("access-control-allow-headers")).toContain("mcp-protocol-version");
    expect(preflight.headers.get("access-control-allow-credentials")).toBeNull();

    const client = await connect(site, `Bearer ${token}`);
    expect((await client.listTools()).tools.length).toBe(TOOLS.length);
    const malformed = await site.fetch(MCP_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, origin: "not an origin" },
      body: "{}",
    });
    expect(malformed.status).toBe(403);
  });

  it("has nothing to GET or DELETE, and reads only JSON", async () => {
    const { site, token } = await siteWithToken();
    const headers = { authorization: `Bearer ${token}` };
    for (const method of ["GET", "DELETE"]) {
      const response = await site.fetch(MCP_URL, { method, headers });
      expect(response.status).toBe(405);
    }
    const garbled = await site.fetch(MCP_URL, { method: "POST", headers, body: "{not json" });
    expect(garbled.status).toBe(400);
    expect((await garbled.json()).error.code).toBe(-32700);
  });

  it("takes a client's name from its user agent when it gives no other", () => {
    expect(clientNameOf("claude-code/2.1.0 (cli)")).toBe("claude-code");
    expect(clientNameOf("Codex CLI/0.30")).toBe("Codex CLI");
    expect(clientNameOf("node")).toBeNull();
    expect(clientNameOf("Mozilla/5.0 (Macintosh)")).toBeNull();
    expect(clientNameOf(null)).toBeNull();
  });
});

describe.each(["legacy", "modern"] as const)("the %s protocol era", (era) => {
  it("introduces itself and lists every tool with its schemas", async () => {
    const { site, token } = await siteWithToken();
    const client = await connect(site, `Bearer ${token}`, era);
    expect(client.getServerVersion()).toMatchObject({ name: MCP_SERVER_NAME });
    expect(client.getInstructions()).toContain("record_trace");
    // Everything is a branch: no tool, input or description speaks of pull requests.
    expect(client.getInstructions()).not.toMatch(/pull/i);

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual([
      "whoami",
      "list_my_branches",
      "get_branch",
      "get_version_diff",
      "record_trace",
      "list_instructions",
      "mark_instruction_delivered",
      "mark_instruction_answered",
      "mark_revision_done",
      "list_deploy_steps",
      "add_deploy_steps",
      "update_deploy_step",
      "remove_deploy_step",
      "mark_ready_when_checks_pass",
      "list_findings",
      "report_finding",
      "start_work",
      "upload_media",
      "add_preview",
      "list_branch_pages",
      "propose_branch",
      "update_branch_page",
      "set_draft",
      "close_branch_page",
      "reopen_branch_page",
      "list_branch_comments",
      "comment_on_branch",
      "list_review_threads",
      "reply_to_thread",
      "resolve_thread",
      "list_reviews",
      "submit_review",
      "discard_pending_review",
      "dismiss_review",
      "mark_version_reviewed",
      "dismiss_finding",
      "reopen_finding",
      "override_findings",
      "list_review_runs",
      "request_review_run",
      "send_instruction",
      "withdraw_instruction",
      "list_blockers",
      "add_blocker",
      "remove_blocker",
      "get_mergeability",
      "merge_branch",
      "update_branch_from_base",
      "restore_branch",
      "delete_branch",
      "list_t3_environments",
      "list_t3_models",
      "list_t3_threads",
      "set_branch_agent",
      "disconnect_branch_agent",
      "list_crypto_assets",
      "get_hosting",
      "set_hosting_env_var",
      "trigger_hosting_deploy",
    ]);
    for (const tool of tools) {
      expect(tool.name).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(tool.description!.length).toBeGreaterThan(80);
      expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
      expect(tool.outputSchema).toMatchObject({ type: "object" });
      expect(tool.annotations).toMatchObject({ openWorldHint: false });
      expect(JSON.stringify(tool)).not.toMatch(/pull/i);
    }
    const readOnly = tools.filter((tool) => tool.annotations?.readOnlyHint).map((t) => t.name);
    expect(readOnly).toEqual([
      "whoami",
      "list_my_branches",
      "get_branch",
      "get_version_diff",
      "list_instructions",
      "list_deploy_steps",
      "list_findings",
      "list_branch_pages",
      "list_branch_comments",
      "list_review_threads",
      "list_reviews",
      "list_review_runs",
      "list_blockers",
      "get_mergeability",
      "list_t3_environments",
      "list_t3_models",
      "list_t3_threads",
      "list_crypto_assets",
      "get_hosting",
    ]);
    // What cannot simply be put back says so, and nothing else does.
    const destructive = tools
      .filter((tool) => tool.annotations?.destructiveHint)
      .map((t) => t.name);
    expect(destructive).toEqual([
      "discard_pending_review",
      "merge_branch",
      "update_branch_from_base",
      "delete_branch",
    ]);
    // An agent may say whether a reader needs the code, and need not.
    const properties = (schema: unknown): Record<string, any> =>
      (schema as { properties: Record<string, any> }).properties;
    const traceEntry = properties(tools.find((tool) => tool.name === "record_trace")!.inputSchema)[
      "entries"
    ].items;
    const finding = properties(tools.find((tool) => tool.name === "report_finding")!.inputSchema)[
      "findings"
    ].items;
    for (const item of [traceEntry, finding]) {
      expect(item.properties["needs_code"]).toMatchObject({ type: "boolean" });
      expect(item.properties["needs_code"].description).toContain(
        "Defaults to true when a line is given, false otherwise.",
      );
      expect(item.required).not.toContain("needs_code");
    }
    // Listing asks the forge nothing.
    expect(site.apiCalls).toEqual([]);
  });

  it("calls a tool with the caller's credential and nothing else of the request", async () => {
    const { site, token } = await siteWithToken({
      api: apiOf({ "GET /api/session": { user: { username: "alice", displayName: "Alice" } } }),
    });
    const client = await connect(site, `Bearer ${token}`, era);
    const result = await client.callTool({ name: "whoami", arguments: {} });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({
      kind: "user",
      username: "alice",
      display_name: "Alice",
      user_id: "alice",
      scopes: ["repo:read", "repo:write"],
      can_write: true,
      repository_id: null,
      ci_run_id: null,
    });
    expect(JSON.parse(textOf(result))).toEqual(result.structuredContent);
    expect(site.apiCalls).toHaveLength(1);
    const call = site.apiCalls[0]!;
    expect(call.url).toBe(`${ORIGIN}/api/session`);
    expect(call.headers.get("authorization")).toBe(`Bearer ${token}`);
    expect(call.headers.get("cookie")).toBeNull();
    expect(call.headers.get("origin")).toBeNull();
  });

  it("refuses arguments that do not fit a tool's schema, before the forge is asked", async () => {
    const { site, token } = await siteWithToken();
    const client = await connect(site, `Bearer ${token}`, era);
    const attempt = async (name: string, args: Record<string, unknown>) => {
      try {
        const result = await client.callTool({ name, arguments: args });
        return result.isError === true;
      } catch {
        return true;
      }
    };
    expect(
      await attempt("record_trace", { repository: "acme/infra", branch: "x", entries: [] }),
    ).toBe(true);
    expect(
      await attempt("record_trace", {
        repository: "acme/infra",
        branch: "x",
        entries: [{ kind: "rumour", body: "b" }],
      }),
    ).toBe(true);
    expect(await attempt("get_branch", { repository: "acme/infra", surprise: 1 })).toBe(true);
    expect(await attempt("no_such_tool", {})).toBe(true);
    expect(site.apiCalls).toEqual([]);
  });
});

describe("add_preview", () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
  const DOCUMENT = "<!doctype html><h1>Billing</h1>";

  const site = async (uploads?: SiteOptions["uploads"]) => {
    const bodies: unknown[] = [];
    const made = await siteWithToken({
      ...(uploads ? { uploads } : {}),
      api: async (request) => {
        const body = (await request.json()) as {
          entries: Array<{ media: Array<Record<string, unknown>> }>;
        };
        bodies.push(body);
        // The API answers each piece resolved: a document gets its address.
        const media = body.entries[0]!.media.map((piece) => ({
          kind: piece["html"] ? "html" : "image",
          url: piece["html"] ? "/-/previews/r/d.html" : piece["url"],
          alt: piece["alt"],
          caption: piece["caption"] ?? null,
        }));
        return Response.json({ entries: [{ id: "entry-1", kind: "preview", media }] });
      },
    });
    const client = await connect(made.site, `Bearer ${made.token}`, "modern");
    return { ...made, client, bodies };
  };

  it("uploads each file, then records one preview entry with every piece in order", async () => {
    const uploaded: Request[] = [];
    const {
      site: made,
      client,
      bodies,
      token,
    } = await site(async (request) => {
      uploaded.push(request.clone());
      const name = new URL(request.url).searchParams.get("name");
      return Response.json({ url: `/-/uploads/r/${name}`, kind: "image" }, { status: 201 });
    });
    const result = await client.callTool({
      name: "add_preview",
      arguments: {
        repository: "acme/infra",
        branch: "refs/heads/feature",
        body: "The Billing tab, before and after.",
        agent_name: "Claude Code",
        items: [
          { content_base64: base64(PNG), name: "after.png", alt: "The new tab", caption: "After" },
          { url: "/-/uploads/r/before.png", alt: "The page without it" },
          { html: DOCUMENT, alt: "The tab in its three states" },
        ],
      },
    });
    expect(result.isError).toBeFalsy();
    expect(uploaded).toHaveLength(1);
    expect(uploaded[0]!.url).toBe(`${ORIGIN}/acme/infra/uploads?name=after.png`);
    expect(uploaded[0]!.headers.get("authorization")).toBe(`Bearer ${token}`);
    expect(new Uint8Array(await uploaded[0]!.arrayBuffer())).toEqual(PNG);
    expect(
      made.apiCalls.map((request) => `${request.method} ${new URL(request.url).pathname}`),
    ).toEqual(["POST /api/repos/acme/infra/traces"]);
    expect(bodies).toEqual([
      {
        branch: "feature",
        agent: { kind: "mcp", name: "Claude Code" },
        entries: [
          {
            kind: "preview",
            body: "The Billing tab, before and after.",
            media: [
              { url: "/-/uploads/r/after.png", alt: "The new tab", caption: "After" },
              { url: "/-/uploads/r/before.png", alt: "The page without it" },
              { html: DOCUMENT, alt: "The tab in its three states" },
            ],
          },
        ],
      },
    ]);
    expect(result.structuredContent).toMatchObject({
      recorded: 3,
      branch: "feature",
      media: [
        { kind: "image", url: "/-/uploads/r/after.png", alt: "The new tab", caption: "After" },
        { kind: "image", url: "/-/uploads/r/before.png" },
        { kind: "html", url: "/-/previews/r/d.html" },
      ],
    });
    expect((result.structuredContent as { next: string }).next).toContain("next push");
  });

  it("refuses a bad item before anything is uploaded or recorded", async () => {
    let uploads = 0;
    const { site: made, client } = await site(async () => {
      uploads += 1;
      return Response.json({ url: "/-/uploads/r/x.png" }, { status: 201 });
    });
    const good = { content_base64: base64(PNG), name: "a.png", alt: "The page" };
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ alt: "Nothing to show" }, "Item 2: give exactly one of"],
      [{ url: "/-/uploads/r/a.png", html: DOCUMENT, alt: "Both" }, "Item 2: give exactly one of"],
      [{ content_base64: "not base64!", alt: "Broken" }, "Item 2: `content_base64` is not valid"],
    ];
    for (const [bad, sentence] of cases) {
      const result = await client.callTool({
        name: "add_preview",
        arguments: { repository: "acme/infra", branch: "feature", items: [good, bad] },
      });
      expect(result.isError, sentence).toBe(true);
      expect(textOf(result)).toContain(sentence);
    }
    expect(uploads).toBe(0);
    expect(made.apiCalls).toEqual([]);
  });

  it("says why the forge refused a file, and which", async () => {
    const { client } = await site(async () =>
      Response.json({ error: "Attach a PNG ... image" }, { status: 415 }),
    );
    const result = await client.callTool({
      name: "add_preview",
      arguments: {
        repository: "acme/infra",
        branch: "feature",
        items: [{ content_base64: base64(PNG), alt: "The page" }],
      },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("Item 1: Attach a PNG ... image.");
  });

  it("takes documents and files already uploaded on a server with no upload route", async () => {
    const { client, bodies } = await site();
    const shown = await client.callTool({
      name: "add_preview",
      arguments: {
        repository: "acme/infra",
        branch: "feature",
        items: [{ html: DOCUMENT, alt: "The tab" }],
      },
    });
    expect(shown.isError).toBeFalsy();
    expect(bodies).toHaveLength(1);
    const refused = await client.callTool({
      name: "add_preview",
      arguments: {
        repository: "acme/infra",
        branch: "feature",
        items: [{ content_base64: base64(PNG), alt: "The page" }],
      },
    });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain("not available on this server");
  });
});

describe("upload_media", () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

  it("posts the bytes to the upload route with the caller's credential and answers the Markdown", async () => {
    const seen: Request[] = [];
    const { site, token } = await siteWithToken({
      uploads: async (request) => {
        seen.push(request.clone());
        return Response.json(
          {
            url: "/-/uploads/r/x.png",
            absoluteUrl: `${ORIGIN}/-/uploads/r/x.png`,
            markdown: "![shot](/-/uploads/r/x.png)",
            kind: "image",
            type: "image/png",
            size: PNG.byteLength,
          },
          { status: 201 },
        );
      },
    });
    const client = await connect(site, `Bearer ${token}`, "modern");
    const result = await client.callTool({
      name: "upload_media",
      arguments: { repository: "acme/infra", content_base64: base64(PNG), name: "shot.png" },
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      markdown: "![shot](/-/uploads/r/x.png)",
      url: "/-/uploads/r/x.png",
      kind: "image",
    });
    expect(seen).toHaveLength(1);
    const call = seen[0]!;
    expect(call.method).toBe("POST");
    expect(call.url).toBe(`${ORIGIN}/acme/infra/uploads?name=shot.png`);
    expect(call.headers.get("authorization")).toBe(`Bearer ${token}`);
    expect(call.headers.get("cookie")).toBeNull();
    expect(call.headers.get("content-length")).toBe(String(PNG.byteLength));
    expect(new Uint8Array(await call.arrayBuffer())).toEqual(PNG);
    // Nothing went through the JSON API.
    expect(site.apiCalls).toEqual([]);
  });

  it("says why the forge refused the file", async () => {
    const { site, token } = await siteWithToken({
      uploads: async () => Response.json({ error: "Attach a PNG ... image" }, { status: 415 }),
    });
    const client = await connect(site, `Bearer ${token}`, "modern");
    const result = await client.callTool({
      name: "upload_media",
      arguments: { repository: "acme/infra", content_base64: base64(PNG) },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("Uploading: Attach a PNG ... image.");
  });

  it("refuses what is not base64 before the forge is asked", async () => {
    let asked = false;
    const { site, token } = await siteWithToken({
      uploads: async () => {
        asked = true;
        return new Response(null, { status: 500 });
      },
    });
    const client = await connect(site, `Bearer ${token}`, "modern");
    const result = await client.callTool({
      name: "upload_media",
      arguments: { repository: "acme/infra", content_base64: "not base64!" },
    });
    expect(result.isError).toBe(true);
    expect(asked).toBe(false);
  });
});

describe("who a trace says wrote it", () => {
  const recorded = async (era: Era, headers: Record<string, string> = {}) => {
    let agent: unknown;
    const { site, token } = await siteWithToken({
      api: apiOf({
        [`POST ${REPO}/traces`]: async (request: Request) => {
          agent = ((await request.json()) as { agent: unknown }).agent;
          return { entries: [] };
        },
      }),
    });
    const client = await connect(site, `Bearer ${token}`, era, headers);
    await client.callTool({
      name: "record_trace",
      arguments: {
        repository: "acme/infra",
        branch: "feature",
        entries: [{ kind: "step", body: "did it" }],
      },
    });
    return agent;
  };

  it("is the client's own name where the protocol carries it on every request", async () => {
    expect(await recorded("modern")).toEqual({ kind: "mcp", name: "test-agent" });
  });

  it("is the user agent's, or nothing in particular, where it does not", async () => {
    expect(await recorded("legacy", { "user-agent": "claude-code/2.1.0" })).toEqual({
      kind: "mcp",
      name: "claude-code",
    });
    expect(await recorded("legacy")).toEqual({ kind: "mcp", name: "MCP client" });
  });
});

describe("the tools", () => {
  const setup = async (table: Parameters<typeof apiOf>[0], options: SiteOptions = {}) => {
    const { site, token } = await siteWithToken({ ...options, api: apiOf(table) });
    // An earlier-era client says who it is once, at `initialize`; a stateless
    // server hears it again only in the `User-Agent`.
    const client = await connect(site, `Bearer ${token}`, "legacy", {
      "user-agent": "test-agent/1.0.0",
    });
    // The client then checks every structured answer against the tool's output schema.
    await client.listTools();
    const call = async (name: string, args: Record<string, unknown>) =>
      client.callTool({ name, arguments: args });
    const sent = () =>
      site.apiCalls.map((request) => {
        const url = new URL(request.url);
        return `${request.method} ${url.pathname}${url.search}`;
      });
    return { site, call, sent };
  };

  it("whoami says what a read-only token, an API key and a CI job are", async () => {
    const job: Principal = {
      kind: "job",
      repositoryId: "repo-1",
      write: false,
      runId: "run-9",
      workspaceId: null,
    };
    const key: Principal = {
      kind: "api-key",
      apiKeyId: "key-1",
      organizationId: "org-1",
      userId: "alice",
      permissions: ["git:read"],
    };
    const site = makeSite({
      principals: new Map<string, Principal>([
        ["Bearer job", job],
        ["Bearer key", key],
      ]),
    });
    expect(
      (await (await connect(site, "Bearer job")).callTool({ name: "whoami", arguments: {} }))
        .structuredContent,
    ).toMatchObject({ kind: "ci_job", repository_id: "repo-1", ci_run_id: "run-9" });
    expect(
      (await (await connect(site, "Bearer key")).callTool({ name: "whoami", arguments: {} }))
        .structuredContent,
    ).toMatchObject({ kind: "api_key", scopes: ["git:read"], can_write: false });
    // Neither needed the API to say who it is.
    expect(site.apiCalls).toEqual([]);

    const readOnly = await siteWithToken(
      { api: apiOf({ "GET /api/session": { user: { username: "alice" } } }) },
      ["repo:read"],
    );
    const nameless = await siteWithToken({
      api: apiOf({ "GET /api/session": { user: { username: null, displayName: "New" } } }),
    });
    expect(
      (
        await (
          await connect(nameless.site, `Bearer ${nameless.token}`)
        ).callTool({ name: "whoami", arguments: {} })
      ).structuredContent,
    ).toMatchObject({ kind: "user", username: null, can_write: false, note: /username/ });
    const client = await connect(readOnly.site, `Bearer ${readOnly.token}`);
    expect(
      (await client.callTool({ name: "whoami", arguments: {} })).structuredContent,
    ).toMatchObject({ kind: "user", scopes: ["repo:read"], can_write: false });
  });

  it("whoami says an agent's token is for one branch", async () => {
    const agent: Principal = {
      kind: "job",
      repositoryId: "repo-1",
      write: true,
      runId: "agent:alice",
      workspaceId: null,
      agentRef: "refs/heads/work/add-rate-limits",
    };
    const site = makeSite({ principals: new Map<string, Principal>([["Bearer agent", agent]]) });
    expect(
      (await (await connect(site, "Bearer agent")).callTool({ name: "whoami", arguments: {} }))
        .structuredContent,
    ).toMatchObject({
      kind: "agent",
      can_write: true,
      repository_id: "repo-1",
      branch: "work/add-rate-limits",
      ci_run_id: null,
    });
  });

  it("answers one tools/call sent alone, as a thread without the tools loaded sends it", async () => {
    const agent: Principal = {
      kind: "job",
      repositoryId: "repo-1",
      write: true,
      runId: "agent:alice",
      workspaceId: null,
      agentRef: "refs/heads/feature",
    };
    let recorded: Record<string, unknown> | undefined;
    const site = makeSite({
      principals: new Map<string, Principal>([["Bearer agent", agent]]),
      api: apiOf({
        [`POST ${REPO}/traces`]: async (request: Request) => {
          recorded = (await request.json()) as Record<string, unknown>;
          return { entries: [{ id: "t1", kind: "decision" }] };
        },
      }),
    });
    // No `initialize`, no session: the request `curl` makes from the prompt's example.
    const response = await site.fetch(MCP_URL, {
      method: "POST",
      headers: {
        authorization: "Bearer agent",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "record_trace",
          arguments: {
            repository: "acme/infra",
            branch: "feature",
            agent_name: "Claude Code",
            entries: [
              {
                kind: "decision",
                body: "Kept the retry in the client.",
                anchors: [{ path: "src/client.ts", start_line: 40, end_line: 58 }],
                needs_code: true,
              },
            ],
          },
        },
      }),
    });
    expect(response.status).toBe(200);
    const answer = (await response.json()) as {
      result?: { structuredContent?: Record<string, unknown>; isError?: boolean };
    };
    expect(answer.result?.isError ?? false).toBe(false);
    expect(answer.result?.structuredContent).toMatchObject({ recorded: 1, branch: "feature" });
    expect(recorded).toMatchObject({
      branch: "feature",
      agent: { kind: "mcp", name: "Claude Code" },
      entries: [
        {
          kind: "decision",
          needsCode: true,
          anchors: [{ path: "src/client.ts", startLine: 40, endLine: 58 }],
        },
      ],
    });
    // The API call carries the same credential and nothing else of the request.
    expect(site.apiCalls[0]!.headers.get("authorization")).toBe("Bearer agent");
  });

  it("list_my_branches reads the inbox", async () => {
    const inbox = {
      items: [{ repository: { owner: "acme", name: "infra" }, key: "feature", branch: "feature" }],
      nextCursor: "next",
    };
    const { call, sent } = await setup({ "GET /api/review/inbox": inbox });
    const result = await call("list_my_branches", { limit: 5, cursor: "abc" });
    expect(result.structuredContent).toEqual(inbox);
    expect(sent()).toEqual(["GET /api/review/inbox?limit=5&cursor=abc"]);
  });

  it("get_branch reads the branch's page, its state and its versions", async () => {
    const { call, sent } = await setup({
      [`GET ${PAGE_PATH}`]: {
        key: "feature",
        number: 7,
        title: "Add rate limits",
        body: "The ask",
        state: "open",
        draft: true,
        baseRef: "main",
        headRef: "feature",
        headOid: "a".repeat(40),
        mergeability: { state: "clean", blockers: [] },
        viewer: { canMerge: true },
      },
      [`GET ${PAGE_PATH}/branch-state`]: { state: "agent_working", openInstructions: 2 },
      [`GET ${PAGE_PATH}/versions`]: {
        branch: "feature",
        versions: [{ number: 1 }, { number: 2 }],
        latest: 2,
      },
    });
    const result = await call("get_branch", { repository: "acme/infra", branch: "feature" });
    expect(result.structuredContent).toEqual({
      url: `${ORIGIN}/acme/infra/branches/feature`,
      key: "feature",
      // What an agent needs of the page, not its whole view.
      page: {
        key: "feature",
        title: "Add rate limits",
        body: "The ask",
        state: "open",
        draft: true,
        baseRef: "main",
        headRef: "feature",
        headOid: "a".repeat(40),
      },
      state: { state: "agent_working", openInstructions: 2 },
      versions: [{ number: 1 }, { number: 2 }],
      latestVersion: 2,
    });
    expect(sent()[0]).toBe(`GET ${PAGE_PATH}`);
    expect(sent().slice(1).sort()).toEqual([
      `GET ${PAGE_PATH}/branch-state`,
      `GET ${PAGE_PATH}/versions`,
    ]);
    expect(JSON.stringify(result)).not.toMatch(/pull/i);
  });

  it("goes on by the page's own key, and says so when a branch has no page", async () => {
    // A fork's branch proposed here: the key is one segment of the path, its slashes encoded.
    const fork = await setup({
      [`GET ${REPO}/branches/bob%2Finfra%3Afeature%2Fa`]: {
        key: "bob/infra:feature/a",
        headRef: "feature/a",
      },
      [`GET ${REPO}/branches/bob%2Finfra%3Afeature%2Fa/findings`]: {
        findings: [],
        tally: { open: 0 },
      },
    });
    const found = await fork.call("list_findings", {
      repository: "acme/infra",
      branch: "bob/infra:feature/a",
    });
    expect(found.structuredContent).toMatchObject({ branch: "bob/infra:feature/a" });
    expect(fork.sent()).toEqual([
      `GET ${REPO}/branches/bob%2Finfra%3Afeature%2Fa`,
      `GET ${REPO}/branches/bob%2Finfra%3Afeature%2Fa/findings`,
    ]);

    const none = await setup({});
    const missing = await none.call("get_branch", { repository: "acme/infra", branch: "feature" });
    expect(missing.isError).toBe(true);
    expect(textOf(missing)).toContain("has no page");
    expect(textOf(missing)).toContain("start_work");
    const neither = await none.call("get_branch", { repository: "acme/infra" });
    expect(neither.isError).toBe(true);
  });

  it("get_version_diff maps its modes onto the diff's `from`", async () => {
    const diff = { files: [], nextCursor: null, exact: true };
    const { call, sent } = await setup({
      [`GET ${PAGE_PATH}`]: PAGE,
      [`GET ${PAGE_PATH}/versions/latest/diff`]: diff,
      [`GET ${PAGE_PATH}/versions/3/diff`]: diff,
    });
    const base = { repository: "acme/infra", branch: "feature" };
    expect((await call("get_version_diff", base)).structuredContent).toEqual(diff);
    await call("get_version_diff", { ...base, version: 3, mode: "step", path: "src/a.ts" });
    await call("get_version_diff", { ...base, version: 3, mode: "since", since_version: 1 });
    expect(sent().filter((line) => line !== `GET ${PAGE_PATH}`)).toEqual([
      `GET ${PAGE_PATH}/versions/latest/diff?from=base`,
      `GET ${PAGE_PATH}/versions/3/diff?from=previous&path=src%2Fa.ts`,
      `GET ${PAGE_PATH}/versions/3/diff?from=1`,
    ]);
    const incomplete = await call("get_version_diff", { ...base, mode: "since" });
    expect(textOf(incomplete)).toContain("since_version");
  });

  it("record_trace sends the entries as the API takes them and answers what was kept", async () => {
    let received: any;
    const { call, sent } = await setup({
      [`POST ${REPO}/traces`]: async (request: Request) => {
        received = await request.json();
        return {
          entries: received.entries.map((entry: any, i: number) => ({ id: `e${i}`, ...entry })),
        };
      },
    });
    const result = await call("record_trace", {
      repository: "https://git.example.test/acme/infra.git",
      branch: "refs/heads/feature",
      session: "thread-42",
      entries: [
        { kind: "ask", body: "Add rate limits" },
        {
          kind: "decision",
          body: "Count by principal",
          anchors: [{ path: "src/http/admission.ts", start_line: 10, end_line: 20 }],
          needs_code: false,
        },
        {
          kind: "step",
          body: "Moved the counter",
          anchors: [{ path: "src/http/admission.ts" }],
          needs_code: true,
        },
        {
          kind: "evidence",
          body: "The suite passes",
          evidence: { command: "pnpm test", exit_code: 0, output: "42 passed", ci_run_id: "run-1" },
        },
      ],
    });
    expect(result.isError).toBeFalsy();
    expect(sent()).toEqual([`POST ${REPO}/traces`]);
    expect(received).toEqual({
      branch: "feature",
      // The client's own name, since the agent gave none.
      agent: { kind: "mcp", name: "test-agent", sessionRef: "thread-42" },
      entries: [
        { kind: "ask", body: "Add rate limits" },
        {
          kind: "decision",
          body: "Count by principal",
          needsCode: false,
          anchors: [{ path: "src/http/admission.ts", startLine: 10, endLine: 20 }],
        },
        {
          kind: "step",
          body: "Moved the counter",
          needsCode: true,
          anchors: [{ path: "src/http/admission.ts" }],
        },
        {
          kind: "evidence",
          body: "The suite passes",
          evidence: { command: "pnpm test", exitCode: 0, output: "42 passed", ciRunId: "run-1" },
        },
      ],
    });
    // Left out, it is not sent: the forge decides.
    expect("needsCode" in received.entries[0]).toBe(false);
    expect(result.structuredContent).toMatchObject({ recorded: 4, branch: "feature" });
    expect((result.structuredContent as any).next).toContain("next push");

    await call("record_trace", {
      repository: "acme/infra",
      branch: "feature",
      agent_name: "Codex",
      entries: [{ kind: "step", body: "did it" }],
    });
    expect(received.agent).toEqual({ kind: "mcp", name: "Codex" });
  });

  it("the instruction tools list what is open and mark it", async () => {
    const instructions = [
      { id: "i1", status: "queued", body: "Rename it" },
      { id: "i2", status: "delivered", body: "Add a test" },
      { id: "i3", status: "answered", body: "Done before" },
    ];
    const bodies: unknown[] = [];
    const marked = async (request: Request) => {
      bodies.push(await request.json());
      return { id: "i1", status: "delivered" };
    };
    const { call, sent } = await setup({
      [`GET ${PAGE_PATH}`]: PAGE,
      [`GET ${PAGE_PATH}/instructions`]: { instructions },
      [`PUT ${PAGE_PATH}/instructions/i1/delivered`]: marked,
      [`PUT ${PAGE_PATH}/instructions/i1/answered`]: marked,
    });
    const base = { repository: "acme/infra", branch: "feature" };
    const open = await call("list_instructions", base);
    expect(open.structuredContent).toEqual({
      branch: "feature",
      instructions: instructions.slice(0, 2),
    });
    expect((await call("list_instructions", { ...base, status: "all" })).structuredContent).toEqual(
      {
        branch: "feature",
        instructions,
      },
    );
    await call("list_instructions", { ...base, status: "answered" });
    expect(
      (await call("mark_instruction_delivered", { ...base, instruction_id: "i1" }))
        .structuredContent,
    ).toEqual({ instruction: { id: "i1", status: "delivered" } });
    const answeredPending = await call("mark_instruction_answered", {
      ...base,
      instruction_id: "i1",
    });
    expect(answeredPending.structuredContent).toMatchObject({
      instruction: { id: "i1", status: "delivered" },
    });
    const answeredNamed = await call("mark_instruction_answered", {
      ...base,
      instruction_id: "i1",
      version: 4,
    });
    expect(answeredNamed.structuredContent).toMatchObject({
      instruction: { id: "i1", status: "delivered" },
    });
    expect(sent().filter((line) => line !== `GET ${PAGE_PATH}`)).toEqual([
      `GET ${PAGE_PATH}/instructions`,
      `GET ${PAGE_PATH}/instructions`,
      `GET ${PAGE_PATH}/instructions?status=answered`,
      `PUT ${PAGE_PATH}/instructions/i1/delivered`,
      `PUT ${PAGE_PATH}/instructions/i1/answered`,
      `PUT ${PAGE_PATH}/instructions/i1/answered`,
    ]);
    expect(bodies).toEqual([{ via: "mcp" }, {}, { version: 4 }]);
  });

  it("mark_revision_done posts a no-push version and reports what was settled", async () => {
    const bodies: unknown[] = [];
    const { call, sent } = await setup({
      [`GET ${PAGE_PATH}`]: PAGE,
      [`POST ${PAGE_PATH}/versions/complete`]: async (request: Request) => {
        bodies.push(await request.json());
        return {
          version: { number: 4, tipOid: "a".repeat(40), previousOid: "a".repeat(40) },
          settledTraces: 2,
          settledInstructions: 1,
          remainingOpenInstructions: 0,
        };
      },
    });
    const result = await call("mark_revision_done", {
      repository: "acme/infra",
      branch: "feature",
      agent_name: "Claude Code",
      session: "thread-1",
    });
    expect(result.structuredContent).toMatchObject({
      version: { number: 4 },
      settledTraces: 2,
      settledInstructions: 1,
      remainingOpenInstructions: 0,
    });
    expect((result.structuredContent as Record<string, unknown>)["next"]).toContain(
      "Recorded v4 without a push",
    );
    expect(sent().filter((line) => line !== `GET ${PAGE_PATH}`)).toEqual([
      `POST ${PAGE_PATH}/versions/complete`,
    ]);
    expect(bodies).toEqual([
      { agent: { kind: "mcp", name: "Claude Code", sessionRef: "thread-1" } },
    ]);
  });

  it("mark_instruction_answered hints mark_revision_done when no version is given", async () => {
    const { call } = await setup({
      [`GET ${PAGE_PATH}`]: PAGE,
      [`PUT ${PAGE_PATH}/instructions/i1/answered`]: {
        id: "i1",
        status: "answered",
        answeredInVersion: null,
      },
    });
    const result = await call("mark_instruction_answered", {
      repository: "acme/infra",
      branch: "feature",
      instruction_id: "i1",
    });
    expect((result.structuredContent as Record<string, unknown>)["next"]).toContain(
      "mark_revision_done",
    );
  });

  it("mark_ready_when_checks_pass asks for the branch's page, and withdraws", async () => {
    const bodies: unknown[] = [];
    const asked = async (request: Request) => {
      const body = (await request.json()) as { enabled: boolean };
      bodies.push(body);
      return { key: "feature", title: "Feature", draft: true, readyWhenChecksPass: body.enabled };
    };
    const { call, sent } = await setup({
      [`GET ${PAGE_PATH}`]: PAGE,
      [`PUT ${PAGE_PATH}/ready-when-checks-pass`]: asked,
    });
    const base = { repository: "acme/infra", branch: "feature" };
    const result = await call("mark_ready_when_checks_pass", base);
    expect(result.structuredContent).toMatchObject({
      page: { key: "feature", draft: true, readyWhenChecksPass: true },
    });
    expect((result.structuredContent as any).url).toContain("/branches/feature");
    // The trace could not be read here, so there is nothing to say about previews.
    expect(result.structuredContent).not.toHaveProperty("preview");
    await call("mark_ready_when_checks_pass", { ...base, enabled: false });
    expect(sent().filter((line) => line !== `GET ${PAGE_PATH}`)).toEqual([
      `GET ${REPO}/traces?branch=feature&kind=preview&limit=1`,
      `PUT ${PAGE_PATH}/ready-when-checks-pass`,
      `PUT ${PAGE_PATH}/ready-when-checks-pass`,
    ]);
    expect(bodies).toEqual([{ enabled: true }, { enabled: false }]);
  });

  it("mark_ready_when_checks_pass asks for a preview when the change shows on screen and has none", async () => {
    const ready = { key: "feature", title: "Feature", draft: true, readyWhenChecksPass: true };
    const diffPath = `${PAGE_PATH}/versions/latest/diff?from=base&context=0&limit=100`;
    const files = (...paths: string[]) => ({ files: paths.map((path) => ({ path })) });
    const answer = async (previews: number, diff: unknown) => {
      const { call, sent } = await setup({
        [`GET ${PAGE_PATH}`]: PAGE,
        [`GET ${REPO}/traces`]: {
          items: Array.from({ length: previews }, () => ({ kind: "preview" })),
          nextCursor: null,
        },
        [`GET ${PAGE_PATH}/versions/latest/diff`]: diff,
        [`PUT ${PAGE_PATH}/ready-when-checks-pass`]: ready,
      });
      const result = await call("mark_ready_when_checks_pass", {
        repository: "acme/infra",
        branch: "feature",
      });
      expect(result.isError).toBeFalsy();
      return { content: result.structuredContent as Record<string, unknown>, sent: sent() };
    };

    const shown = await answer(0, files("web/src/Settings.tsx", "web/src/app.css", "src/db.ts"));
    expect(shown.content["preview"]).toContain("2 files");
    expect(shown.content["preview"]).toContain("web/src/Settings.tsx, web/src/app.css");
    expect(shown.content["preview"]).toContain("add_preview");
    expect(shown.sent).toContain(`GET ${diffPath}`);

    // Nothing a person sees changed, or it is already shown: nothing is said.
    expect((await answer(0, files("src/db.ts", "README.md"))).content).not.toHaveProperty(
      "preview",
    );
    const already = await answer(1, files("web/src/Settings.tsx"));
    expect(already.content).not.toHaveProperty("preview");
    expect(already.sent).not.toContain(`GET ${diffPath}`);

    // An agent's branch token is not shown its diff: it is reminded all the same, in words that fit either case.
    const refused = await answer(0, () => Response.json({ error: "Forbidden" }, { status: 403 }));
    expect(refused.content["preview"]).toContain("If the change can be seen");
    expect(refused.content["preview"]).toContain("add_preview");
  });

  it("add_blocker, list_blockers and remove_blocker name threads in either repository", async () => {
    const blocks = { blockedBy: [], blocking: [], openBlockers: 1, hiddenOpenBlockers: 0 };
    const bodies: unknown[] = [];
    const { call, sent } = await setup({
      [`GET ${PAGE_PATH}`]: PAGE,
      [`POST ${REPO}/issues/7/blocks`]: async (request: Request) => {
        bodies.push(await request.json());
        return blocks;
      },
      [`GET ${REPO}/issues/12/blocks`]: blocks,
      [`DELETE ${REPO}/issues/7/blocks/link-1`]: blocks,
    });
    const base = { repository: "acme/infra", branch: "feature" };
    await call("add_blocker", {
      ...base,
      blocker_repository: "acme/api",
      blocker_branch: "schema",
    });
    await call("add_blocker", { ...base, blocker_issue: 3 });
    expect(bodies).toEqual([{ repository: "acme/api", branch: "schema" }, { number: 3 }]);
    expect(
      (await call("list_blockers", { repository: "acme/infra", issue: 12 })).structuredContent,
    ).toEqual(blocks);
    await call("remove_blocker", { ...base, block_id: "link-1" });
    expect(sent().filter((line) => line.startsWith("POST") || line.startsWith("DELETE"))).toEqual([
      `POST ${REPO}/issues/7/blocks`,
      `POST ${REPO}/issues/7/blocks`,
      `DELETE ${REPO}/issues/7/blocks/link-1`,
    ]);
  });

  it("list_crypto_assets reads the inventory through the API", async () => {
    const asset = { key: "ca1_x", path: "src/keys.ts", line: 2, algorithm: "RSA" };
    const scan = { id: "s1", status: "done", commitOid: "a".repeat(40) };
    const { call, sent } = await setup({
      "GET /api/repos/acme/infra/crypto": { scan, counts: { total: 1 }, latestScan: null },
      "GET /api/repos/acme/infra/crypto/assets": { items: [asset], nextCursor: "50" },
    });
    const result = await call("list_crypto_assets", {
      repository: "acme/infra",
      status: "vulnerable",
      path: "src/",
    });
    expect(result.structuredContent).toEqual({
      assets: [asset],
      nextCursor: "50",
      counts: { total: 1 },
      scan,
    });
    expect(sent().sort()).toEqual([
      "GET /api/repos/acme/infra/crypto",
      "GET /api/repos/acme/infra/crypto/assets?status=vulnerable&path=src%2F&limit=50",
    ]);
  });

  it("list_findings and report_finding speak the findings API", async () => {
    let reported: any;
    const finding = { id: "f1", severity: "must_fix", title: "Unbounded read" };
    const { call, sent } = await setup({
      [`GET ${PAGE_PATH}`]: PAGE,
      [`GET ${PAGE_PATH}/findings`]: {
        findings: [finding],
        tally: { found: 1, mustFixOpen: 1 },
      },
      [`POST ${PAGE_PATH}/findings`]: async (request: Request) => {
        reported = await request.json();
        return { findings: [finding] };
      },
    });
    const base = { repository: "acme/infra", branch: "feature" };
    expect(
      (await call("list_findings", { ...base, status: "open", version: 2 })).structuredContent,
    ).toEqual({ branch: "feature", findings: [finding], tally: { found: 1, mustFixOpen: 1 } });
    const result = await call("report_finding", {
      ...base,
      reviewer: "security",
      version: 2,
      complete: true,
      findings: [
        {
          severity: "must_fix",
          title: "Unbounded read",
          body: "The body is read whole.",
          path: "src/http.ts",
          start_line: 12,
          end_line: 14,
          needs_code: true,
          evidence: [{ kind: "code", text: "await request.text()" }],
        },
        { severity: "note", title: "Named oddly" },
      ],
    });
    expect(result.structuredContent).toEqual({ branch: "feature", findings: [finding] });
    expect(reported).toEqual({
      reviewerKind: "security",
      version: 2,
      complete: true,
      findings: [
        {
          severity: "must_fix",
          title: "Unbounded read",
          body: "The body is read whole.",
          path: "src/http.ts",
          startLine: 12,
          endLine: 14,
          needsCode: true,
          evidence: [{ kind: "code", text: "await request.text()" }],
        },
        { severity: "note", title: "Named oddly" },
      ],
    });
    expect(sent().filter((line) => line !== `GET ${PAGE_PATH}`)).toEqual([
      `GET ${PAGE_PATH}/findings?status=open&version=2`,
      `POST ${PAGE_PATH}/findings`,
    ]);
  });

  it("start_work makes the branch and its page, and says what to do next", async () => {
    let asked: any;
    const { call } = await setup({
      [`POST ${REPO}/work`]: async (request: Request) => {
        asked = await request.json();
        return {
          page: { key: "work/add-rate-limits", number: 12, title: "Add rate limits" },
          branch: "work/add-rate-limits",
          agent: { kind: "mcp" },
        };
      },
    });
    const result = await call("start_work", {
      repository: "acme/infra",
      ask: "Add rate limits to the API",
      base: "main",
      session: "thread-42",
    });
    expect(asked).toEqual({
      ask: "Add rate limits to the API",
      base: "main",
      agent: { kind: "mcp", displayName: "test-agent", externalRefs: { session: "thread-42" } },
    });
    expect(result.structuredContent).toMatchObject({
      branch: "work/add-rate-limits",
      key: "work/add-rate-limits",
      url: `${ORIGIN}/acme/infra/branches/work/add-rate-limits`,
      page: { key: "work/add-rate-limits", title: "Add rate limits" },
    });
    expect((result.structuredContent as any).next).toContain("git switch work/add-rate-limits");

    // An issue is passed on as the number it is, with no ask of the agent's own.
    await call("start_work", { repository: "acme/infra", issue: 7 });
    expect(asked).toEqual({
      issue: 7,
      agent: { kind: "mcp", displayName: "test-agent" },
    });
  });

  /**
   * A table entry that keeps what it was sent (`METHOD path?query` and the
   * JSON body) and answers `answer`.
   */
  const recorder = () => {
    const log: Array<{ line: string; body: unknown }> = [];
    const answering =
      (answer: unknown = { ok: true }) =>
      async (request: Request) => {
        const url = new URL(request.url);
        const text = await request.text();
        log.push({
          line: `${request.method} ${url.pathname}${url.search}`,
          body: text === "" ? undefined : JSON.parse(text),
        });
        return answer;
      };
    return { log, answering };
  };

  /** A branch page as `branches.get` answers it, with what the page tools read from it. */
  const FULL_PAGE = {
    ...PAGE,
    state: "open",
    draft: false,
    baseRef: "main",
    headOid: "a".repeat(40),
    headRefExists: true,
    crossRepository: false,
    mergeability: { defaultMethod: "squash" },
    viewer: { pendingReviewId: null },
  };

  it("edits, drafts, closes and reopens a branch page, and lists a repository's pages", async () => {
    const { log, answering } = recorder();
    const edited = { ...FULL_PAGE, title: "Rate limits", draft: true, state: "closed" };
    const { call } = await setup({
      [`GET ${PAGE_PATH}`]: FULL_PAGE,
      [`GET ${REPO}/branch-pages`]: answering({ items: [PAGE], nextCursor: null, counts: {} }),
      [`POST ${REPO}/branch-pages`]: answering(FULL_PAGE),
      [`PATCH ${PAGE_PATH}`]: answering(edited),
      [`PUT ${PAGE_PATH}/draft`]: answering(edited),
      [`POST ${REPO}/issues/7/comments`]: answering({ id: "c1", body: "Superseded" }),
      [`POST ${PAGE_PATH}/close`]: answering(edited),
      [`POST ${PAGE_PATH}/reopen`]: answering(FULL_PAGE),
    });
    const base = { repository: "acme/infra", branch: "feature" };
    expect(
      (await call("list_branch_pages", { repository: "acme/infra", state: "all", draft: true }))
        .structuredContent,
    ).toMatchObject({ items: [PAGE] });
    await call("propose_branch", {
      repository: "acme/infra",
      head: "feature",
      head_repository: "bob/infra",
      description: "From the fork",
      draft: true,
    });
    const updated = await call("update_branch_page", {
      ...base,
      title: "Rate limits",
      description: "Now with a test",
      labels: ["api"],
      milestone: null,
    });
    expect(updated.structuredContent).toMatchObject({
      url: `${ORIGIN}/acme/infra/branches/feature`,
      page: { title: "Rate limits", draft: true },
    });
    // The page's fields an agent acts on, and not the mergeability block.
    expect((updated.structuredContent as any).page.mergeability).toBeUndefined();
    await call("set_draft", { ...base, draft: true });
    await call("close_branch_page", { ...base, comment: "Superseded" });
    await call("reopen_branch_page", base);
    expect(log).toEqual([
      { line: `GET ${REPO}/branch-pages?state=all&draft=true`, body: undefined },
      {
        line: `POST ${REPO}/branch-pages`,
        body: { head: "feature", headRepository: "bob/infra", body: "From the fork", draft: true },
      },
      {
        line: `PATCH ${PAGE_PATH}`,
        body: { title: "Rate limits", body: "Now with a test", labels: ["api"], milestone: null },
      },
      { line: `PUT ${PAGE_PATH}/draft`, body: { draft: true } },
      // The reason is in the conversation before the page closes.
      { line: `POST ${REPO}/issues/7/comments`, body: { body: "Superseded" } },
      { line: `POST ${PAGE_PATH}/close`, body: undefined },
      { line: `POST ${PAGE_PATH}/reopen`, body: undefined },
    ]);
  });

  it("comments on the page or on lines, replies, resolves and lists threads and reviews", async () => {
    const { log, answering } = recorder();
    const threads = [
      { id: "t1", resolved: false, comments: [] },
      { id: "t2", resolved: true, comments: [] },
    ];
    const { call } = await setup({
      [`GET ${PAGE_PATH}`]: FULL_PAGE,
      [`POST ${REPO}/issues/7/comments`]: answering({ id: "c1" }),
      [`GET ${REPO}/issues/7/comments`]: answering({ items: [{ id: "c1" }], nextCursor: null }),
      [`POST ${PAGE_PATH}/comments`]: answering({ thread: { id: "t1" }, comment: { id: "c2" } }),
      [`GET ${PAGE_PATH}/threads`]: answering({ threads }),
      [`GET ${PAGE_PATH}/reviews`]: answering({ reviews: [{ id: "r1", state: "approved" }] }),
      [`PUT ${REPO}/review-threads/t1/resolve`]: answering({ id: "t1", resolved: true }),
      [`DELETE ${REPO}/review-threads/t1/resolve`]: answering({ id: "t1", resolved: false }),
    });
    const base = { repository: "acme/infra", branch: "feature" };
    expect(
      (await call("comment_on_branch", { ...base, body: "Looks right overall" })).structuredContent,
    ).toEqual({ comment: { id: "c1" } });
    expect(
      (
        await call("comment_on_branch", {
          ...base,
          body: "Off by one",
          path: "src/limit.ts",
          line: 14,
          start_line: 12,
          pending: true,
        })
      ).structuredContent,
    ).toEqual({ comment: { id: "c2" }, thread: { id: "t1" } });
    await call("reply_to_thread", { ...base, thread_id: "t1", body: "Fixed in version 3" });
    expect((await call("list_review_threads", base)).structuredContent).toEqual({
      branch: "feature",
      threads: [threads[0]],
    });
    expect(
      (await call("list_review_threads", { ...base, status: "all" })).structuredContent,
    ).toEqual({ branch: "feature", threads });
    expect((await call("list_reviews", base)).structuredContent).toEqual({
      branch: "feature",
      reviews: [{ id: "r1", state: "approved" }],
    });
    await call("list_branch_comments", { ...base, limit: 5 });
    await call("resolve_thread", { repository: "acme/infra", thread_id: "t1" });
    await call("resolve_thread", { repository: "acme/infra", thread_id: "t1", resolved: false });
    expect(log).toEqual([
      { line: `POST ${REPO}/issues/7/comments`, body: { body: "Looks right overall" } },
      {
        line: `POST ${PAGE_PATH}/comments`,
        body: {
          body: "Off by one",
          path: "src/limit.ts",
          line: 14,
          side: "RIGHT",
          startLine: 12,
          startSide: "RIGHT",
          pending: true,
        },
      },
      {
        line: `POST ${PAGE_PATH}/comments`,
        body: { body: "Fixed in version 3", inReplyTo: "t1" },
      },
      { line: `GET ${PAGE_PATH}/threads`, body: undefined },
      { line: `GET ${PAGE_PATH}/threads`, body: undefined },
      { line: `GET ${PAGE_PATH}/reviews`, body: undefined },
      { line: `GET ${REPO}/issues/7/comments?limit=5`, body: undefined },
      { line: `PUT ${REPO}/review-threads/t1/resolve`, body: undefined },
      { line: `DELETE ${REPO}/review-threads/t1/resolve`, body: undefined },
    ]);
  });

  it("submit_review submits at once, or adds to the pending review and submits that", async () => {
    const { log, answering } = recorder();
    const review = { id: "r9", state: "changes_requested" };
    const comment = { path: "src/a.ts", line: 3, side: "LEFT", body: "Removed by mistake?" };
    const sent = { path: "src/a.ts", line: 3, side: "LEFT", body: "Removed by mistake?" };
    const fresh = await setup({
      [`GET ${PAGE_PATH}`]: FULL_PAGE,
      [`POST ${PAGE_PATH}/reviews`]: answering(review),
    });
    const base = { repository: "acme/infra", branch: "feature" };
    expect(
      (
        await fresh.call("submit_review", {
          ...base,
          verdict: "request_changes",
          body: "Two problems",
          comments: [comment],
          commit_oid: "b".repeat(40),
        })
      ).structuredContent,
    ).toEqual({ review });
    const pending = await setup({
      [`GET ${PAGE_PATH}`]: { ...FULL_PAGE, viewer: { pendingReviewId: "r9" } },
      [`POST ${PAGE_PATH}/reviews`]: answering({ id: "r9", state: "pending" }),
      [`POST ${PAGE_PATH}/reviews/r9/submit`]: answering(review),
      [`DELETE ${PAGE_PATH}/reviews/r9`]: answering({ ok: true }),
      [`PUT ${PAGE_PATH}/reviews/r2/dismiss`]: answering({ id: "r2", state: "dismissed" }),
      [`PUT ${PAGE_PATH}/versions/latest/reviewed`]: answering({ version: 3, reviewedAt: "x" }),
    });
    await pending.call("submit_review", { ...base, verdict: "approve", comments: [comment] });
    expect((await pending.call("discard_pending_review", base)).structuredContent).toEqual({
      discarded: "r9",
    });
    await pending.call("dismiss_review", { ...base, review_id: "r2", reason: "Code changed" });
    await pending.call("mark_version_reviewed", base);
    expect(log).toEqual([
      {
        line: `POST ${PAGE_PATH}/reviews`,
        body: {
          event: "request_changes",
          body: "Two problems",
          commitOid: "b".repeat(40),
          comments: [sent],
        },
      },
      // With a review in progress, its comments join it and it is what is submitted.
      { line: `POST ${PAGE_PATH}/reviews`, body: { comments: [sent] } },
      { line: `POST ${PAGE_PATH}/reviews/r9/submit`, body: { event: "approve" } },
      { line: `DELETE ${PAGE_PATH}/reviews/r9`, body: undefined },
      { line: `PUT ${PAGE_PATH}/reviews/r2/dismiss`, body: { reason: "Code changed" } },
      { line: `PUT ${PAGE_PATH}/versions/latest/reviewed`, body: undefined },
    ]);
  });

  it("reads mergeability, merges, updates, restores and deletes the branch", async () => {
    const { log, answering } = recorder();
    const { call } = await setup({
      [`GET ${PAGE_PATH}`]: FULL_PAGE,
      [`GET ${PAGE_PATH}/mergeability`]: answering({
        state: "clean",
        blockers: [],
        canMerge: true,
        allowedMethods: ["squash"],
      }),
      [`POST ${PAGE_PATH}/merge`]: answering({
        merged: true,
        commitOid: "c".repeat(40),
        method: "squash",
        branchDeleted: false,
      }),
      [`POST ${PAGE_PATH}/update`]: answering({ headOid: "d".repeat(40) }),
      [`POST ${PAGE_PATH}/restore`]: answering({ ref: "refs/heads/feature", oid: "a".repeat(40) }),
      [`DELETE ${REPO}/branches`]: answering({ ok: true }),
    });
    const base = { repository: "acme/infra", branch: "feature" };
    expect((await call("get_mergeability", base)).structuredContent).toMatchObject({
      state: "clean",
      canMerge: true,
    });
    const merged = await call("merge_branch", { ...base, expected_head_oid: "a".repeat(40) });
    expect(merged.structuredContent).toMatchObject({ merged: true, method: "squash" });
    await call("merge_branch", {
      ...base,
      method: "merge",
      commit_title: "Merge rate limits",
      delete_branch: true,
      bypass: true,
    });
    expect(
      (await call("update_branch_from_base", { ...base, method: "rebase" })).structuredContent,
    ).toMatchObject({ headOid: "d".repeat(40) });
    await call("restore_branch", base);
    expect((await call("delete_branch", base)).structuredContent).toEqual({ deleted: "feature" });
    expect(log).toEqual([
      { line: `GET ${PAGE_PATH}/mergeability`, body: undefined },
      // The repository's default method when none is given.
      {
        line: `POST ${PAGE_PATH}/merge`,
        body: { method: "squash", expectedHeadOid: "a".repeat(40) },
      },
      {
        line: `POST ${PAGE_PATH}/merge`,
        body: {
          method: "merge",
          commitTitle: "Merge rate limits",
          deleteBranch: true,
          bypass: true,
        },
      },
      { line: `POST ${PAGE_PATH}/update`, body: { method: "rebase" } },
      { line: `POST ${PAGE_PATH}/restore`, body: undefined },
      // The branch is deleted only where it still is what the page read.
      {
        line: `DELETE ${REPO}/branches?name=feature&expectedOid=${"a".repeat(40)}`,
        body: undefined,
      },
    ]);
  });

  it("handles findings, review runs and instructions as a reviewer does", async () => {
    const { log, answering } = recorder();
    const { call } = await setup({
      [`GET ${PAGE_PATH}`]: FULL_PAGE,
      [`PUT ${PAGE_PATH}/findings/f1/dismiss`]: answering({ id: "f1", status: "dismissed" }),
      [`PUT ${PAGE_PATH}/findings/f1/reopen`]: answering({ id: "f1", status: "open" }),
      [`POST ${PAGE_PATH}/findings/override`]: answering({ id: "o1" }),
      [`GET ${PAGE_PATH}/review-runs`]: answering({ runs: [{ id: "run1", status: "done" }] }),
      [`POST ${PAGE_PATH}/review-runs`]: answering({ id: "run2", status: "queued" }),
      [`POST ${PAGE_PATH}/instructions`]: answering({ id: "i1", status: "queued" }),
      [`PUT ${PAGE_PATH}/instructions/i1/dismiss`]: answering({ id: "i1", status: "dismissed" }),
    });
    const base = { repository: "acme/infra", branch: "feature" };
    expect(
      (await call("dismiss_finding", { ...base, finding_id: "f1", reason: "Not reachable" }))
        .structuredContent,
    ).toEqual({ finding: { id: "f1", status: "dismissed" } });
    await call("reopen_finding", { ...base, finding_id: "f1" });
    await call("override_findings", { ...base, reason: "Hotfix", finding_ids: ["f2"] });
    expect((await call("list_review_runs", base)).structuredContent).toEqual({
      branch: "feature",
      runs: [{ id: "run1", status: "done" }],
    });
    expect(
      (await call("request_review_run", { ...base, version: 2, reviewers: ["security"] }))
        .structuredContent,
    ).toEqual({ run: { id: "run2", status: "queued" } });
    await call("send_instruction", { ...base, body: "Add a test for the limit" });
    await call("send_instruction", { ...base, source: "finding", finding_id: "f2" });
    await call("send_instruction", {
      ...base,
      source: "review_comment",
      review_comment_id: "c2",
      body: "As discussed",
    });
    await call("withdraw_instruction", { ...base, instruction_id: "i1" });
    expect(log).toEqual([
      { line: `PUT ${PAGE_PATH}/findings/f1/dismiss`, body: { reason: "Not reachable" } },
      { line: `PUT ${PAGE_PATH}/findings/f1/reopen`, body: undefined },
      {
        line: `POST ${PAGE_PATH}/findings/override`,
        body: { reason: "Hotfix", findingIds: ["f2"] },
      },
      { line: `GET ${PAGE_PATH}/review-runs`, body: undefined },
      {
        line: `POST ${PAGE_PATH}/review-runs`,
        body: { version: 2, reviewerKinds: ["security"] },
      },
      {
        line: `POST ${PAGE_PATH}/instructions`,
        body: { source: "text", body: "Add a test for the limit" },
      },
      { line: `POST ${PAGE_PATH}/instructions`, body: { source: "finding", findingId: "f2" } },
      {
        line: `POST ${PAGE_PATH}/instructions`,
        body: { source: "review_comment", body: "As discussed", reviewCommentId: "c2" },
      },
      { line: `PUT ${PAGE_PATH}/instructions/i1/dismiss`, body: undefined },
    ]);
  });

  it("lists T3 Code environments and models, and hands a branch to a thread or to itself", async () => {
    const { log, answering } = recorder();
    const model = {
      provider_id: "claude",
      model: "opus",
      reasoning: { option_id: "e", level: "high" },
    };
    const asked = {
      providerId: "claude",
      model: "opus",
      reasoning: { optionId: "e", level: "high" },
    };
    const { call } = await setup({
      [`GET ${PAGE_PATH}`]: FULL_PAGE,
      [`GET /api/t3/environments`]: answering({
        environments: [{ id: "env1", label: "Laptop", status: "connected", scopes: ["x"] }],
      }),
      [`GET /api/t3/environments/env1/models`]: answering({ providers: [], default: null }),
      [`GET /api/t3/environments/env1/threads`]: answering({ threads: [{ id: "th1" }] }),
      [`PUT ${PAGE_PATH}/agent`]: answering({ agent: { kind: "t3" } }),
      [`DELETE ${PAGE_PATH}/agent`]: answering({ ok: true }),
      [`POST ${REPO}/work`]: answering({
        page: { key: "work/x", title: "X" },
        branch: "work/x",
        agent: { kind: "t3" },
      }),
    });
    const base = { repository: "acme/infra", branch: "feature" };
    // An environment's scopes and tokens' state stay out of what the model reads.
    expect((await call("list_t3_environments", {})).structuredContent).toEqual({
      environments: [{ id: "env1", label: "Laptop", status: "connected" }],
    });
    await call("list_t3_models", { environment_id: "env1", repository: "acme/infra" });
    await call("list_t3_threads", { environment_id: "env1", q: "rate" });
    const handed = await call("set_branch_agent", {
      ...base,
      t3_environment_id: "env1",
      t3_model: model,
    });
    expect((handed.structuredContent as any).next).toContain("T3 Code thread is starting");
    await call("set_branch_agent", { ...base, t3_environment_id: "env1", t3_thread_id: "th1" });
    await call("set_branch_agent", { ...base, session: "s1" });
    await call("disconnect_branch_agent", base);
    const started = await call("start_work", {
      repository: "acme/infra",
      ask: "Do X",
      t3_environment_id: "env1",
      t3_model: { provider_id: "codex", model: "gpt" },
    });
    expect((started.structuredContent as any).next).not.toContain("git switch");
    expect(log).toEqual([
      { line: "GET /api/t3/environments", body: undefined },
      { line: "GET /api/t3/environments/env1/models?owner=acme&repo=infra", body: undefined },
      { line: "GET /api/t3/environments/env1/threads?q=rate", body: undefined },
      {
        line: `PUT ${PAGE_PATH}/agent`,
        body: { kind: "t3", displayName: "T3 Code", t3EnvironmentId: "env1", t3Model: asked },
      },
      // A thread that already runs is named, and keeps its own model.
      {
        line: `PUT ${PAGE_PATH}/agent`,
        body: {
          kind: "t3",
          displayName: "T3 Code",
          t3EnvironmentId: "env1",
          externalRefs: { threadId: "th1" },
        },
      },
      {
        line: `PUT ${PAGE_PATH}/agent`,
        body: { kind: "mcp", displayName: "test-agent", externalRefs: { session: "s1" } },
      },
      { line: `DELETE ${PAGE_PATH}/agent`, body: undefined },
      {
        line: `POST ${REPO}/work`,
        body: {
          ask: "Do X",
          agent: {
            kind: "t3",
            displayName: "T3 Code",
            t3EnvironmentId: "env1",
            t3Model: { providerId: "codex", model: "gpt" },
          },
        },
      },
    ]);
  });

  it("refuses what cannot work before the forge is asked, and says why the forge refused", async () => {
    const { log, answering } = recorder();
    const { call, sent } = await setup({
      [`GET ${PAGE_PATH}`]: { ...FULL_PAGE, crossRepository: true },
      [`GET /api/t3/environments`]: () =>
        Response.json(
          { error: "Credentials are managed from a signed-in browser, not with a token" },
          { status: 403 },
        ),
      [`POST ${PAGE_PATH}/merge`]: () =>
        Response.json(
          { error: "Required checks have not passed", code: "checks_required" },
          { status: 422 },
        ),
      [`POST ${PAGE_PATH}/reviews`]: answering({}),
    });
    const base = { repository: "acme/infra", branch: "feature" };
    const cases: Array<[string, Record<string, unknown>, string]> = [
      ["update_branch_page", base, "at least one of"],
      ["comment_on_branch", { ...base, body: "x", path: "a.ts" }, "both `path` and `line`"],
      ["send_instruction", base, "needs `body`"],
      ["send_instruction", { ...base, source: "finding" }, "needs `finding_id`"],
      ["set_branch_agent", { ...base, t3_thread_id: "th1" }, "need `t3_environment_id`"],
      [
        "start_work",
        { repository: "acme/infra", ask: "x", t3_model: { provider_id: "a", model: "b" } },
        "needs `t3_environment_id`",
      ],
    ];
    for (const [name, args, expected] of cases) {
      const result = await call(name, args);
      expect([name, result.isError]).toEqual([name, true]);
      expect(textOf(result)).toContain(expected);
    }
    // None of those reached the forge.
    expect(sent()).toEqual([]);

    const forged: Array<[string, Record<string, unknown>, string]> = [
      ["list_t3_environments", {}, "signed in to the forge in a browser"],
      ["merge_branch", base, "(checks_required)"],
      ["discard_pending_review", base, "no pending review"],
      ["delete_branch", base, "it is in a fork"],
    ];
    for (const [name, args, expected] of forged) {
      const result = await call(name, args);
      expect([name, result.isError]).toEqual([name, true]);
      expect(textOf(result)).toContain(expected);
    }
    expect(log).toEqual([]);
    expect(sent().filter((line) => line !== `GET ${PAGE_PATH}`)).toEqual([
      "GET /api/t3/environments",
      `POST ${PAGE_PATH}/merge`,
    ]);
  });

  it("says so when a part of the forge is not built on this server", async () => {
    const unbuilt = Response.json(
      { error: "Reading instructions is not available yet", code: "not_implemented" },
      { status: 503 },
    );
    const { call } = await setup({
      [`GET ${PAGE_PATH}`]: PAGE,
      [`GET ${PAGE_PATH}/instructions`]: () => unbuilt.clone(),
      [`POST ${PAGE_PATH}/findings`]: () => unbuilt.clone(),
    });
    const base = { repository: "acme/infra", branch: "feature" };
    for (const result of [
      await call("list_instructions", base),
      await call("report_finding", { ...base, reviewer: "general", findings: [] }),
    ]) {
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
      expect(textOf(result)).toContain("not available on this server yet");
      expect(textOf(result)).toContain("Nothing was changed");
    }
  });

  it("passes the forge's refusals on in words", async () => {
    const refusal =
      (status: number, body: unknown, headers: Record<string, string> = {}) =>
      () =>
        Response.json(body, { status, headers });
    const { call } = await setup({
      [`POST ${REPO}/traces`]: refusal(403, {
        error: "Recording a trace needs write access to the repository",
      }),
      [`GET ${PAGE_PATH}`]: PAGE,
      [`GET ${PAGE_PATH}/findings`]: refusal(404, { error: "Repository not found" }),
      [`GET ${PAGE_PATH}/instructions`]: refusal(
        429,
        { error: "Too many requests" },
        { "retry-after": "17" },
      ),
      [`POST ${REPO}/work`]: refusal(409, {
        error: "A branch of that name exists",
        code: "ref_exists",
      }),
      [`GET /api/review/inbox`]: refusal(401, { error: "That credential was not accepted" }),
      [`GET ${PAGE_PATH}/versions/latest/diff`]: () =>
        new Response("upstream fell over", { status: 500 }),
    });
    const base = { repository: "acme/infra", branch: "feature" };
    const cases: Array<[string, Record<string, unknown>, string]> = [
      [
        "record_trace",
        { repository: "acme/infra", branch: "f", entries: [{ kind: "step", body: "b" }] },
        "needs write access",
      ],
      ["list_findings", base, "cannot read it"],
      ["list_instructions", base, "Wait 17 seconds"],
      ["start_work", { repository: "acme/infra", ask: "x" }, "(ref_exists)"],
      ["list_my_branches", {}, "Sign in again"],
      ["get_version_diff", base, "the forge answered 500"],
    ];
    for (const [name, args, expected] of cases) {
      const result = await call(name, args);
      expect([name, result.isError]).toEqual([name, true]);
      expect(textOf(result)).toContain(expected);
    }
    const bad = await call("get_branch", { repository: "not-a-repository", branch: "feature" });
    expect(textOf(bad)).toContain("owner/name");
  });

  it("reads a repository from a name, a clone URL or a page", () => {
    for (const value of [
      "acme/infra",
      "/acme/infra",
      "acme/infra.git",
      `${ORIGIN}/acme/infra`,
      `${ORIGIN}/acme/infra.git`,
      "https://ombud.io/acme/infra",
      "https://www.ombud.io/acme/infra",
      "git@ssh.ombud.io:acme/infra.git",
      "ssh://git@ssh.ombud.io/acme/infra.git",
      "https://git.infrawrench.com/acme/infra/branches/feature",
      "git@git.infrawrench.com:acme/infra.git",
      "git@ssh.git.infrawrench.com:acme/infra.git",
      "ssh://git@ssh.git.infrawrench.com/acme/infra.git",
    ]) {
      expect([value, repositoryPath(value, ORIGIN)]).toEqual([value, REPO]);
    }
    expect(repositoryPath("a b/c d", ORIGIN)).toBe("/api/repos/a%20b/c%20d");
    for (const value of ["acme", "", "/", 7]) {
      expect(() => repositoryPath(value, ORIGIN)).toThrow("owner/name");
    }
  });
});

describe("a client signing in with OAuth", () => {
  /** The storage an MCP client keeps, and the browser it would open. */
  const provider = (site: Site, userId: string, decision: "allow" | "deny" = "allow") => {
    const state: {
      client?: any;
      tokens?: any;
      verifier?: string;
      discovery?: any;
      back?: URL;
      authorizationUrl?: URL;
    } = {};
    const oauth: OAuthClientProvider = {
      get redirectUrl() {
        return "http://127.0.0.1:43110/callback";
      },
      get clientMetadata() {
        return {
          client_name: "Example Agent",
          redirect_uris: ["http://127.0.0.1:43110/callback"],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        };
      },
      clientInformation: () => state.client,
      saveClientInformation: (client) => void (state.client = client),
      tokens: () => state.tokens,
      saveTokens: (tokens) => void (state.tokens = tokens),
      saveCodeVerifier: (verifier) => void (state.verifier = verifier),
      codeVerifier: () => state.verifier!,
      saveDiscoveryState: (discovery) => void (state.discovery = discovery),
      discoveryState: () => state.discovery,
      invalidateCredentials(scope) {
        if (scope === "all" || scope === "tokens") state.tokens = undefined;
        if (scope === "all" || scope === "client") state.client = undefined;
        if (scope === "all" || scope === "verifier") delete state.verifier;
        if (scope === "all" || scope === "discovery") state.discovery = undefined;
      },
      async redirectToAuthorization(url) {
        state.authorizationUrl = url;
        state.back = await browse(site, url, userId, decision);
      },
    };
    return { oauth, state };
  };
  const transportOf = (site: Site, oauth: OAuthClientProvider) =>
    new StreamableHTTPClientTransport(new URL(MCP_URL), {
      fetch: (input, init) => site.fetch(input as string | URL, init),
      authProvider: oauth,
    });

  it("discovers, registers, proves itself with PKCE, and calls a tool as the person", async () => {
    let now = Date.now();
    const site = makeSite({
      now: () => now,
      api: apiOf({ "GET /api/session": { user: { username: "alice" } } }),
    });
    const { oauth, state } = provider(site, "alice");

    // The first connection is refused, and the client sends the browser off.
    const first = transportOf(site, oauth);
    await expect(
      new Client({ name: "example", version: "1" }).connect(first),
    ).rejects.toBeInstanceOf(UnauthorizedError);
    expect(state.client.client_id).toMatch(/^iwc_/);
    const asked = state.authorizationUrl!;
    expect(asked.origin + asked.pathname).toBe(`${ORIGIN}/oauth/authorize`);
    expect(asked.searchParams.get("code_challenge_method")).toBe("S256");
    expect(asked.searchParams.get("resource")).toBe(`${ORIGIN}/mcp`);
    expect(state.back!.searchParams.get("iss")).toBe(ORIGIN);

    // The browser came back with a code; the client exchanges it and connects.
    await first.finishAuth(state.back!.searchParams);
    expect(state.tokens.access_token).toMatch(/^iwg_/);
    expect(state.tokens.refresh_token).toMatch(/^iwr_/);
    const client = new Client({ name: "example", version: "1" });
    await client.connect(transportOf(site, oauth));
    const who = await client.callTool({ name: "whoami", arguments: {} });
    expect(who.structuredContent).toMatchObject({
      kind: "user",
      username: "alice",
      scopes: ["repo:read", "repo:write"],
    });
    expect([...site.store.rows.values()]).toMatchObject([
      { userId: "alice", name: "Example Agent (MCP)", revokedAt: null },
    ]);

    // An hour on the access token has expired: the client refreshes by itself.
    const before = state.tokens.access_token;
    now += OAUTH_LIFETIMES.accessTokenSeconds * 1000 + 1;
    const again = new Client({ name: "example", version: "1" });
    await again.connect(transportOf(site, oauth));
    expect((await again.callTool({ name: "whoami", arguments: {} })).isError).toBeFalsy();
    expect(state.tokens.access_token).not.toBe(before);
    expect(site.store.rows.size).toBe(1);

    // The person revokes it from their settings: the client is signed out.
    for (const row of site.store.rows.values()) await site.store.revoke(row.id);
    const denied = provider(site, "alice", "deny");
    denied.state.client = state.client;
    denied.state.tokens = state.tokens;
    await expect(
      new Client({ name: "example", version: "1" }).connect(transportOf(site, denied.oauth)),
    ).rejects.toBeInstanceOf(UnauthorizedError);
    // It asked again, and this time the person said no.
    expect(denied.state.back!.searchParams.get("error")).toBe("access_denied");
  });
});
