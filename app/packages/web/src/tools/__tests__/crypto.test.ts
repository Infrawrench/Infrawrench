import { describe, it, expect, vi, beforeEach } from "vitest";

// The feed's filter and counts are the real ones (they are pure); only the
// reads that touch the database are stubbed, they have their own tests.
process.env["DATABASE_URL"] ??= "postgres://test:test@localhost:5432/test";
process.env["ENCRYPTION_MASTER_KEY"] ??= Buffer.alloc(32, 1).toString("base64");

const mockListInventory = vi.fn();
vi.mock("@infrawrench/server-core/crypto/feed", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@infrawrench/server-core/crypto/feed")>()),
  listCryptoInventory: (...a: unknown[]) => mockListInventory(...a),
}));
const mockListEndpoints = vi.fn();
vi.mock("@infrawrench/server-core/crypto/endpoints", () => ({
  listCryptoEndpoints: (...a: unknown[]) => mockListEndpoints(...a),
}));
const mockDismiss = vi.fn();
const mockRestore = vi.fn();
vi.mock("@infrawrench/server-core/crypto/dismissals", () => ({
  dismissCryptoAsset: (...a: unknown[]) => mockDismiss(...a),
  restoreCryptoAsset: (...a: unknown[]) => mockRestore(...a),
}));
// People resolve through the role resolver (db); `grant` sets what they hold.
const mockResolve = vi.fn();
vi.mock("@infrawrench/server-core/permissions", () => ({
  resolveEffectivePermissions: (...a: unknown[]) => mockResolve(...a),
}));
const mockLogAudit = vi.fn();
vi.mock("../../services/audit", () => ({ logAudit: (...a: unknown[]) => mockLogAudit(...a) }));

const { CryptoInputError } = await import("@infrawrench/server-core/crypto/errors");
const { cryptoTools } = await import("../crypto");
const { toolInputJsonSchema } = await import("../json-schema");
const tools = cryptoTools();
const tool = (name: string) => tools.find((t) => t.name === name)!;
const auth = { userId: "u1", organizationId: "o1", source: "chat" as const };
const grant = (...permissions: string[]) =>
  mockResolve.mockResolvedValue({ permissions, role: null });

const KEY = (n: number) => `ca1_${String(n).padStart(40, "0")}`;

function resourceAsset(n: number, pluginId: string, status: string, priority: number) {
  return {
    key: KEY(n),
    label: "RSA-2048",
    source: "infrastructure",
    location: {
      kind: "resource",
      pluginId,
      accountId: pluginId === "aws" ? "a1" : "a2",
      resourceTypeId: "kms-key",
      resourceId: `r${n}`,
    },
    algorithm: "RSA",
    keySize: 2048,
    usage: "stored-key",
    status,
    priority,
    confidence: "confirmed",
    ruleId: "infrastructure.stored-key",
    detail: {},
  };
}

function inventory() {
  return {
    assets: [
      {
        ...resourceAsset(1, "aws", "vulnerable", 1),
        source: "endpoint",
        location: { kind: "endpoint", host: "example.com", port: 443, protocol: "tls" },
        usage: "key-exchange",
        ruleId: "endpoint.tls-key-exchange",
      },
      resourceAsset(2, "aws", "vulnerable", 2),
      resourceAsset(3, "gcp", "unknown", 2),
      {
        ...resourceAsset(4, "aws", "vulnerable", 3),
        source: "held-key",
        location: { kind: "held-key", store: "ssh-keys", id: "k1", label: "deploy" },
        usage: "ssh-user-key",
        ruleId: "held-key.ssh-keys",
      },
    ],
    dismissed: [
      {
        ...resourceAsset(9, "gcp", "vulnerable", 2),
        dismissal: {
          assetKey: KEY(9),
          dismissedAt: "2026-11-01T00:00:00.000Z",
          dismissedBy: "Ada",
          reason: "retiring",
        },
      },
    ],
    endpoints: {
      total: 1,
      byStatus: { vulnerable: 1, unknown: 0, hybrid: 0, pq: 0, unreachable: 0, "not-probed": 0 },
      discoveredOmitted: 0,
    },
    probingEnabled: true,
    generatedAt: "2026-12-01T00:00:00.000Z",
  };
}

