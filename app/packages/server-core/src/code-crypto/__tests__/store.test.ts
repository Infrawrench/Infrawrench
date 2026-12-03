import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CryptoAsset } from "@infrawrench/client-core";
import { fakePostgres } from "../../__tests__/helpers/fake-postgres";

const pg = fakePostgres();
vi.mock("../../db/client", () => ({ db: pg.db }));
vi.mock("../../db/client.js", () => ({ db: pg.db }));
vi.mock("../../github/app.js", () => ({
  isGithubAppConfigured: () => true,
  forgetInstallationToken: () => {},
  githubInstallationFetch: () => {
    throw new Error("the tests never call GitHub");
  },
}));

const store = await import("../store");
const { dismissCodeCryptoAsset, restoreCodeCryptoAsset } = await import("../dismissals");
const { createCodeCryptoRepository, listCodeCryptoRepositories, requestCodeCryptoScan } =
  await import("../repositories");
const { listCodeCryptoAssets, codeCryptoCbomAssets } = await import("../assets");
const { getCodeCryptoSettings, updateCodeCryptoSettings } = await import("../settings");
const { CryptoInputError } = await import("../../crypto/errors");

const NOW = new Date("2026-12-03T12:00:00Z");
const TS = "2026-12-03 11:00:00.000";
const KEY = `ca1_${"ab".repeat(20)}`;

const repositoryRow = (over: Record<string, unknown> = {}) => ({
  id: "repo-1",
  organizationId: "org-1",
  installationId: 7,
  repo: "Acme/Api",
  enabled: true,
  defaultBranch: "main",
  headSha: "c1",
  lastCheckedAt: TS,
  lastError: null,
  scanRequestedAt: null,
  scanRequestedByUserId: null,
  createdByUserId: null,
  createdAt: TS,
  updatedAt: TS,
  ...over,
});

const scanRow = (over: Record<string, unknown> = {}) => ({
  id: "scan-1",
  organizationId: "org-1",
  repositoryId: "repo-1",
  commitSha: "c1",
  branch: "main",
  scannerVersion: "1",
  status: "done",
  trigger: "push",
  requestedByUserId: null,
  filesScanned: 3,
  assetsCount: 2,
  capsHit: ["file-size"],
  skippedCounts: { "too-large": 1 },
  error: null,
  attempts: 1,
  leaseExpiresAt: null,
  startedAt: TS,
  finishedAt: TS,
  createdAt: TS,
  ...over,
});

const asset: CryptoAsset = {
  source: "static",
  location: { kind: "file", path: "src/keys.js", line: 2, column: 21 },
  algorithm: "RSA",
  keySize: 2048,
  usage: "stored-key",
  status: "vulnerable",
  priority: 2,
  confidence: "confirmed",
  ruleId: "js.node-crypto.generate-key-pair",
  detail: { match: 'generateKeyPairSync("rsa"', occurrence: 1, language: "javascript" },
};

beforeEach(() => pg.reset());

