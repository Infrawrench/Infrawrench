/**
 * How a plugin's `bearer-http` invoke details become the router's backend.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../../db/client.js", () => ({ db: {} }));

const { backendOf } = await import("../upload.js");

describe("backendOf for bearer-http", () => {
  const invoke = {
    protocol: "bearer-http",
    endpoint: "https://r-1a2b3c4d---iw-shop-main-web-abc123-nw.a.run.app",
    tokenHeader: "x-serverless-authorization",
  };

  it("is an invoke backend with the token's credential key and header", () => {
    expect(
      backendOf({
        runtime: "target",
        status: "ready",
        handle: { invoke, credentialKey: "d_x" },
      }),
    ).toEqual({
      kind: "invoke",
      protocol: "bearer-http",
      endpoint: invoke.endpoint,
      region: "",
      resource: "",
      qualifier: null,
      credentialKey: "d_x",
      tokenHeader: "x-serverless-authorization",
    });
  });

  it("carries constant headers, and is nothing without a credential key", () => {
    expect(
      backendOf({
        runtime: "target",
        status: "ready",
        handle: { invoke: { ...invoke, headers: { "x-a": "1" } }, credentialKey: "d_x" },
      }),
    ).toMatchObject({ headers: { "x-a": "1" } });
    expect(backendOf({ runtime: "target", status: "ready", handle: { invoke } })).toBeNull();
  });
});
