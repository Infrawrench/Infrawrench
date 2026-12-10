import { describe, expect, it } from "vitest";
import {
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
});