describe("the blob cache", () => {
  const cache = () => store.blobCache({ organizationId: "org-1", repositoryId: "repo-1" }, "2");

  it("reads only this organization's and this repository's results, at this scanner version", async () => {
    pg.queueRows([]);
    pg.queueRows([{ blobSha: "b1", path: "a.js", assets: [], skipped: null, bytes: 10 }]);
    const rows = await cache().load();
    expect(rows).toEqual([{ blobSha: "b1", path: "a.js", assets: [], skipped: null, bytes: 10 }]);
    const [prune, read] = pg.queries;
    // Results of an older scanner version are dropped, for this repository only.
    expect(prune!.sql).toContain('delete from "code_crypto_blob_results"');
    expect(prune!.sql).toContain('"scanner_version" <> $');
    for (const q of [prune!, read!]) {
      expect(q.sql).toContain('"code_crypto_blob_results"."organization_id" = $');
      expect(q.sql).toContain('"code_crypto_blob_results"."repository_id" = $');
      expect(q.params).toEqual(expect.arrayContaining(["org-1", "repo-1", "2"]));
    }
  });

  it("writes results under the organization, the repository, the path and the version", async () => {
    await cache().save([
      { blobSha: "b1", path: "a.js", assets: [], skipped: "too-large", bytes: 0 },
    ]);
    const insert = pg.lastQuery();
    expect(insert.sql).toContain('insert into "code_crypto_blob_results"');
    expect(insert.sql).toContain("on conflict do nothing");
    expect(insert.params).toEqual(
      expect.arrayContaining(["org-1", "repo-1", "b1", "a.js", "2", "too-large"]),
    );
  });

  it("removes stale results without leaving the repository", async () => {
    await cache().remove([{ blobSha: "b1", path: "a.js" }]);
    const q = pg.lastQuery();
    expect(q.sql).toContain('delete from "code_crypto_blob_results"');
    expect(q.sql).toContain('"code_crypto_blob_results"."organization_id" = $');
    expect(q.sql).toContain('"code_crypto_blob_results"."repository_id" = $');
    expect(q.params).toEqual(expect.arrayContaining(["org-1", "repo-1", "b1", "a.js"]));
  });
});

describe("claims", () => {
  it("claims a due repository only when its statement moves last_checked_at", async () => {
    pg.queueRows([
      repositoryRow({ id: "repo-1" }),
      repositoryRow({ id: "repo-2", lastCheckedAt: null }),
    ]);
    pg.queueRows([{ id: "repo-1" }]);
    pg.queueRows([]);
    const claimed = await store.claimDueRepositories(NOW, 10);
    expect(claimed.map((r) => r.id)).toEqual(["repo-1"]);
    const [candidates, first, second] = pg.queries;
    expect(candidates!.sql).toContain('inner join "github_installations"');
    expect(candidates!.sql).toContain('"github_installations"."deleted_at" is null');
    expect(candidates!.sql).toContain('"code_crypto_repositories"."enabled" = $');
    expect(candidates!.sql).toContain('"scan_requested_at" is not null');
    expect(first!.sql).toContain('"code_crypto_repositories"."last_checked_at" = $');
    expect(second!.sql).toContain('"code_crypto_repositories"."last_checked_at" is null');
  });

  it("starts a scan with an insert the one-running-scan index can refuse", async () => {
    pg.queueRows([]);
    pg.queueRows([]);
    const scan = await store.startScan(
      store_repository(),
      { commitSha: "c2", branch: "main", scannerVersion: "2", trigger: "push" },
      NOW,
    );
    expect(scan).toBeNull();
    const [insert, clear] = pg.queries;
    expect(insert!.sql).toContain('insert into "code_crypto_scans"');
    expect(insert!.sql).toContain("on conflict do nothing");
    expect(insert!.params).toEqual(expect.arrayContaining(["c2", "main", "2", "running", "push"]));
    // The request is answered either way.
    expect(clear!.sql).toContain('"scan_requested_at" = $');
  });

  it("writes a finished scan's assets by key before marking it done", async () => {
    pg.queueRows([]);
    pg.queueRows([{ id: "scan-1" }]);
    pg.queueRows([{ id: "scan-1" }]);
    await store.finishScan(
      store_scan(),
      { assets: [asset], filesScanned: 4, capsHit: ["tree"], skippedCounts: { binary: 2 } },
      NOW,
    );
    const [insert, done] = pg.queries;
    expect(insert!.sql).toContain('insert into "code_crypto_assets"');
    expect(insert!.params).toEqual(
      expect.arrayContaining(["org-1", "scan-1", "repo-1", "src/keys.js", 2, "RSA", 2048]),
    );
    expect(insert!.params.some((p) => typeof p === "string" && /^ca1_[0-9a-f]{40}$/.test(p))).toBe(
      true,
    );
    expect(done!.sql).toContain('update "code_crypto_scans"');
    expect(done!.sql).toContain('"code_crypto_scans"."status" = $');
    expect(done!.params).toEqual(expect.arrayContaining(["done", 4, 1]));
  });
});

