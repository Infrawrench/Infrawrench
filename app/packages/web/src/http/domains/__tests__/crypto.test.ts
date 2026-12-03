import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildTestApi } from "@/http/testing";

// The feed and the stores reach Postgres; these tests are about the
// transport: gates, decoded requests, statuses, the store's refusals, the
// CBOM's content type and what reaches the audit log.
vi.mock("@infrawrench/server-core/db/client", () => ({ db: {} }));
vi.mock("@/db/client", () => ({ db: {} }));

const mockInventory = vi.fn();
const mockCbom = vi.fn();
const mockForge = vi.fn();
vi.mock("@infrawrench/server-core/crypto/feed", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@infrawrench/server-core/crypto/feed")>()),
  listCryptoInventory: (...a: unknown[]) => mockInventory(...a),
  exportCryptoCbom: (...a: unknown[]) => mockCbom(...a),
  cryptoForgeLink: (...a: unknown[]) => mockForge(...a),
}));
const mockDismiss = vi.fn();
const mockRestore = vi.fn();
vi.mock("@infrawrench/server-core/crypto/dismissals", () => ({
  dismissCryptoAsset: (...a: unknown[]) => mockDismiss(...a),
  restoreCryptoAsset: (...a: unknown[]) => mockRestore(...a),
}));
const mockListEndpoints = vi.fn();
const mockCreate = vi.fn();
const mockUpdate = vi.fn();
const mockDelete = vi.fn();
vi.mock("@infrawrench/server-core/crypto/endpoints", () => ({
  listCryptoEndpoints: (...a: unknown[]) => mockListEndpoints(...a),
  createCryptoEndpoint: (...a: unknown[]) => mockCreate(...a),
  updateCryptoEndpoint: (...a: unknown[]) => mockUpdate(...a),
  deleteCryptoEndpoint: (...a: unknown[]) => mockDelete(...a),
}));
const mockProbeNow = vi.fn();
vi.mock("@infrawrench/server-core/crypto/probe-now", () => ({
  probeCryptoEndpointNow: (...a: unknown[]) => mockProbeNow(...a),
}));
const mockGetSettings = vi.fn();
const mockUpdateSettings = vi.fn();
vi.mock("@infrawrench/server-core/crypto/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@infrawrench/server-core/crypto/settings")>()),
  getCryptoSettings: (...a: unknown[]) => mockGetSettings(...a),
  updateCryptoSettings: (...a: unknown[]) => mockUpdateSettings(...a),
}));
// The code inventory rides along in the CBOM; its own routes are in crypto-code.test.ts.
const mockCodeCbom = vi.fn();
vi.mock("@infrawrench/server-core/code-crypto/assets", () => ({
  codeCryptoCbomAssets: (...a: unknown[]) => mockCodeCbom(...a),
  listCodeCryptoAssets: vi.fn(),
}));
const mockLogAudit = vi.fn();
vi.mock("@/services/audit", () => ({ logAudit: (...a: unknown[]) => mockLogAudit(...a) }));

const { CryptoInputError } = await import("@infrawrench/server-core/crypto/errors");
const { cryptoDomain } = await import("@/http/domains/crypto/index");
const app = (permissions?: string[]) =>
  buildTestApi(cryptoDomain, {
    basePath: "/api/org/org-1/crypto",
    ...(permissions ? { permissions } : {}),
  });

const KEY = `ca1_${"ab".repeat(20)}`;
const ID = "8d3c2a4e-1f6b-4c3d-9e2a-7b5c4d3e2f1a";

const asset = (over: Record<string, unknown> = {}) => ({
  key: KEY,
  label: "RSA-2048",
  source: "infrastructure",
  location: {
    kind: "resource",
    pluginId: "cloud",
    accountId: "acct-1",
    resourceTypeId: "certificate",
    resourceId: "cert-1",
    field: "keyAlgorithm",
    displayName: "api cert",
  },
  algorithm: "RSA",
  keySize: 2048,
  usage: "certificate",
  status: "vulnerable",
  priority: 2,
  confidence: "confirmed",
  ruleId: "infrastructure.certificate-key",
  detail: { value: "RSA-2048", pluginName: "Cloud" },
  ...over,
});

const inventory = () => ({
  assets: [
    asset(),
    asset({
      key: `ca1_${"cd".repeat(20)}`,
      label: "X25519MLKEM768",
      source: "endpoint",
      location: { kind: "endpoint", host: "example.com", port: 443, protocol: "tls" },
      algorithm: "X25519MLKEM768",
      keySize: undefined,
      usage: "key-exchange",
      status: "hybrid",
      priority: 4,
      ruleId: "endpoint.tls-key-exchange",
      detail: { protocol: "tls" },
    }),
  ],
  dismissed: [
    asset({
      key: `ca1_${"ef".repeat(20)}`,
      dismissal: {
        assetKey: `ca1_${"ef".repeat(20)}`,
        dismissedAt: "2026-12-01T00:00:00.000Z",
        dismissedBy: "Ada",
        reason: null,
      },
    }),
  ],
  endpoints: {
    total: 2,
    byStatus: { vulnerable: 0, unknown: 0, hybrid: 1, pq: 0, unreachable: 1, "not-probed": 0 },
    discoveredOmitted: 0,
  },
  probingEnabled: true,
  generatedAt: "2026-12-03T12:00:00.000Z",
});