const parse = (r: { content: Array<{ text: string }> }) => JSON.parse(r.content[0]!.text);
const keys = (out: { assets: Array<{ key: string }> }) => out.assets.map((a) => a.key);

describe("cryptoTools", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    grant("*");
  });

  it("gates each tool as its HTTP route is gated", () => {
    expect(Object.fromEntries(tools.map((t) => [t.name, [t.permission, t.risk]]))).toEqual({
      list_crypto_assets: ["resources:read", "read"],
      list_crypto_endpoints: ["resources:read", "read"],
      dismiss_crypto_asset: ["resources:write", "write"],
      restore_crypto_asset: ["resources:write", "write"],
    });
  });

  it("describes every input in a JSON Schema the MCP SDK can assert", () => {
    for (const t of tools) {
      const schema = toolInputJsonSchema(t.inputSchema) as { type?: string };
      expect(schema.type, t.name).toBe("object");
    }
  });

  it("list_crypto_assets filters but keeps whole-inventory counts", async () => {
    mockListInventory.mockResolvedValue(inventory());
    const out = parse(await tool("list_crypto_assets").handler({ priority: 2 }, auth));
    expect(mockListInventory).toHaveBeenCalledWith("o1", { includeSshKeys: true });
    expect(keys(out)).toEqual([KEY(2), KEY(3)]);
    expect(out.matchedCount).toBe(2);
    expect(out.truncated).toBe(false);
    expect(out.totalCount).toBe(4);
    expect(out.counts.byStatus).toMatchObject({ vulnerable: 3, unknown: 1 });
    expect(out.counts.bySource).toEqual({ infrastructure: 2, endpoint: 1, "held-key": 1 });
    expect(out.matchedCounts.total).toBe(2);
    expect(out.dismissedCount).toBe(1);
  });

  it("list_crypto_assets filters by source, status and account", async () => {
    mockListInventory.mockResolvedValue(inventory());
    const run = async (input: Record<string, unknown>) =>
      keys(parse(await tool("list_crypto_assets").handler(input, auth)));
    expect(await run({ source: "endpoint" })).toEqual([KEY(1)]);
    expect(await run({ status: "unknown" })).toEqual([KEY(3)]);
    // An account filter leaves out what belongs to no account.
    expect(await run({ accountId: "a1" })).toEqual([KEY(2)]);
  });

  it("list_crypto_assets lists the dismissed assets on request", async () => {
    mockListInventory.mockResolvedValue(inventory());
    const out = parse(await tool("list_crypto_assets").handler({ dismissed: true }, auth));
    expect(keys(out)).toEqual([KEY(9)]);
    expect(out.assets[0].dismissal.reason).toBe("retiring");
  });

  it("list_crypto_assets caps rows with limit and says so", async () => {
    mockListInventory.mockResolvedValue(inventory());
    const out = parse(await tool("list_crypto_assets").handler({ limit: 1 }, auth));
    expect(out.assets).toHaveLength(1);
    expect(out.matchedCount).toBe(4);
    expect(out.truncated).toBe(true);
  });

  it("list_crypto_assets leaves SSH keys out for a caller who cannot list them", async () => {
    grant("resources:read");
    mockListInventory.mockResolvedValue(inventory());
    await tool("list_crypto_assets").handler({}, auth);
    expect(mockListInventory).toHaveBeenCalledWith("o1", { includeSshKeys: false });
  });

  it("list_crypto_assets describes only the allowed providers to a narrowed agent", async () => {
    mockListInventory.mockResolvedValue(inventory());
    const agent = {
      ...auth,
      source: "mcp" as const,
      agentRegistrationId: "reg-1",
      scopes: ["resources:aws:read"],
    };
    const out = parse(await tool("list_crypto_assets").handler({ accountId: "a1" }, agent));
    expect(keys(out)).toEqual([KEY(2)]);
    // No trace of the GCP asset, the endpoint or the held key in the totals.
    expect(out.totalCount).toBe(1);
    expect(out.counts.total).toBe(1);
    expect(out.dismissedCount).toBe(0);
  });

  it("list_crypto_endpoints filters by status and protocol", async () => {
    const endpoint = (id: string, protocol: string, status: string) => ({
      id,
      host: `${id}.example.com`,
      port: protocol === "ssh" ? 22 : 443,
      protocol,
      origin: "manual",
      enabled: true,
      resource: null,
      createdAt: "2026-11-01T00:00:00.000Z",
      createdBy: null,
      status,
      latestProbe: null,
    });
    mockListEndpoints.mockResolvedValue({
      endpoints: [
        endpoint("e1", "tls", "vulnerable"),
        endpoint("e2", "ssh", "hybrid"),
        endpoint("e3", "tls", "not-probed"),
      ],
      probingEnabled: true,
      discoveredOmitted: 2,
      limits: {
        manualPerOrganization: 100,
        discoveredPerOrganization: 500,
        probeIntervalHours: 24,
        probeNowCooldownSeconds: 60,
      },
    });
    const ids = async (input: Record<string, unknown>) =>
      parse(await tool("list_crypto_endpoints").handler(input, auth)).endpoints.map(
        (e: { id: string }) => e.id,
      );
    expect(await ids({})).toEqual(["e1", "e2", "e3"]);
    expect(await ids({ protocol: "tls" })).toEqual(["e1", "e3"]);
    expect(await ids({ status: "hybrid" })).toEqual(["e2"]);
    const out = parse(await tool("list_crypto_endpoints").handler({ status: "pq" }, auth));
    expect(out.matchedCount).toBe(0);
    expect(out.totalCount).toBe(3);
    expect(out.discoveredOmitted).toBe(2);
    expect(mockListEndpoints).toHaveBeenCalledWith("o1");
  });

  it("dismiss_crypto_asset records the dismissal and audits it", async () => {
    const dismissal = {
      assetKey: KEY(2),
      dismissedAt: "2026-12-01T00:00:00.000Z",
      dismissedBy: "Ada",
      reason: "retiring",
    };
    mockDismiss.mockResolvedValue(dismissal);
    const out = parse(
      await tool("dismiss_crypto_asset").handler({ assetKey: KEY(2), reason: "retiring" }, auth),
    );
    expect(mockDismiss).toHaveBeenCalledWith("o1", {
      assetKey: KEY(2),
      reason: "retiring",
      userId: "u1",
    });
    expect(out.dismissed).toEqual(dismissal);
    expect(mockLogAudit).toHaveBeenCalledWith({
      organizationId: "o1",
      userId: "u1",
      action: "crypto.asset.dismissed",
      entityType: "crypto-asset",
      entityId: KEY(2),
      metadata: { reason: "retiring", source: "chat" },
    });
  });

  it("dismiss_crypto_asset answers a refused key as a tool error, with no audit", async () => {
    mockDismiss.mockRejectedValue(new CryptoInputError("assetKey is not an asset key"));
    const r = await tool("dismiss_crypto_asset").handler({ assetKey: "nope" }, auth);
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain("assetKey is not an asset key");
    expect(mockLogAudit).not.toHaveBeenCalled();
  });

  it("restore_crypto_asset restores and audits, and refuses what is not dismissed", async () => {
    mockRestore.mockResolvedValueOnce(true);
    const out = parse(await tool("restore_crypto_asset").handler({ assetKey: KEY(9) }, auth));
    expect(mockRestore).toHaveBeenCalledWith("o1", KEY(9));
    expect(out.restored).toEqual({ assetKey: KEY(9) });
    expect(mockLogAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "crypto.asset.restored", entityId: KEY(9) }),
    );

    mockLogAudit.mockClear();
    mockRestore.mockResolvedValueOnce(false);
    const refused = await tool("restore_crypto_asset").handler({ assetKey: KEY(8) }, auth);
    expect(refused.isError).toBe(true);
    expect(mockLogAudit).not.toHaveBeenCalled();
  });
});