function store_repository() {
  return {
    ...repositoryRow(),
    lastCheckedAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
  } as never;
}
function store_scan() {
  return {
    ...scanRow({ status: "running" }),
    startedAt: NOW,
    createdAt: NOW,
    finishedAt: null,
  } as never;
}

describe("dismissals", () => {
  it("names the repository by its lower-case name, so the decision outlives the row", async () => {
    pg.queueRows([{ repo: "Acme/Api" }]);
    pg.queueRows([]);
    pg.queueRows([
      { reason: "Test fixture", dismissedAt: TS, dismissedByName: "Ada", dismissedByEmail: null },
    ]);
    const dismissal = await dismissCodeCryptoAsset("org-1", {
      repositoryId: "repo-1",
      assetKey: KEY,
      reason: " Test fixture ",
      userId: "user-1",
    });
    const upsert = pg.queries[1]!;
    expect(upsert.sql).toContain('insert into "code_crypto_dismissals"');
    expect(upsert.sql).toContain('on conflict ("organization_id","repo","asset_key") do update');
    expect(upsert.params).toEqual(
      expect.arrayContaining(["org-1", "acme/api", KEY, "Test fixture"]),
    );
    expect(dismissal).toEqual({
      repo: "acme/api",
      assetKey: KEY,
      reason: "Test fixture",
      dismissedBy: "Ada",
      dismissedAt: "2026-12-03T11:00:00.000Z",
    });
  });

  it("refuses a key that is not one, and a repository that is not the organization's", async () => {
    await expect(
      dismissCodeCryptoAsset("org-1", { repositoryId: "repo-1", assetKey: "nope" }),
    ).rejects.toBeInstanceOf(CryptoInputError);
    expect(pg.queries).toEqual([]);
    pg.queueRows([]);
    await expect(
      dismissCodeCryptoAsset("org-1", { repositoryId: "other", assetKey: KEY }),
    ).rejects.toMatchObject({ status: 404 });
    expect(pg.lastQuery().sql).toContain('"code_crypto_repositories"."organization_id" = $');
  });

  it("restores by the same name and key", async () => {
    pg.queueRows([{ repo: "Acme/Api" }]);
    pg.queueRows([{ id: "d1" }]);
    expect(await restoreCodeCryptoAsset("org-1", "repo-1", KEY)).toBe(true);
    expect(pg.lastQuery().params).toEqual(expect.arrayContaining(["org-1", "acme/api", KEY]));
  });
});

