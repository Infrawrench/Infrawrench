import { describe, expect, it } from "vitest";
import type { Env } from "../../env";
import { mentionedNumbers } from "../../api/thread-edits";
import { closingNumbers } from "../../events/consumer";
import { type Routes, routeOf, serve } from "../router";

const env = {} as Env;
const ctx = { waitUntil: () => {} };
const routes: Routes = {
  api: async () => Response.json({ ok: true }),
  auth: async (_request, _env, _ctx, route) => new Response(route.action),
};

describe("routeOf", () => {
  it("keeps the API, sign-in and the Git paths in the Worker", () => {
    expect(routeOf("/api")).toEqual({ kind: "api" });
    expect(routeOf("/api/repos/acme/infra")).toEqual({ kind: "api" });
    expect(routeOf("/auth/sign-in")).toEqual({ kind: "auth", action: "sign-in" });
    expect(routeOf("/auth/callback")).toEqual({ kind: "auth", action: "callback" });
    expect(routeOf("/auth/sign-out")).toEqual({ kind: "auth", action: "sign-out" });
    expect(routeOf("/auth/t3/callback")).toEqual({ kind: "auth", action: "t3-callback" });
    expect(routeOf("/auth/github/callback")).toEqual({ kind: "auth", action: "github-callback" });
    expect(routeOf("/auth/anything-else")).toEqual({ kind: "not-found" });
    expect(routeOf("/acme/infra.git/info/refs")).toEqual({
      kind: "smart-http",
      owner: "acme",
      repo: "infra",
      rest: ["info", "refs"],
    });
    expect(routeOf("/acme/infra.GIT/git-upload-pack")).toMatchObject({ kind: "smart-http" });
    expect(routeOf("/acme/infra/raw/main/src/a.ts")).toEqual({
      kind: "raw",
      owner: "acme",
      repo: "infra",
      rest: ["main", "src", "a.ts"],
    });
    expect(routeOf("/acme/infra/archive/main.tar.gz")).toMatchObject({ kind: "archive" });
    expect(routeOf("/acme/infra/terraform/prod/state/lock")).toEqual({
      kind: "terraform-state",
      owner: "acme",
      repo: "infra",
      workspace: "prod",
      rest: ["lock"],
    });
  });

  it("routes the image proxy and link preview images, and nothing else under /-/", () => {
    expect(routeOf("/-/image")).toEqual({ kind: "image-proxy" });
    expect(routeOf("/-/image/x")).toEqual({ kind: "not-found" });
    expect(routeOf("/-/og/0123456789abcdef/acme/infra")).toEqual({ kind: "og-image" });
    expect(routeOf("/-/og")).toEqual({ kind: "not-found" });
    expect(routeOf("/-/avatar/ns-1/0123456789abcdef0123456789abcdef.png")).toEqual({
      kind: "avatar",
    });
    expect(routeOf("/-/avatar")).toEqual({ kind: "not-found" });
    expect(routeOf("/-/uploads/3f2c1a9e-0000-4000-8000-000000000001/x.png")).toEqual({
      kind: "upload-file",
    });
    expect(routeOf("/-/uploads")).toEqual({ kind: "not-found" });
    expect(routeOf("/-/ci/secret-files")).toEqual({ kind: "ci-secret-files", action: "read" });
    expect(routeOf("/-/ci/secret-files/list")).toEqual({ kind: "ci-secret-files", action: "list" });
    expect(routeOf("/-/ci/secret-files/x")).toEqual({ kind: "not-found" });
    expect(routeOf("/-/github/webhook")).toEqual({ kind: "github-webhook" });
    expect(routeOf("/-/github/webhook/x")).toEqual({ kind: "not-found" });
    expect(routeOf("/-/github")).toEqual({ kind: "not-found" });
    expect(routeOf("/-/ci")).toEqual({ kind: "not-found" });
    expect(routeOf("/-/anything")).toEqual({ kind: "not-found" });
  });

  it("routes an upload to its repository, and nothing under it", () => {
    expect(routeOf("/acme/infra/uploads")).toEqual({
      kind: "upload",
      owner: "acme",
      repo: "infra",
      rest: [],
    });
    expect(routeOf("/acme/infra/uploads/x")).toEqual({ kind: "assets" });
  });

  it("leaves the UI's own pages to the UI", () => {
    for (const path of [
      "/",
      "/explore",
      "/acme",
      "/acme/infra",
      "/acme/infra/tree/main/src",
      "/acme/infra/branches",
      "/acme/infra/branches/feature/a/b",
      "/acme/infra/branches/bob/infra:feature~2",
      // A branch's name may end in what a Git or download path does: still a page.
      "/acme/infra/branches/x/info/refs",
      "/acme/infra/branches/x/git-upload-pack",
      "/acme/infra/start",
      // An old address the UI redirects.
      "/acme/infra/pulls/3",
      // The Infrastructure tab, not the state backend.
      "/acme/infra/terraform",
      "/acme/infra/terraform/prod",
    ]) {
      expect(routeOf(path), path).toEqual({ kind: "assets" });
    }
  });
});

