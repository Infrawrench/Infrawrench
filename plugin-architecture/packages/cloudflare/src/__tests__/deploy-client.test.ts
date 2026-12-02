/**
 * The deploy methods through `CloudflareClient` as a host holds it: requests
 * to a stubbed `fetch`, so the URLs, methods, token and bodies a live call
 * sends are what the deploy code meant. No network.
 */
import { hostClient } from "@infrawrench/plugin-base/effect";
import type { DeployedVersion } from "@infrawrench/plugin-base";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CloudflareClient } from "../client.js";
import { CloudflareApi } from "../clients/shared.js";
import { WorkersApiError, liveWorkersDeployCalls } from "../deploy-workers.js";
import { manifest } from "../plugin.js";

const version: DeployedVersion = {
  id: "acct1/iw-shop-main-web-aws-eu-west-2",
  version: "0f1e2d3c-0000-4000-8000-000000000000",
  region: "aws:eu-west-2",
  label: "workers iw-shop-main-web-aws-eu-west-2 v4",
  data: {
    accountId: "acct1",
    script: "iw-shop-main-web-aws-eu-west-2",
    subdomain: "acme",
    alias: "r0123456789",
    releaseId: "rel_4",
  },
};

let requests: Request[];

const ok = (result: unknown) =>
  new Response(JSON.stringify({ success: true, errors: [], messages: [], result }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

beforeEach(() => {
  requests = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request.clone());
    const { pathname } = new URL(request.url);
    if (pathname.endsWith("/zones")) return ok([{ id: "z1", account: { id: "acct1" } }]);
    if (pathname.endsWith("/deployments") && request.method === "GET") {
      return ok({
        deployments: [
          {
            id: "d1",
            created_on: "2026-12-01T00:00:00Z",
            versions: [{ version_id: "older", percentage: 100 }],
          },
        ],
      });
    }
    if (pathname.endsWith("/workers/subdomain")) return ok({ subdomain: "acme" });
    if (pathname.endsWith("/workers/scripts")) return ok([]);
    return ok({});
  });
});

afterEach(() => vi.unstubAllGlobals());

const client = () => hostClient(new CloudflareClient({ apiToken: "cf-token" }));

describe("CloudflareClient deploy methods", () => {
  it("declares the Workers target in its manifest", () => {
    expect(manifest.deployTarget?.targets.map((t) => t.id)).toEqual(["workers"]);
  });

  it("answers invoke details without calling Cloudflare", async () => {
    expect(await client().deployInvokeDetails(version)).toEqual({
      protocol: "http",
      origin: "https://r0123456789-iw-shop-main-web-aws-eu-west-2.acme.workers.dev",
      hostHeader: null,
    });
    expect(requests).toEqual([]);
  });

  it("deploys a version to 100% with the connection's token", async () => {
    await client().deployPromote(version);
    const base =
      "https://api.cloudflare.com/client/v4/accounts/acct1/workers/scripts/iw-shop-main-web-aws-eu-west-2";
    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      `GET ${base}/deployments`,
      `POST ${base}/deployments`,
    ]);
    const post = requests[1]!;
    expect(post.headers.get("authorization")).toBe("Bearer cf-token");
    expect(await post.json()).toEqual({
      strategy: "percentage",
      versions: [{ version_id: version.version, percentage: 100 }],
      annotations: { "workers/message": "Infrawrench Hosting promoted release:rel_4" },
    });
  });

  it("checks access with reads only", async () => {
    expect(await client().deployPreflight("workers", "aws:eu-west-2")).toEqual({
      ok: true,
      missing: [],
      problems: [],
      enabledRegions: [],
    });
    expect(requests.every((r) => r.method === "GET")).toBe(true);
  });

  it("sends a version upload as multipart, and an upload session's token in place of the connection's", async () => {
    const calls = liveWorkersDeployCalls(new CloudflareApi("cf-token"));
    const form = new FormData();
    form.set("metadata", JSON.stringify({ main_module: "index.js" }));
    form.set(
      "index.js",
      new File(["export default {}"], "index.js", { type: "application/javascript+module" }),
    );
    await calls.api("POST", "/accounts/acct1/workers/scripts/s/versions", form);
    await calls.api(
      "POST",
      "/accounts/acct1/workers/assets/upload?base64=true",
      new FormData(),
      "session-jwt",
    );
    const [upload, assets] = requests;
    expect(upload!.headers.get("authorization")).toBe("Bearer cf-token");
    expect(upload!.headers.get("content-type")).toMatch(/^multipart\/form-data; boundary=/);
    const body = await upload!.text();
    expect(body).toContain('name="metadata"');
    expect(body).toContain('filename="index.js"');
    expect(body).toContain("Content-Type: application/javascript+module");
    expect(assets!.headers.get("authorization")).toBe("Bearer session-jwt");
  });

  it("turns a failed envelope into an error carrying the status and codes", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          JSON.stringify({ success: false, errors: [{ code: 10007, message: "not found" }] }),
          {
            status: 404,
          },
        ),
    );
    const calls = liveWorkersDeployCalls(new CloudflareApi("cf-token"));
    const err = await calls
      .api("GET", "/accounts/acct1/workers/scripts/s/script-settings")
      .catch((e) => e);
    expect(err).toBeInstanceOf(WorkersApiError);
    expect(err).toMatchObject({ status: 404, codes: [10007] });
  });
});
