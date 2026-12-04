import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildTestApi } from "@/http/testing";

/**
 * `POST /api/api-keys/revoke`: the key in the body is the whole
 * authorization. The revocation itself is server-core's (tested there); this
 * covers the route, its answer and the audit row.
 */

process.env["ENCRYPTION_MASTER_KEY"] = Buffer.alloc(32, 1).toString("base64");

const revokeApiKeyByPossession = vi.fn();
vi.mock("@infrawrench/server-core/api-keys/revoke-by-possession", () => ({
  API_KEY_HASH_DOMAIN: "api-key",
  API_KEY_PREFIX: "iwk_",
  revokeApiKeyByPossession: (...args: unknown[]) => revokeApiKeyByPossession(...args),
}));

const logAudit = vi.fn();
vi.mock("@/services/audit", () => ({ logAudit: (...args: unknown[]) => logAudit(...args) }));

const { apiKeysDomain } = await import("@/http/domains/api-keys/index");

// No principal reaches these handlers; the test middleware's org caller is
// simply never read by them.
const app = buildTestApi(apiKeysDomain);

const revoke = (body: unknown) =>
  app.request("/api/api-keys/revoke", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const KEY = "iwk_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG";

describe("POST /api/api-keys/revoke", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("revokes the key it is given and records it in the key's organization", async () => {
    revokeApiKeyByPossession.mockResolvedValue({
      id: "k1",
      organizationId: "org-9",
      userId: "user-9",
      name: "ci",
      prefix: "iwk_01234567",
    });
    const res = await revoke({ key: KEY });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ revoked: true });
    expect(revokeApiKeyByPossession).toHaveBeenCalledWith(KEY);
    expect(logAudit).toHaveBeenCalledWith({
      organizationId: "org-9",
      apiKeyId: "k1",
      action: "api_key.revoke",
      entityType: "api_key",
      entityId: "k1",
      metadata: { name: "ci", prefix: "iwk_01234567", via: "possession" },
    });
    // Nobody signed in did it: the row names the key, never its owner.
    expect(logAudit.mock.calls[0]![0]).not.toHaveProperty("userId");
  });

  it("answers revoked: false, and audits nothing, for an unknown or already revoked key", async () => {
    revokeApiKeyByPossession.mockResolvedValue(null);
    const res = await revoke({ key: "iwk_unknown" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ revoked: false });
    expect(logAudit).not.toHaveBeenCalled();
  });

  it("refuses a body without a key", async () => {
    const res = await revoke({});
    expect(res.status).toBe(400);
    expect(revokeApiKeyByPossession).not.toHaveBeenCalled();
  });
});