describe("repositories", () => {
  it("lists repositories with live counts apart from dismissed ones", async () => {
    pg.queueRows([repositoryRow()]);
    pg.queueRows([scanRow({ id: "scan-2", status: "running", finishedAt: null }), scanRow()]);
    pg.queueRows([
      {
        scanId: "scan-1",
        status: "vulnerable",
        priority: 1,
        dismissed: false,
        leaked: 1,
        count: 3,
      },
      { scanId: "scan-1", status: "unknown", priority: 2, dismissed: false, leaked: 0, count: 1 },
      { scanId: "scan-1", status: "vulnerable", priority: 2, dismissed: true, leaked: 0, count: 2 },
    ]);
    const list = await listCodeCryptoRepositories("org-1");
    expect(list.appConfigured).toBe(true);
    const [repo] = list.repositories;
    expect(repo).toMatchObject({
      id: "repo-1",
      repo: "Acme/Api",
      dismissedCount: 2,
      leakedPrivateKeys: 1,
      lastScan: { id: "scan-1", capsHit: ["file-size"], skippedCounts: { "too-large": 1 } },
      runningScan: { id: "scan-2", status: "running" },
    });
    expect(repo!.counts.total).toBe(4);
    expect(repo!.counts.byStatus).toMatchObject({ vulnerable: 3, unknown: 1 });
    expect(repo!.counts.byPriority).toMatchObject({ 1: 3, 2: 1 });
    const counts = pg.queries[2]!;
    expect(counts.sql).toContain('left join "code_crypto_dismissals"');
    expect(counts.sql).toContain('lower("code_crypto_repositories"."repo")');
    expect(counts.sql).toContain('"code_crypto_assets"."organization_id" = $');
    // Only the finished scan is counted.
    expect(counts.params).toContain("scan-1");
    expect(counts.params).not.toContain("scan-2");
  });

  it("refuses an installation that is not the organization's", async () => {
    pg.queueRows([{ installationId: 7 }]);
    await expect(
      createCodeCryptoRepository("org-1", { installationId: 99, repo: "acme/api" }, "user-1"),
    ).rejects.toBeInstanceOf(CryptoInputError);
    await expect(
      createCodeCryptoRepository("org-1", { installationId: 7, repo: "not a repo" }, "user-1"),
    ).rejects.toBeInstanceOf(CryptoInputError);
  });

  it("asks for the first scan when a repository is added", async () => {
    pg.queueRows([{ installationId: 7 }]);
    pg.queueRows([]);
    pg.queueRows([repositoryRow({ scanRequestedAt: TS })]);
    const created = await createCodeCryptoRepository(
      "org-1",
      { installationId: 7, repo: "acme/api" },
      "user-1",
    );
    expect(created.scanRequestedAt).not.toBeNull();
    const insert = pg.lastQuery();
    expect(insert.sql).toContain('insert into "code_crypto_repositories"');
    expect(insert.sql).toContain("on conflict do nothing");
  });

  it("queues Scan now on the row and refuses a second one, a disabled repository and a running scan", async () => {
    pg.queueRows([repositoryRow({ enabled: false })]);
    await expect(requestCodeCryptoScan("org-1", "repo-1", "u", NOW)).rejects.toMatchObject({
      status: 409,
    });
    pg.queueRows([repositoryRow({ scanRequestedAt: TS })]);
    await expect(requestCodeCryptoScan("org-1", "repo-1", "u", NOW)).rejects.toMatchObject({
      status: 409,
    });
    pg.queueRows([repositoryRow()]);
    pg.queueRows([scanRow({ status: "running" })]);
    await expect(requestCodeCryptoScan("org-1", "repo-1", "u", NOW)).rejects.toMatchObject({
      status: 409,
    });

    pg.reset();
    pg.queueRows([repositoryRow()]);
    pg.queueRows([scanRow()]);
    pg.queueRows([repositoryRow({ scanRequestedAt: "2026-12-03 12:00:00.000" })]);
    pg.queueRows([scanRow()]);
    pg.queueRows([]);
    const queued = await requestCodeCryptoScan("org-1", "repo-1", "user-1", NOW);
    expect(queued.scanRequestedAt).toBe("2026-12-03T12:00:00.000Z");
    const update = pg.queries[2]!;
    expect(update.sql).toContain('update "code_crypto_repositories"');
    expect(update.sql).toContain('"scan_requested_at" is null');
    expect(update.params).toContain("user-1");
  });
});