const endpoint = (over: Record<string, unknown> = {}) => ({
  id: ID,
  host: "example.com",
  port: 443,
  protocol: "tls",
  origin: "manual",
  enabled: true,
  resource: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  createdBy: "Ada",
  status: "not-probed",
  latestProbe: null,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  mockInventory.mockResolvedValue(inventory());
  mockCodeCbom.mockResolvedValue({ assets: [], omitted: 0 });
});

describe("crypto inventory routes", () => {
  it("summarizes live assets by status, priority and source, with the sourced timeline", async () => {
    const res = await app().request("/");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.counts).toMatchObject({
      total: 2,
      byStatus: { vulnerable: 1, hybrid: 1, unknown: 0 },
      byPriority: { "2": 1, "4": 1 },
      bySource: { infrastructure: 1, endpoint: 1, "held-key": 0 },
    });
    expect(body.dismissedCount).toBe(1);
    expect(body.endpoints.byStatus.unreachable).toBe(1);
    expect(body.timeline.nist).toMatchObject({ deprecatedAfter: 2030, disallowedAfter: 2035 });
    expect(body.timeline.nist.source.name).toBe("NIST IR 8547");
    expect(body.timeline.usFederal.source.url).toMatch(/^https:/);
    expect(body.timeline.cnsa.milestones.length).toBeGreaterThan(0);
  });

  it("is refused without resources:read", async () => {
    const res = await app(["org:settings:write"]).request("/");
    expect(res.status).toBe(403);
    expect(mockInventory).not.toHaveBeenCalled();
  });

  it("names the organization's SSH keys only to a caller who could list them", async () => {
    await app(["resources:read"]).request("/assets");
    expect(mockInventory).toHaveBeenLastCalledWith("org-1", { includeSshKeys: false });
    await app(["resources:read", "ssh-keys:read"]).request("/assets");
    expect(mockInventory).toHaveBeenLastCalledWith("org-1", { includeSshKeys: true });
  });

  it("filters the asset list and lists dismissed assets on request", async () => {
    const live = await (await app().request("/assets?status=hybrid&source=endpoint")).json();
    expect(live.totalCount).toBe(1);
    expect(live.assets[0].location).toEqual({
      kind: "endpoint",
      host: "example.com",
      port: 443,
      protocol: "tls",
    });
    const byPriority = await (await app().request("/assets?priority=2&limit=1")).json();
    expect(byPriority.assets.map((a: { key: string }) => a.key)).toEqual([KEY]);
    const byAccount = await (await app().request("/assets?accountId=acct-2")).json();
    expect(byAccount.totalCount).toBe(0);
    const dismissed = await (await app().request("/assets?dismissed=true")).json();
    expect(dismissed.assets).toHaveLength(1);
    expect(dismissed.assets[0].dismissal.dismissedBy).toBe("Ada");
  });

  it("refuses a filter value that is not one", async () => {
    expect((await app().request("/assets?status=fine")).status).toBe(400);
    expect((await app().request("/assets?priority=9")).status).toBe(400);
    expect((await app().request("/assets?limit=0")).status).toBe(400);
  });
});

