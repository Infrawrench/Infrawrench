/**
 * The deploy methods through `AWSClient` as a host holds it: signed requests
 * to a stubbed `fetch`, so the paths, methods and signature a live call sends
 * are what the deploy code meant. No network.
 */
import { hostClient } from "@infrawrench/plugin-base/effect";
import type { DeployedVersion } from "@infrawrench/plugin-base";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AWSClient } from "../client.js";
import { manifest } from "../plugin.js";

const version: DeployedVersion = {
  id: "arn:aws:lambda:eu-west-2:123456789012:function:iw-shop-main-web",
  version: "4",
  region: "eu-west-2",
  label: "lambda iw-shop-main-web:4",
  data: { functionName: "iw-shop-main-web", packageType: "Zip" },
};

let requests: Request[];

beforeEach(() => {
  requests = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request);
    const { pathname } = new URL(request.url);
    if (request.method === "GET" && pathname.endsWith("/aliases/live")) {
      return new Response(JSON.stringify({ Type: "User", Message: "Alias not found" }), {
        status: 404,
        headers: { "x-amzn-ErrorType": "ResourceNotFoundException" },
      });
    }
    return new Response(JSON.stringify({ FunctionVersion: "4" }), { status: 200 });
  });
});

afterEach(() => vi.unstubAllGlobals());

const client = () =>
  hostClient(
    new AWSClient({ accessKeyId: "AKIAFAKE", secretAccessKey: "secret", region: "us-east-1" }),
  );

describe("AWSClient deploy methods", () => {
  it("declares the Lambda target in its manifest", () => {
    expect(manifest.deployTarget?.targets.map((t) => t.id)).toEqual(["lambda"]);
  });

  it("answers invoke details without calling AWS", async () => {
    expect(await client().deployInvokeDetails(version)).toEqual({
      protocol: "aws-lambda",
      endpoint: "https://lambda.eu-west-2.amazonaws.com",
      region: "eu-west-2",
      resource: "iw-shop-main-web",
      qualifier: "4",
    });
    expect(requests).toEqual([]);
  });

  it("creates the live alias with a signed request to the function's region", async () => {
    await client().deployPromote(version);
    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      "GET https://lambda.eu-west-2.amazonaws.com/2015-03-31/functions/iw-shop-main-web/aliases/live",
      "POST https://lambda.eu-west-2.amazonaws.com/2015-03-31/functions/iw-shop-main-web/aliases",
    ]);
    const create = requests[1]!;
    expect(create.headers.get("authorization")).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIAFAKE\/\d{8}\/eu-west-2\/lambda\/aws4_request/,
    );
    expect(await create.json()).toMatchObject({ Name: "live", FunctionVersion: "4" });
  });
});
