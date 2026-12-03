import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildTestApi } from "@/http/testing";

// The GitHub half of the crypto domain (`/crypto/code`). The stores reach
// Postgres; these tests are about the transport: gates, decoded requests,
// statuses, the stores' refusals and what reaches the audit log.
vi.mock("@infrawrench/server-core/db/client", () => ({ db: {} }));
vi.mock("@/db/client", () => ({ db: {} }));

const mockListRepositories = vi.fn();
const mockCreate = vi.fn();
const mockUpdate = vi.fn();
const mockDelete = vi.fn();
const mockScan = vi.fn();
vi.mock("@infrawrench/server-core/code-crypto/repositories", () => ({
  listCodeCryptoRepositories: (...a: unknown[]) => mockListRepositories(...a),
  createCodeCryptoRepository: (...a: unknown[]) => mockCreate(...a),
  updateCodeCryptoRepository: (...a: unknown[]) => mockUpdate(...a),
  deleteCodeCryptoRepository: (...a: unknown[]) => mockDelete(...a),
  requestCodeCryptoScan: (...a: unknown[]) => mockScan(...a),
}));
const mockListAssets = vi.fn();
vi.mock("@infrawrench/server-core/code-crypto/assets", () => ({
  listCodeCryptoAssets: (...a: unknown[]) => mockListAssets(...a),
  codeCryptoCbomAssets: vi.fn(),
}));
const mockDismiss = vi.fn();
const mockRestore = vi.fn();
vi.mock("@infrawrench/server-core/code-crypto/dismissals", () => ({
  dismissCodeCryptoAsset: (...a: unknown[]) => mockDismiss(...a),
  restoreCodeCryptoAsset: (...a: unknown[]) => mockRestore(...a),
}));
const mockGetSettings = vi.fn();
const mockUpdateSettings = vi.fn();
vi.mock("@infrawrench/server-core/code-crypto/settings", () => ({
  getCodeCryptoSettings: (...a: unknown[]) => mockGetSettings(...a),
  updateCodeCryptoSettings: (...a: unknown[]) => mockUpdateSettings(...a),
}));
const mockLogAudit = vi.fn();
vi.mock("@/services/audit", () => ({ logAudit: (...a: unknown[]) => mockLogAudit(...a) }));

const { CryptoInputError } = await import("@infrawrench/server-core/crypto/errors");
const { cryptoDomain } = await import("@/http/domains/crypto/index");
const app = (permissions?: string[]) =>
  buildTestApi(cryptoDomain, {
    basePath: "/api/org/org-1/crypto/code",
    ...(permissions ? { permissions } : {}),
  });

const KEY = `ca1_${"ab".repeat(20)}`;
const REPO_ID = "8d3c2a4e-1f6b-4c3d-9e2a-7b5c4d3e2f1a";
const SCAN_ID = "1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed";

const counts = () => ({
  total: 3,
  byStatus: { vulnerable: 2, hybrid: 0, pq: 0, "not-affected": 0, unknown: 1 },
  byPriority: { 1: 1, 2: 2, 3: 0, 4: 0 },
});

const scan = (over: Record<string, unknown> = {}) => ({
  id: SCAN_ID,
  commitSha: "0123456789abcdef0123456789abcdef01234567",
  branch: "main",
  scannerVersion: "1",
  status: "done",
  trigger: "push",
  filesScanned: 120,
  assetsCount: 4,
  capsHit: ["file-size"],
  skippedCounts: { "too-large": 1, unsupported: 40 },
  error: null,
  startedAt: "2026-12-03T10:00:00.000Z",
  finishedAt: "2026-12-03T10:00:20.000Z",
  ...over,
});

const repository = (over: Record<string, unknown> = {}) => ({
  id: REPO_ID,
  installationId: 7,
  repo: "acme/api",
  enabled: true,
  defaultBranch: "main",
  counts: counts(),
  dismissedCount: 1,
  leakedPrivateKeys: 1,
  lastScan: scan(),
  runningScan: null,
  scanRequestedAt: null,
  lastError: null,
  createdAt: "2026-12-01T09:00:00.000Z",
  ...over,
});