describe("serve", () => {
  const request = (path: string, init?: RequestInit) =>
    new Request(`https://git.example.test${path}`, init);

  it("puts the security headers and a request id on every answer", async () => {
    for (const path of ["/api/session", "/auth/sign-in", "/acme/infra.git/info/refs", "/nope"]) {
      const response = await serve(request(path), env, ctx, routes);
      expect(response.headers.get("x-content-type-options"), path).toBe("nosniff");
      expect(response.headers.get("x-frame-options"), path).toBe("DENY");
      expect(response.headers.get("referrer-policy"), path).toBe("strict-origin-when-cross-origin");
      expect(response.headers.get("content-security-policy"), path).toContain(
        "frame-ancestors 'none'",
      );
      expect(response.headers.get("strict-transport-security"), path).toContain("max-age=");
      expect(response.headers.get("cross-origin-opener-policy"), path).toBe("same-origin");
      expect(response.headers.get("x-request-id"), path).toMatch(/\S+/);
    }
  });

  it("uses Cloudflare's ray id as the request id when there is one", async () => {
    const response = await serve(
      request("/api/session", { headers: { "cf-ray": "8f0a-LHR" } }),
      env,
      ctx,
      routes,
    );
    expect(response.headers.get("x-request-id")).toBe("8f0a-LHR");
  });

  it("gives a page the page's policy and data the closed one", async () => {
    const page = await serve(request("/acme/infra"), { ...env, ASSETS: assets() }, ctx, routes);
    const policy = page.headers.get("content-security-policy") ?? "";
    expect(policy).toContain(
      "script-src 'self' https://hedgehogs.infrawrench.com https://revnu.com/v1.js;",
    );
    expect(policy).toContain(
      "connect-src 'self' https://hedgehogs.infrawrench.com https://revnu.com;",
    );
    expect(policy).toContain("img-src 'self' data: blob:;");
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("base-uri 'none'");
    expect(policy).not.toMatch(/script-src[^;]*'unsafe-(inline|eval)'/);
    const data = await serve(request("/api/session"), env, ctx, routes);
    expect(data.headers.get("content-security-policy")).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
  });

  it("keeps a policy the route set itself", async () => {
    const sandboxed: Routes = {
      ...routes,
      raw: async () =>
        new Response("<script>", { headers: { "content-security-policy": "sandbox" } }),
    };
    const response = await serve(request("/acme/infra/raw/main/a.html"), env, ctx, sandboxed);
    expect(response.headers.get("content-security-policy")).toBe("sandbox");
  });

  it("answers the Git and Terraform paths 503 until the storage serves them, never the UI", async () => {
    const withAssets = { ...env, ASSETS: assets() };
    for (const path of [
      "/acme/infra.git/info/refs?service=git-upload-pack",
      "/acme/infra/raw/main/README.md",
      "/acme/infra/archive/main.zip",
      "/acme/infra/terraform/prod/state",
      "/-/ci/secret-files",
    ]) {
      const response = await serve(request(path), withAssets, ctx, routes);
      expect(response.status, path).toBe(503);
      expect(response.headers.get("content-type"), path).toContain("text/plain");
    }
  });

  it("serves the UI for everything else, and only to GET and HEAD", async () => {
    const withAssets = { ...env, ASSETS: assets() };
    const page = await serve(request("/acme/infra/issues"), withAssets, ctx, routes);
    expect(await page.text()).toBe("<!doctype html>");
    expect(
      (await serve(request("/acme", { method: "POST" }), withAssets, ctx, routes)).status,
    ).toBe(405);
    expect((await serve(request("/acme"), env, ctx, routes)).status).toBe(404);
  });

  it("gives a page's shell to `page`, whole, and nothing else", async () => {
    const asked: Array<string | null> = [];
    const withAssets = {
      ...env,
      ASSETS: {
        fetch: async (asking: Request) => {
          asked.push(asking.headers.get("if-none-match"));
          return new URL(asking.url).pathname.endsWith(".txt")
            ? new Response("text", { headers: { "content-type": "text/plain" } })
            : new Response("<!doctype html>", {
                headers: { "content-type": "text/html; charset=utf-8", etag: '"x"' },
              });
        },
      } as unknown as NonNullable<Env["ASSETS"]>,
    };
    const withPage: Routes = {
      ...routes,
      page: async (asking, _env, _ctx, shell) =>
        new Response(`${await shell.text()}${new URL(asking.url).pathname}`, {
          headers: { "content-type": "text/html" },
        }),
    };
    const conditional = request("/acme/infra", { headers: { "if-none-match": '"x"' } });
    expect(await (await serve(conditional, withAssets, ctx, withPage)).text()).toBe(
      "<!doctype html>/acme/infra",
    );
    // Asked for whole: a 304 for `index.html` would keep another page's tags.
    expect(asked).toEqual([null]);
    expect(await (await serve(request("/robots.txt"), withAssets, ctx, withPage)).text()).toBe(
      "text",
    );
    const head = await serve(request("/acme/infra", { method: "HEAD" }), withAssets, ctx, withPage);
    expect(await head.text()).toBe("<!doctype html>");
  });

  it("redirects www.ombud.io and browser routes on git.infrawrench.com to the apex domain", async () => {
    for (const host of ["www.ombud.io", "git.infrawrench.com", "GIT.INFRAWRENCH.COM"]) {
      const get = await serve(
        new Request(`https://${host}/Infrawrench/Infrawrench?tab=branches`),
        env,
        ctx,
        routes,
      );
      expect(get.status, host).toBe(301);
      expect(get.headers.get("location"), host).toBe(
        "https://ombud.io/Infrawrench/Infrawrench?tab=branches",
      );
      expect(get.headers.get("cache-control"), host).toBe("public, max-age=3600");
      expect(get.headers.get("x-frame-options"), host).toBe("DENY");

      const head = await serve(
        new Request(`https://${host}/`, { method: "HEAD" }),
        env,
        ctx,
        routes,
      );
      expect(head.status, host).toBe(301);
      expect(head.headers.get("location"), host).toBe("https://ombud.io/");

      const apiPost = await serve(
        new Request(`https://${host}/api/repos/Infrawrench/Infrawrench`, { method: "POST" }),
        env,
        ctx,
        routes,
      );
      expect(apiPost.status, host).toBe(308);
      expect(apiPost.headers.get("location"), host).toBe(
        "https://ombud.io/api/repos/Infrawrench/Infrawrench",
      );
    }

    // www.ombud.io redirects Git smart HTTP too; only legacy hosts keep serving it.
    const wwwGit = await serve(
      new Request("https://www.ombud.io/Infrawrench/Infrawrench.git/git-upload-pack", {
        method: "POST",
      }),
      env,
      ctx,
      routes,
    );
    expect(wwwGit.status).toBe(308);
    expect(wwwGit.headers.get("location")).toBe(
      "https://ombud.io/Infrawrench/Infrawrench.git/git-upload-pack",
    );

    // Requests carrying a credential or query token are not marked publicly cacheable.
    const withToken = await serve(
      new Request("https://git.infrawrench.com/acme/infra/archive/main.tar.gz?token=iwj_secret"),
      env,
      ctx,
      routes,
    );
    expect(withToken.status).toBe(301);
    expect(withToken.headers.get("location")).toBe(
      "https://ombud.io/acme/infra/archive/main.tar.gz?token=iwj_secret",
    );
    expect(withToken.headers.get("cache-control")).toBe("no-store");

    const withAuth = await serve(
      new Request("https://git.infrawrench.com/api/session", {
        headers: { authorization: "Bearer iwg_secret" },
      }),
      env,
      ctx,
      routes,
    );
    expect(withAuth.status).toBe(301);
    expect(withAuth.headers.get("cache-control")).toBe("no-store");

    // The canonical host itself is never redirected (even when SITE_ORIGIN is a legacy host).
    const apex = await serve(new Request("https://ombud.io/api/session"), env, ctx, routes);
    expect(apex.status).toBe(200);

    const legacyCanonical = await serve(
      new Request("https://git.infrawrench.com/api/session"),
      { ...env, SITE_ORIGIN: "https://git.infrawrench.com" },
      ctx,
      routes,
    );
    expect(legacyCanonical.status).toBe(200);
  });

  it("serves non-browser machine transports directly on git.infrawrench.com without redirecting", async () => {
    const handled: string[] = [];
    const ok = (label: string) => async (): Promise<Response> => {
      handled.push(label);
      return new Response(label, { status: 200 });
    };
    const machineRoutes: Routes = {
      ...routes,
      smartHttp: ok("smart-http"),
      terraformState: ok("terraform-state"),
      terraformPlan: ok("terraform-plan"),
      githubWebhook: ok("github-webhook"),
      ciSecretFiles: ok("ci-secret-files"),
      mcp: ok("mcp"),
    };

    const requests: Array<[string, RequestInit | undefined, string]> = [
      [
        "https://git.infrawrench.com/Infrawrench/Infrawrench.git/info/refs?service=git-receive-pack",
        { headers: { authorization: "Basic dXNlcjp0b2tlbg==" } },
        "smart-http",
      ],
      [
        "https://git.infrawrench.com/Infrawrench/Infrawrench.git/git-receive-pack",
        { method: "POST" },
        "smart-http",
      ],
      [
        "https://GIT.INFRAWRENCH.COM/Infrawrench/Infrawrench.git/git-upload-pack",
        { method: "POST" },
        "smart-http",
      ],
      [
        "https://git.infrawrench.com/Infrawrench/Infrawrench/terraform/prod/state/lock",
        { method: "LOCK" },
        "terraform-state",
      ],
      [
        "https://git.infrawrench.com/Infrawrench/Infrawrench/terraform/prod/runs/r1/plan",
        { method: "POST" },
        "terraform-plan",
      ],
      ["https://git.infrawrench.com/-/github/webhook", { method: "POST" }, "github-webhook"],
      ["https://git.infrawrench.com/-/ci/secret-files", { method: "POST" }, "ci-secret-files"],
      ["https://git.infrawrench.com/mcp", { method: "POST" }, "mcp"],
    ];

    for (const [url, init, expected] of requests) {
      const response = await serve(new Request(url, init), env, ctx, machineRoutes);
      expect(response.status, url).toBe(200);
      expect(await response.text(), url).toBe(expected);
      expect(response.headers.get("location"), url).toBeNull();
    }
    expect(handled).toEqual(requests.map(([, , expected]) => expected));
  });

  it("answers a route that throws with a 500 that says nothing", async () => {
    const broken: Routes = {
      ...routes,
      api: async () => {
        throw new Error("postgres://user:secret@host");
      },
    };
    const response = await serve(request("/api/session"), env, ctx, broken);
    expect(response.status).toBe(500);
    expect(await response.text()).toBe("Internal Server Error\n");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
  });
});

/** The `assets` binding with `not_found_handling: "single-page-application"`: the shell for any path. */
function assets(): NonNullable<Env["ASSETS"]> {
  return {
    fetch: async () =>
      new Response("<!doctype html>", { headers: { "content-type": "text/html; charset=utf-8" } }),
  } as unknown as NonNullable<Env["ASSETS"]>;
}

describe("what a commit message says about issues", () => {
  it("reads the closing keywords", () => {
    expect(closingNumbers("Fix the cache\n\nFixes #12, closes #3 and resolved: #7")).toEqual([
      12, 3, 7,
    ]);
    expect(closingNumbers("prefixes #12 are not fixes")).toEqual([]);
    expect(closingNumbers("See #4")).toEqual([]);
  });

  it("reads every mention, but not an anchor or an entity", () => {
    expect(mentionedNumbers("See #4 and (#5), not page#6, a/b#7 or &#8;")).toEqual([4, 5]);
  });
});
