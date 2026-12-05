/**
 * The forge's GitHub App's webhook: the signature check, a check run's state
 * as a commit status, and the answers given before anything reaches the
 * database (the paths past them are covered by the database suites).
 */
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Env } from "../../env";
import { checkRunState, handleGithubWebhook, verifySignature } from "../webhook";

const SECRET = "test-webhook-secret-not-a-real-one";

const encode = (text: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(new TextEncoder().encode(text));

const sign = (body: string | Uint8Array, secret = SECRET, algorithm = "sha256"): string =>
  `${algorithm}=${createHmac(algorithm, secret).update(body).digest("hex")}`;

const ENV = {
  GITHUB_SYNC_APP_ID: "123456",
  GITHUB_SYNC_APP_SLUG: "infrawrench-test",
  GITHUB_SYNC_CLIENT_ID: "Iv23liTESTCLIENTID",
  GITHUB_SYNC_CLIENT_SECRET: "test-client-secret",
  GITHUB_SYNC_PRIVATE_KEY: "-----BEGIN RSA PRIVATE KEY-----\nAA==\n-----END RSA PRIVATE KEY-----",
  GITHUB_SYNC_WEBHOOK_SECRET: SECRET,
};
const env = (values: Record<string, string | undefined> = ENV): Env => values as unknown as Env;

const never = {
  enqueue: async (): Promise<never> => {
    throw new Error("nothing should be sent");
  },
};

const post = (body: string, headers: Record<string, string> = {}): Request =>
  new Request("https://git.example.com/-/github/webhook", {
    method: "POST",
    body,
    headers: { "content-type": "application/json", "x-github-event": "push", ...headers },
  });

describe("verifySignature", () => {
  const body = encode('{"zen":"Keep it logically awesome."}');

  it("accepts the body's HMAC-SHA256 under the secret, in either case of hex", async () => {
    const signature = sign(body);
    expect(await verifySignature(SECRET, body, signature)).toBe(true);
    expect(await verifySignature(SECRET, body, `sha256=${signature.slice(7).toUpperCase()}`)).toBe(
      true,
    );
  });

  it("rejects another secret, another body, a missing header and malformed ones", async () => {
    expect(await verifySignature(SECRET, body, sign(body, "another-secret"))).toBe(false);
    expect(await verifySignature(SECRET, encode('{"zen":"changed"}'), sign(body))).toBe(false);
    expect(await verifySignature(SECRET, body, null)).toBe(false);
    expect(await verifySignature(SECRET, body, "")).toBe(false);
    // GitHub's older header, SHA-1, is not taken.
    expect(await verifySignature(SECRET, body, sign(body, SECRET, "sha1"))).toBe(false);
    // The SHA-1 digest under the sha256 name is too short.
    expect(
      await verifySignature(SECRET, body, `sha256=${sign(body, SECRET, "sha1").slice(5)}`),
    ).toBe(false);
    expect(await verifySignature(SECRET, body, `sha256=${"z".repeat(64)}`)).toBe(false);
    expect(await verifySignature(SECRET, body, `sha256=${sign(body).slice(7)}00`)).toBe(false);
    expect(await verifySignature(SECRET, body, sign(body).slice(7))).toBe(false);
  });
});

describe("checkRunState", () => {
  it("maps a check run to a commit status", () => {
    expect(checkRunState("queued", null)).toBe("pending");
    expect(checkRunState("in_progress", null)).toBe("pending");
    expect(checkRunState("in_progress", "success")).toBe("pending");
    expect(checkRunState("completed", "success")).toBe("success");
    expect(checkRunState("completed", "neutral")).toBe("success");
    expect(checkRunState("completed", "skipped")).toBe("skipped");
    expect(checkRunState("completed", "cancelled")).toBe("error");
    expect(checkRunState("completed", "stale")).toBe("error");
    expect(checkRunState("completed", "failure")).toBe("failure");
    expect(checkRunState("completed", "timed_out")).toBe("failure");
    expect(checkRunState("completed", "action_required")).toBe("failure");
    expect(checkRunState("completed", null)).toBe("failure");
    expect(checkRunState("completed", undefined)).toBe("failure");
  });
});

describe("handleGithubWebhook", () => {
  it("takes only POST", async () => {
    const response = await handleGithubWebhook(
      new Request("https://git.example.com/-/github/webhook"),
      env(),
      never,
    );
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
  });

  it("is not there while any of the app's settings is missing", async () => {
    const body = '{"zen":"x"}';
    for (const key of Object.keys(ENV)) {
      const response = await handleGithubWebhook(
        post(body, { "x-hub-signature-256": sign(body) }),
        env({ ...ENV, [key]: key === "GITHUB_SYNC_APP_ID" ? "  " : undefined }),
        never,
      );
      expect(response.status).toBe(404);
    }
  });

  it("refuses a delivery without the right signature", async () => {
    const body = '{"zen":"x"}';
    for (const headers of [
      {},
      { "x-hub-signature-256": sign(body, "another-secret") },
      { "x-hub-signature-256": sign(body, SECRET, "sha1") },
      { "x-hub-signature": sign(body, SECRET, "sha1") },
    ]) {
      const response = await handleGithubWebhook(post(body, headers), env(), never);
      expect(response.status).toBe(401);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("refuses a body larger than GitHub sends before reading it", async () => {
    const response = await handleGithubWebhook(
      post("{}", { "content-length": String(27 * 1024 * 1024), "x-hub-signature-256": sign("{}") }),
      env(),
      never,
    );
    expect(response.status).toBe(413);
  });

  it("answers 400 for a signed body that is not a delivery", async () => {
    for (const body of ["not json", "[1,2,3]", '{"repository":"not an object"}', ""]) {
      const response = await handleGithubWebhook(
        post(body, { "x-hub-signature-256": sign(body) }),
        env(),
        never,
      );
      expect(response.status).toBe(400);
    }
  });
});