const asset = (over: Record<string, unknown> = {}) => ({
  key: KEY,
  label: "RSA-2048",
  source: "static",
  repositoryId: REPO_ID,
  repo: "acme/api",
  commitSha: "0123456789abcdef0123456789abcdef01234567",
  url: "https://github.com/acme/api/blob/0123456789abcdef0123456789abcdef01234567/src/keys.js#L2",
  location: { kind: "file", path: "src/keys.js", line: 2, column: 21 },
  algorithm: "RSA",
  keySize: 2048,
  usage: "stored-key",
  status: "vulnerable",
  priority: 2,
  confidence: "confirmed",
  ruleId: "js.node-crypto.generate-key-pair",
  detail: { match: 'generateKeyPairSync("rsa"', language: "javascript" },
  ...over,
});

const post = (body: unknown) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});
const put = (body: unknown) => ({ ...post(body), method: "PUT" });

beforeEach(() => {
  vi.clearAllMocks();
});

describe("scanned repositories", () => {
  it("lists repositories with their counts, last scan and what the scan left out", async () => {
    mockListRepositories.mockResolvedValue({
      appConfigured: true,
      repositories: [repository()],
      limits: { maxRepositories: 100, scanNowCooldownSeconds: 60 },
    });
    const res = await app(["resources:read"]).request("/repositories");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(mockListRepositories).toHaveBeenCalledWith("org-1");
    expect(body.repositories[0]).toMatchObject({
      repo: "acme/api",
      counts: { total: 3, byStatus: { vulnerable: 2, unknown: 1 } },
      leakedPrivateKeys: 1,
      lastScan: { capsHit: ["file-size"], skippedCounts: { "too-large": 1 } },
    });
  });

  it("is refused without resources:read", async () => {
    const res = await app(["org:settings:write"]).request("/repositories");
    expect(res.status).toBe(403);
    expect(mockListRepositories).not.toHaveBeenCalled();
  });

  it("changes the list only with org:settings:write", async () => {
    const reader = app(["resources:read", "resources:write"]);
    const body = { installationId: 7, repo: "acme/api" };
    expect((await reader.request("/repositories", post(body))).status).toBe(403);
    expect((await reader.request(`/repositories/${REPO_ID}`, put({ enabled: false }))).status).toBe(
      403,
    );
    expect((await reader.request(`/repositories/${REPO_ID}`, { method: "DELETE" })).status).toBe(
      403,
    );
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it("adds a repository with 201 and audits its name", async () => {
    mockCreate.mockResolvedValue(
      repository({ lastScan: null, scanRequestedAt: "2026-12-03T10:00:00.000Z" }),
    );
    const res = await app(["org:settings:write"]).request(
      "/repositories",
      post({ installationId: 7, repo: "acme/api" }),
    );
    expect(res.status).toBe(201);
    expect(mockCreate).toHaveBeenCalledWith(
      "org-1",
      { installationId: 7, repo: "acme/api" },
      expect.anything(),
    );
    expect(mockLogAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "crypto.code.repository.create",
        entityId: REPO_ID,
        metadata: { repo: "acme/api", installationId: 7 },
      }),
    );
  });

  it("answers the store's refusals with their own status and sentence", async () => {
    mockCreate.mockRejectedValue(new CryptoInputError("acme/api is already on the list.", 409));
    const res = await app(["org:settings:write"]).request(
      "/repositories",
      post({ installationId: 7, repo: "acme/api" }),
    );
    expect(res.status).toBe(409);
    expect(JSON.stringify(await res.json())).toContain("already on the list");
    expect(mockLogAudit).not.toHaveBeenCalled();

    mockUpdate.mockRejectedValue(new CryptoInputError("Unknown repository", 404));
    const missing = await app(["org:settings:write"]).request(
      `/repositories/${REPO_ID}`,
      put({ enabled: false }),
    );
    expect(missing.status).toBe(404);
  });

  it("refuses a body that is not a repository before the store is asked", async () => {
    const admin = app(["org:settings:write"]);
    expect((await admin.request("/repositories", post({ repo: "acme/api" }))).status).toBe(400);
    expect(
      (await admin.request("/repositories", post({ installationId: "7", repo: "acme/api" })))
        .status,
    ).toBe(400);
    expect((await admin.request(`/repositories/${REPO_ID}`, put({ enabled: "yes" }))).status).toBe(
      400,
    );
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("turns a repository off and removes one with 204", async () => {
    mockUpdate.mockResolvedValue(repository({ enabled: false }));
    const off = await app(["org:settings:write"]).request(
      `/repositories/${REPO_ID}`,
      put({ enabled: false }),
    );
    expect(off.status).toBe(200);
    expect(mockUpdate).toHaveBeenCalledWith("org-1", REPO_ID, { enabled: false });

    mockDelete.mockResolvedValue({ id: REPO_ID, repo: "acme/api" });
    const removed = await app(["org:settings:write"]).request(`/repositories/${REPO_ID}`, {
      method: "DELETE",
    });
    expect(removed.status).toBe(204);
    expect(mockLogAudit).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: "crypto.code.repository.delete" }),
    );
  });

  it("queues a scan with resources:write and answers 202", async () => {
    mockScan.mockResolvedValue(repository({ scanRequestedAt: "2026-12-03T12:00:00.000Z" }));
    const res = await app(["resources:read", "resources:write"]).request(
      `/repositories/${REPO_ID}/scan`,
      { method: "POST" },
    );
    expect(res.status).toBe(202);
    expect((await res.json()).scanRequestedAt).toBe("2026-12-03T12:00:00.000Z");
    expect(mockScan).toHaveBeenCalledWith("org-1", REPO_ID, expect.anything());
    expect(mockLogAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "crypto.code.repository.scan", entityId: REPO_ID }),
    );
  });

  it("refuses a scan for a reader, and answers 409 while one is waiting or running", async () => {
    const reader = await app(["resources:read"]).request(`/repositories/${REPO_ID}/scan`, {
      method: "POST",
    });
    expect(reader.status).toBe(403);
    expect(mockScan).not.toHaveBeenCalled();

    mockScan.mockRejectedValue(
      new CryptoInputError("A scan of this repository is already running.", 409),
    );
    const busy = await app(["resources:write"]).request(`/repositories/${REPO_ID}/scan`, {
      method: "POST",
    });
    expect(busy.status).toBe(409);
    expect(mockLogAudit).not.toHaveBeenCalled();
  });
});