describe("crypto dismissal routes", () => {
  it("dismisses with resources:write and audits the key, not the asset", async () => {
    mockDismiss.mockResolvedValue({
      assetKey: KEY,
      dismissedAt: "2026-12-03T12:00:00.000Z",
      dismissedBy: "test@example.com",
      reason: "Planned",
    });
    const res = await app().request("/dismissals", {
      method: "POST",
      body: JSON.stringify({ assetKey: KEY, reason: "Planned" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ assetKey: KEY, reason: "Planned" });
    expect(mockDismiss).toHaveBeenCalledWith("org-1", {
      assetKey: KEY,
      reason: "Planned",
      userId: "user-1",
    });
    await vi.waitFor(() => expect(mockLogAudit).toHaveBeenCalled());
    expect(mockLogAudit.mock.calls[0]![0]).toMatchObject({
      action: "crypto.asset.dismissed",
      entityType: "crypto-asset",
      entityId: KEY,
    });
  });

  it("refuses a malformed key or an overlong note before the store is asked", async () => {
    for (const body of [
      { assetKey: "cert-1" },
      { assetKey: KEY, reason: "x".repeat(501) },
      { reason: "no key" },
    ]) {
      const res = await app().request("/dismissals", {
        method: "POST",
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(400);
    }
    expect(mockDismiss).not.toHaveBeenCalled();
  });

  it("is refused for a reader", async () => {
    const res = await app(["resources:read"]).request("/dismissals", {
      method: "POST",
      body: JSON.stringify({ assetKey: KEY }),
    });
    expect(res.status).toBe(403);
    expect(mockDismiss).not.toHaveBeenCalled();
  });

  it("restores with 204, and answers 404 for a key that was never dismissed", async () => {
    mockRestore.mockResolvedValue(true);
    const ok = await app().request(`/dismissals?assetKey=${KEY}`, { method: "DELETE" });
    expect(ok.status).toBe(204);
    expect(mockRestore).toHaveBeenCalledWith("org-1", KEY);
    mockRestore.mockResolvedValue(false);
    const missing = await app().request(`/dismissals?assetKey=${KEY}`, { method: "DELETE" });
    expect(missing.status).toBe(404);
    expect((await app().request("/dismissals", { method: "DELETE" })).status).toBe(400);
  });
});

describe("crypto endpoint routes", () => {
  it("lists endpoints for a reader", async () => {
    mockListEndpoints.mockResolvedValue({
      endpoints: [
        endpoint({
          status: "unreachable",
          latestProbe: {
            checkedAt: "2026-12-03T12:00:00.000Z",
            tlsVersion: null,
            negotiatedGroup: null,
            hybridSupported: null,
            pqOnlySupported: null,
            certificate: null,
            ssh: null,
            errorClass: "blocked-address",
          },
        }),
      ],
      probingEnabled: true,
      discoveredOmitted: 0,
      limits: {
        manualPerOrganization: 100,
        discoveredPerOrganization: 500,
        probeIntervalHours: 24,
        probeNowCooldownSeconds: 60,
      },
    });
    const res = await app(["resources:read"]).request("/endpoints");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.endpoints[0]).toMatchObject({ status: "unreachable", origin: "manual" });
  });

  it("adds, edits and removes only with org:settings:write", async () => {
    const writer = app(["resources:read", "resources:write"]);
    const post = { method: "POST", body: JSON.stringify({ host: "example.com" }) };
    expect((await writer.request("/endpoints", post)).status).toBe(403);
    expect(
      (
        await writer.request(`/endpoints/${ID}`, {
          method: "PUT",
          body: JSON.stringify({ enabled: false }),
        })
      ).status,
    ).toBe(403);
    expect((await writer.request(`/endpoints/${ID}`, { method: "DELETE" })).status).toBe(403);
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it("creates with 201 and audits the target", async () => {
    mockCreate.mockResolvedValue(endpoint());
    const res = await app().request("/endpoints", {
      method: "POST",
      body: JSON.stringify({ host: "example.com", port: 443, protocol: "tls" }),
    });
    expect(res.status).toBe(201);
    expect(mockCreate).toHaveBeenCalledWith(
      "org-1",
      { host: "example.com", port: 443, protocol: "tls" },
      "user-1",
    );
    await vi.waitFor(() => expect(mockLogAudit).toHaveBeenCalled());
    expect(mockLogAudit.mock.calls[0]![0]).toMatchObject({
      action: "crypto.endpoint.create",
      entityId: ID,
      metadata: { host: "example.com", port: 443, protocol: "tls" },
    });
  });

  it("answers the store's refusals with their own status and sentence", async () => {
    mockCreate.mockRejectedValue(new CryptoInputError("That endpoint is already listed", 409));
    const conflict = await app().request("/endpoints", {
      method: "POST",
      body: JSON.stringify({ host: "example.com" }),
    });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ error: "That endpoint is already listed" });

    mockUpdate.mockRejectedValue(new CryptoInputError("Endpoint not found", 404));
    const missing = await app().request(`/endpoints/${ID}`, {
      method: "PUT",
      body: JSON.stringify({ enabled: false }),
    });
    expect(missing.status).toBe(404);

    mockDelete.mockRejectedValue(new CryptoInputError("Turn it off instead.", 409));
    expect((await app().request(`/endpoints/${ID}`, { method: "DELETE" })).status).toBe(409);
  });

  it("refuses a port out of range and a protocol that is not one", async () => {
    for (const body of [
      { host: "example.com", port: 0 },
      { host: "example.com", port: 70000 },
      { host: "example.com", protocol: "ftp" },
      {},
    ]) {
      const res = await app().request("/endpoints", { method: "POST", body: JSON.stringify(body) });
      expect(res.status).toBe(400);
    }
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("removes with 204", async () => {
    mockDelete.mockResolvedValue({ id: ID, host: "example.com", port: 443, protocol: "tls" });
    const res = await app().request(`/endpoints/${ID}`, { method: "DELETE" });
    expect(res.status).toBe(204);
    expect(mockDelete).toHaveBeenCalledWith("org-1", ID);
  });

  it("probes now with resources:write and returns the endpoint with its probe", async () => {
    mockProbeNow.mockResolvedValue(endpoint({ status: "hybrid" }));
    const res = await app(["resources:read", "resources:write"]).request(`/endpoints/${ID}/probe`, {
      method: "POST",
    });
    expect(res.status).toBe(200);
    expect((await res.json()).status).toBe("hybrid");
    expect(mockProbeNow).toHaveBeenCalledWith("org-1", ID);

    const reader = await app(["resources:read"]).request(`/endpoints/${ID}/probe`, {
      method: "POST",
    });
    expect(reader.status).toBe(403);
  });

  it("answers 409 while probing is off or inside the cooldown", async () => {
    mockProbeNow.mockRejectedValue(
      new CryptoInputError("Probing is turned off for this organization", 409),
    );
    const res = await app().request(`/endpoints/${ID}/probe`, { method: "POST" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Probing is turned off for this organization" });
  });
});

describe("crypto settings, CBOM and forge link", () => {
  const settings = {
    organizationId: "org-1",
    probingEnabled: true,
    defaultNewClassicalSeverity: "should-fix",
    lastDiscoveryAt: new Date("2026-12-03T00:00:00Z"),
    discoveredOmitted: 0,
  };

  it("reads and writes settings with org:settings:write, sending only the two settings", async () => {
    mockGetSettings.mockResolvedValue(settings);
    const read = await app().request("/settings");
    expect(await read.json()).toEqual({
      probingEnabled: true,
      defaultNewClassicalSeverity: "should-fix",
    });
    expect((await app(["resources:read", "resources:write"]).request("/settings")).status).toBe(
      403,
    );

    mockUpdateSettings.mockResolvedValue({ ...settings, probingEnabled: false });
    const saved = await app().request("/settings", {
      method: "PUT",
      body: JSON.stringify({ probingEnabled: false }),
    });
    expect(saved.status).toBe(200);
    expect((await saved.json()).probingEnabled).toBe(false);
    expect(mockUpdateSettings).toHaveBeenCalledWith("org-1", { probingEnabled: false });

    const bad = await app().request("/settings", {
      method: "PUT",
      body: JSON.stringify({ defaultNewClassicalSeverity: "ignore" }),
    });
    expect(bad.status).toBe(400);
  });

  it("downloads the CBOM as CycloneDX JSON", async () => {
    mockCbom.mockResolvedValue('{"bomFormat":"CycloneDX","specVersion":"1.7"}');
    const res = await app(["resources:read"]).request("/cbom");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/vnd.cyclonedx+json");
    expect(res.headers.get("content-disposition")).toContain("attachment");
    expect(JSON.parse(await res.text()).bomFormat).toBe("CycloneDX");
    expect(mockCbom).toHaveBeenCalledWith("org-1", { includeSshKeys: false }, []);
    expect(res.headers.get("x-infrawrench-code-assets-omitted")).toBeNull();
  });

  it("carries the code inventory in the CBOM and says when some of it was left out", async () => {
    const codeAsset = {
      source: "static",
      location: { kind: "file", path: "github.com/acme/api/src/keys.js", line: 2, column: 1 },
      algorithm: "RSA",
      usage: "stored-key",
      status: "vulnerable",
      priority: 2,
      confidence: "confirmed",
      ruleId: "js.node-crypto.generate-key-pair",
      detail: {},
    };
    mockCodeCbom.mockResolvedValue({ assets: [codeAsset], omitted: 12 });
    mockCbom.mockResolvedValue('{"bomFormat":"CycloneDX"}');
    const res = await app(["resources:read"]).request("/cbom");
    expect(res.status).toBe(200);
    expect(mockCodeCbom).toHaveBeenCalledWith("org-1");
    expect(mockCbom).toHaveBeenCalledWith("org-1", { includeSshKeys: false }, [codeAsset]);
    expect(res.headers.get("x-infrawrench-code-assets-omitted")).toBe("12");
  });

  it("links to the forge with no counts, and with the address only for git:read", async () => {
    mockForge.mockImplementation(async (_org: string, options: { includeUrl: boolean }) => ({
      connected: true,
      url: options.includeUrl ? "https://git.infrawrench.com/acme/-/cryptography" : null,
    }));
    const reader = await (await app(["resources:read"]).request("/forge")).json();
    expect(reader).toEqual({ connected: true, url: null });
    const gitReader = await (await app(["resources:read", "git:read"]).request("/forge")).json();
    expect(gitReader).toEqual({
      connected: true,
      url: "https://git.infrawrench.com/acme/-/cryptography",
    });
  });
});