describe("assets", () => {
  const assetRow = {
    id: "a1",
    organizationId: "org-1",
    scanId: "scan-1",
    repositoryId: "repo-1",
    assetKey: KEY,
    path: "src/keys.js",
    line: 2,
    column: 21,
    algorithm: "RSA",
    keySize: 2048,
    curve: null,
    usage: "stored-key",
    status: "vulnerable",
    priority: 2,
    confidence: "confirmed",
    ruleId: "js.node-crypto.generate-key-pair",
    detail: { match: 'generateKeyPairSync("rsa"' },
    createdAt: TS,
  };

  it("lists the newest finished scan's assets, live ones by default, with a link to the line", async () => {
    pg.queueRows([{ id: "repo-1", repo: "Acme/Api" }]);
    pg.queueRows([scanRow()]);
    pg.queueRows([{ status: "vulnerable", priority: 2, count: 1 }]);
    pg.queueRows([
      {
        ...assetRow,
        dismissalReason: null,
        dismissedAt: null,
        dismissedByName: null,
        dismissedByEmail: null,
      },
    ]);
    const list = await listCodeCryptoAssets("org-1", {
      status: "vulnerable",
      priority: 2,
      path: "src/100%_done",
    });
    expect(list.totalCount).toBe(1);
    expect(list.assets[0]).toMatchObject({
      key: KEY,
      label: "RSA-2048",
      source: "static",
      repositoryId: "repo-1",
      repo: "Acme/Api",
      commitSha: "c1",
      url: "https://github.com/Acme/Api/blob/c1/src/keys.js#L2",
      location: { kind: "file", path: "src/keys.js", line: 2, column: 21 },
    });
    expect(list.assets[0]!.dismissal).toBeUndefined();
    const page = pg.lastQuery();
    expect(page.sql).toContain('"code_crypto_dismissals"."id" is null');
    expect(page.sql).toContain('"code_crypto_assets"."organization_id" = $');
    expect(page.sql).toContain("escape");
    // The wildcard characters of a path are themselves.
    expect(page.params).toContain("src/100\\%\\_done%");
    expect(page.params).toContain("scan-1");
  });

  it("lists dismissed assets with their dismissal when asked", async () => {
    pg.queueRows([{ id: "repo-1", repo: "Acme/Api" }]);
    pg.queueRows([scanRow()]);
    pg.queueRows([{ status: "vulnerable", priority: 2, count: 1 }]);
    pg.queueRows([
      {
        ...assetRow,
        dismissalReason: "Fixture",
        dismissedAt: TS,
        dismissedByName: null,
        dismissedByEmail: "ada@example.com",
      },
    ]);
    const list = await listCodeCryptoAssets("org-1", { dismissed: true });
    expect(pg.lastQuery().sql).toContain('"code_crypto_dismissals"."id" is not null');
    expect(list.assets[0]!.dismissal).toEqual({
      assetKey: KEY,
      reason: "Fixture",
      dismissedBy: "ada@example.com",
      dismissedAt: "2026-12-03T11:00:00.000Z",
    });
  });

  it("answers an organization with no finished scan without asking for assets", async () => {
    pg.queueRows([{ id: "repo-1", repo: "Acme/Api" }]);
    pg.queueRows([scanRow({ status: "failed" })]);
    const list = await listCodeCryptoAssets("org-1");
    expect(list).toMatchObject({ assets: [], totalCount: 0 });
    expect(pg.queries).toHaveLength(2);
  });

  it("names a file by its repository in the CBOM and says how many assets were left out", async () => {
    pg.queueRows([{ id: "repo-1", repo: "Acme/Api" }]);
    pg.queueRows([scanRow()]);
    pg.queueRows([{ count: 3 }]);
    pg.queueRows([assetRow]);
    const { assets, omitted } = await codeCryptoCbomAssets("org-1");
    expect(omitted).toBe(2);
    expect(assets[0]!.location).toMatchObject({
      kind: "file",
      path: "github.com/Acme/Api/src/keys.js",
      line: 2,
    });
  });
});

describe("settings", () => {
  it("defaults to the cryptography section being on, and upserts a change", async () => {
    pg.queueRows([]);
    expect(await getCodeCryptoSettings("org-1")).toEqual({ prCheckEnabled: true });
    pg.queueRows([]);
    pg.queueRows([]);
    expect(await updateCodeCryptoSettings("org-1", { prCheckEnabled: false })).toEqual({
      prCheckEnabled: false,
    });
    expect(pg.lastQuery().sql).toContain('on conflict ("organization_id") do update');
  });
});