describe("code assets", () => {
  beforeEach(() => {
    mockListAssets.mockResolvedValue({
      assets: [asset()],
      totalCount: 1,
      counts: counts(),
      generatedAt: "2026-12-03T12:00:00.000Z",
    });
  });

  it("lists assets as static findings with the place on GitHub", async () => {
    const res = await app(["resources:read"]).request("/assets");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.assets[0]).toMatchObject({
      key: KEY,
      source: "static",
      repo: "acme/api",
      location: { kind: "file", path: "src/keys.js", line: 2 },
    });
    expect(body.assets[0].url).toContain("github.com/acme/api/blob/");
    expect(mockListAssets).toHaveBeenCalledWith("org-1", {
      repositoryId: undefined,
      status: undefined,
      priority: undefined,
      usage: undefined,
      path: undefined,
      dismissed: false,
      limit: undefined,
    });
  });

  it("passes the filters through, decoded", async () => {
    await app(["resources:read"]).request(
      `/assets?repositoryId=${REPO_ID}&status=vulnerable&priority=1&usage=key-exchange&path=src%2F&dismissed=true&limit=50`,
    );
    expect(mockListAssets).toHaveBeenCalledWith("org-1", {
      repositoryId: REPO_ID,
      status: "vulnerable",
      priority: 1,
      usage: "key-exchange",
      path: "src/",
      dismissed: true,
      limit: 50,
    });
  });

  it("refuses a filter value that is not one, and a caller without resources:read", async () => {
    const reader = app(["resources:read"]);
    expect((await reader.request("/assets?status=fine")).status).toBe(400);
    expect((await reader.request("/assets?priority=7")).status).toBe(400);
    expect((await reader.request("/assets?usage=nope")).status).toBe(400);
    expect((await reader.request("/assets?limit=0")).status).toBe(400);
    expect((await app(["org:settings:write"]).request("/assets")).status).toBe(403);
    expect(mockListAssets).not.toHaveBeenCalled();
  });

  it("dismisses with resources:write and audits the key and the repository, not the asset", async () => {
    mockDismiss.mockResolvedValue({
      repo: "acme/api",
      assetKey: KEY,
      reason: "Test fixture",
      dismissedBy: "Ada",
      dismissedAt: "2026-12-03T12:00:00.000Z",
    });
    const res = await app(["resources:write"]).request(
      "/dismissals",
      post({ repositoryId: REPO_ID, assetKey: KEY, reason: "Test fixture" }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      assetKey: KEY,
      reason: "Test fixture",
      dismissedBy: "Ada",
      dismissedAt: "2026-12-03T12:00:00.000Z",
    });
    expect(mockDismiss).toHaveBeenCalledWith("org-1", {
      repositoryId: REPO_ID,
      assetKey: KEY,
      reason: "Test fixture",
      userId: expect.anything(),
    });
    expect(mockLogAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "crypto.code.asset.dismissed",
        entityType: "crypto-code-asset",
        entityId: KEY,
        metadata: { repo: "acme/api", reason: "Test fixture" },
      }),
    );
  });

  it("refuses a malformed key, a reader, and a repository that is not the organization's", async () => {
    const writer = app(["resources:write"]);
    expect(
      (await writer.request("/dismissals", post({ repositoryId: REPO_ID, assetKey: "nope" })))
        .status,
    ).toBe(400);
    expect((await writer.request("/dismissals", post({ assetKey: KEY }))).status).toBe(400);
    expect(
      (
        await app(["resources:read"]).request(
          "/dismissals",
          post({ repositoryId: REPO_ID, assetKey: KEY }),
        )
      ).status,
    ).toBe(403);
    expect(mockDismiss).not.toHaveBeenCalled();

    mockDismiss.mockRejectedValue(new CryptoInputError("Unknown repository", 404));
    const unknown = await writer.request(
      "/dismissals",
      post({ repositoryId: REPO_ID, assetKey: KEY }),
    );
    expect(unknown.status).toBe(404);
  });

  it("restores with 204, and answers 404 for an asset that was never dismissed", async () => {
    mockRestore.mockResolvedValue(true);
    const ok = await app(["resources:write"]).request(
      `/dismissals?repositoryId=${REPO_ID}&assetKey=${KEY}`,
      { method: "DELETE" },
    );
    expect(ok.status).toBe(204);
    expect(mockRestore).toHaveBeenCalledWith("org-1", REPO_ID, KEY);
    expect(mockLogAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "crypto.code.asset.restored", entityId: KEY }),
    );

    mockRestore.mockResolvedValue(false);
    const missing = await app(["resources:write"]).request(
      `/dismissals?repositoryId=${REPO_ID}&assetKey=${KEY}`,
      { method: "DELETE" },
    );
    expect(missing.status).toBe(404);
  });
});

describe("code scanning settings", () => {
  it("reads and writes with org:settings:write only", async () => {
    mockGetSettings.mockResolvedValue({ prCheckEnabled: true });
    expect((await app(["resources:read", "resources:write"]).request("/settings")).status).toBe(
      403,
    );
    const read = await app(["org:settings:write"]).request("/settings");
    expect(await read.json()).toEqual({ prCheckEnabled: true });

    mockUpdateSettings.mockResolvedValue({ prCheckEnabled: false });
    const saved = await app(["org:settings:write"]).request(
      "/settings",
      put({ prCheckEnabled: false }),
    );
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ prCheckEnabled: false });
    expect(mockUpdateSettings).toHaveBeenCalledWith("org-1", { prCheckEnabled: false });
    expect(mockLogAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "crypto.code.settings.update",
        metadata: { prCheckEnabled: false },
      }),
    );
    expect(
      (await app(["org:settings:write"]).request("/settings", put({ prCheckEnabled: "no" })))
        .status,
    ).toBe(400);
  });
});
