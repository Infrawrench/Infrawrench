/**
 * The forge's GitHub App's own credentials: the private key as GitHub hands
 * it out (PKCS#1) or as PKCS#8, the RS256 JWT signed with WebCrypto, and the
 * user authorization address with its PKCE challenge.
 */
import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { type GithubAppConfig, appJwt, authorizeUrl, pkcs8Of } from "../app";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PKCS1 = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
const PKCS8 = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const PKCS8_DER = new Uint8Array(privateKey.export({ type: "pkcs8", format: "der" }));

const config = (key: string): GithubAppConfig => ({
  appId: "123456",
  slug: "infrawrench-test",
  clientId: "Iv23liTESTCLIENTID",
  clientSecret: "test-client-secret-not-a-real-one",
  privateKey: key,
  webhookSecret: "test-webhook-secret",
});

const fromBase64url = (text: string): Buffer => Buffer.from(text, "base64url");

/** Checks the JWT's signature with the public key and answers its header and claims. */
const verified = (jwt: string): { header: unknown; claims: Record<string, unknown> } => {
  const parts = jwt.split(".");
  expect(parts).toHaveLength(3);
  const [header, payload, signature] = parts as [string, string, string];
  expect(
    verify("RSA-SHA256", Buffer.from(`${header}.${payload}`), publicKey, fromBase64url(signature)),
  ).toBe(true);
  // base64url without padding.
  expect(jwt).not.toMatch(/[+/=]/);
  return {
    header: JSON.parse(fromBase64url(header).toString("utf8")),
    claims: JSON.parse(fromBase64url(payload).toString("utf8")) as Record<string, unknown>,
  };
};

describe("pkcs8Of", () => {
  it("wraps a PKCS#1 key into the PKCS#8 that Node itself would write", () => {
    expect(PKCS1).toContain("BEGIN RSA PRIVATE KEY");
    expect(Buffer.from(pkcs8Of(PKCS1)).equals(Buffer.from(PKCS8_DER))).toBe(true);
  });

  it("passes a PKCS#8 key through, and reads a key whose newlines are escaped", () => {
    expect(Buffer.from(pkcs8Of(PKCS8)).equals(Buffer.from(PKCS8_DER))).toBe(true);
    const escaped = PKCS1.trim().replace(/\n/g, "\\n");
    expect(escaped).not.toContain("\n");
    expect(Buffer.from(pkcs8Of(escaped)).equals(Buffer.from(PKCS8_DER))).toBe(true);
  });
});

describe("appJwt", () => {
  const now = Date.UTC(2026, 10, 30, 12, 0, 0);

  for (const [kind, key] of [
    ["PKCS#1", PKCS1],
    ["PKCS#8", PKCS8],
    ["PKCS#1 with escaped newlines", PKCS1.trim().replace(/\n/g, "\\n")],
  ] as const) {
    it(`signs RS256 with a ${kind} key, issued by the client id, for at most ten minutes`, async () => {
      const { header, claims } = verified(await appJwt(config(key), now));
      expect(header).toEqual({ alg: "RS256", typ: "JWT" });
      expect(claims.iss).toBe("Iv23liTESTCLIENTID");
      const iat = claims.iat as number;
      const exp = claims.exp as number;
      expect(Number.isInteger(iat) && Number.isInteger(exp)).toBe(true);
      expect(exp - iat).toBeLessThanOrEqual(600);
      // Valid now, with room for a clock that is a little behind GitHub's.
      expect(iat).toBeLessThan(now / 1000);
      expect(exp).toBeGreaterThan(now / 1000);
    });
  }

  it("does not verify under another key", async () => {
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwt = await appJwt(
      config(other.privateKey.export({ type: "pkcs1", format: "pem" }).toString()),
      Date.now(),
    );
    const [header, payload, signature] = jwt.split(".") as [string, string, string];
    expect(
      verify(
        "RSA-SHA256",
        Buffer.from(`${header}.${payload}`),
        publicKey,
        fromBase64url(signature),
      ),
    ).toBe(false);
  });
});

describe("authorizeUrl", () => {
  it("asks GitHub for the app's user authorization with an S256 PKCE challenge", async () => {
    const verifier = Buffer.from(Array.from({ length: 32 }, (_, i) => i * 7)).toString("base64url");
    const url = new URL(
      await authorizeUrl(
        config(PKCS1),
        "https://git.example.com/-/github/callback",
        "state-123",
        verifier,
      ),
    );
    expect(`${url.origin}${url.pathname}`).toBe("https://github.com/login/oauth/authorize");
    expect(url.searchParams.get("client_id")).toBe("Iv23liTESTCLIENTID");
    expect(url.searchParams.get("redirect_uri")).toBe("https://git.example.com/-/github/callback");
    expect(url.searchParams.get("state")).toBe("state-123");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toBe(
      createHash("sha256").update(verifier).digest("base64url"),
    );
    // Neither secret leaves in the address.
    expect(url.toString()).not.toContain("test-client-secret");
    expect(url.toString()).not.toContain(verifier);
  });
});
