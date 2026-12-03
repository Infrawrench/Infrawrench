import { beforeEach, describe, expect, it, vi } from "vitest";
import { SCANNER_VERSION, type CryptoAsset } from "@infrawrench/client-core";
import type { CodeCryptoBlobCache } from "../scan";
import { FakeGithub, memoryCache } from "./fake-github";

/**
 * The pass against a fake GitHub and a store that is rows in memory. The
 * store's SQL has its own suite (`store.test.ts`); this one is about what
 * the pass decides: when a repository is scanned, what a scan records, and
 * that nothing is fetched twice.
 */
interface Repo {
  id: string;
  organizationId: string;
  installationId: number;
  repo: string;
  enabled: boolean;
  defaultBranch: string | null;
  headSha: string | null;
  lastCheckedAt: Date | null;
  lastError: string | null;
  scanRequestedAt: Date | null;
  scanRequestedByUserId: string | null;
}
interface Scan {
  id: string;
  organizationId: string;
  repositoryId: string;
  commitSha: string;
  branch: string;
  scannerVersion: string;
  status: "running" | "done" | "failed";
  trigger: "push" | "manual";
  attempts: number;
  leaseExpiresAt: Date | null;
  error: string | null;
  assets: CryptoAsset[];
  filesScanned: number;
  capsHit: string[];
  skippedCounts: Record<string, number>;
  createdAt: number;
}

const db = {
  repos: [] as Repo[],
  scans: [] as Scan[],
  caches: new Map<string, ReturnType<typeof memoryCache>>(),
  seq: 0,
};

vi.mock("../store", () => ({
  claimDueRepositories: async (now: Date) => {
    const due = db.repos.filter(
      (r) =>
        r.enabled &&
        (r.scanRequestedAt !== null ||
          r.lastCheckedAt === null ||
          now.getTime() - r.lastCheckedAt.getTime() > 5 * 60_000),
    );
    for (const r of due) r.lastCheckedAt = now;
    return due;
  },
  recordRepositoryCheck: async (
    id: string,
    check: { defaultBranch: string; headSha: string } | { error: string },
  ) => {
    const r = db.repos.find((x) => x.id === id)!;
    if ("error" in check) r.lastError = check.error;
    else Object.assign(r, check, { lastError: null });
  },
  latestScan: async (repositoryId: string) =>
    db.scans
      .filter((s) => s.repositoryId === repositoryId)
      .sort((a, b) => b.createdAt - a.createdAt)[0] ?? null,
  startScan: async (
    repository: Repo,
    input: {
      commitSha: string;
      branch: string;
      scannerVersion: string;
      trigger: "push" | "manual";
    },
    now: Date,
  ) => {
    repository.scanRequestedAt = null;
    if (db.scans.some((s) => s.repositoryId === repository.id && s.status === "running"))
      return null;
    const scan: Scan = {
      id: `scan-${++db.seq}`,
      organizationId: repository.organizationId,
      repositoryId: repository.id,
      ...input,
      status: "running",
      attempts: 1,
      leaseExpiresAt: new Date(now.getTime() + 60_000),
      error: null,
      assets: [],
      filesScanned: 0,
      capsHit: [],
      skippedCounts: {},
      createdAt: db.seq,
    };
    db.scans.push(scan);
    return scan;
  },
  claimUnfinishedScans: async (now: Date) =>
    db.scans
      .filter(
        (s) => s.status === "running" && (s.leaseExpiresAt === null || s.leaseExpiresAt <= now),
      )
      .map((scan) => {
        scan.attempts++;
        scan.leaseExpiresAt = new Date(now.getTime() + 60_000);
        return { scan, repository: db.repos.find((r) => r.id === scan.repositoryId)! };
      }),
  releaseScan: async (id: string, now: Date) => {
    db.scans.find((s) => s.id === id)!.leaseExpiresAt = now;
  },
  failScan: async (id: string, error: string) => {
    Object.assign(
      db.scans.find((s) => s.id === id)!,
      { status: "failed", error },
    );
  },
  finishScan: async (
    scan: Scan,
    result: {
      assets: CryptoAsset[];
      filesScanned: number;
      capsHit: string[];
      skippedCounts: Record<string, number>;
    },
  ) => {
    Object.assign(
      db.scans.find((s) => s.id === scan.id)!,
      { ...result, status: "done" },
    );
  },
  blobCache: (
    scope: { organizationId: string; repositoryId: string },
    version: string,
  ): CodeCryptoBlobCache => {
    const key = `${scope.organizationId}/${scope.repositoryId}/${version}`;
    let cache = db.caches.get(key);
    if (!cache) {
      cache = memoryCache();
      db.caches.set(key, cache);
    }
    return cache.cache;
  },
}));
vi.mock("../terraform", () => ({ loadTerraformCryptoAttributes: async () => new Map() }));
// No network: the real GitHub client throws if anything reaches it.
vi.mock("../../github/app", () => ({
  isGithubAppConfigured: () => true,
  forgetInstallationToken: () => {},
  githubInstallationFetch: () => {
    throw new Error("the tests never call GitHub");
  },
}));

const { runCodeCryptoPass, scanReason } = await import("../pass");

const RSA_JS = `import { generateKeyPairSync } from "node:crypto";
export const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
`;

function addRepo(over: Partial<Repo> = {}): Repo {
  const repo: Repo = {
    id: `repo-${db.repos.length + 1}`,
    organizationId: "org-1",
    installationId: 7,
    repo: "acme/api",
    enabled: true,
    defaultBranch: null,
    headSha: null,
    lastCheckedAt: null,
    lastError: null,
    scanRequestedAt: null,
    scanRequestedByUserId: null,
    ...over,
  };
  db.repos.push(repo);
  return repo;
}

const at = (minutes: number) => new Date(Date.UTC(2026, 11, 3, 12, minutes));

let github: FakeGithub;
beforeEach(() => {
  db.repos = [];
  db.scans = [];
  db.caches = new Map();
  db.seq = 0;
  github = new FakeGithub();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("runCodeCryptoPass", () => {
  it("scans a listed repository's default branch and stores what it found", async () => {
    const repo = addRepo();
    github.setRepo("acme/api", { "src/keys.js": RSA_JS, "README.md": "hello" }, "c1");
    const outcome = await runCodeCryptoPass({ github, now: at(0) });

    expect(outcome).toMatchObject({ repositoriesChecked: 1, scansStarted: 1, scansFinished: 1 });
    expect(repo).toMatchObject({ defaultBranch: "main", headSha: "c1", lastError: null });
    const [scan] = db.scans;
    expect(scan).toMatchObject({
      status: "done",
      commitSha: "c1",
      branch: "main",
      scannerVersion: SCANNER_VERSION,
      trigger: "push",
      filesScanned: 1,
    });
    expect(scan!.assets.map((a) => a.algorithm)).toContain("RSA");
    expect(scan!.skippedCounts["unsupported"]).toBe(1);
  });

  it("does not look again inside the interval, and does not rescan a head that has not moved", async () => {
    addRepo();
    github.setRepo("acme/api", { "src/keys.js": RSA_JS }, "c1");
    await runCodeCryptoPass({ github, now: at(0) });
    const afterFirst = { ...github.calls };

    await runCodeCryptoPass({ github, now: at(1) });
    expect(github.calls).toEqual(afterFirst);

    const later = await runCodeCryptoPass({ github, now: at(10) });
    expect(later).toMatchObject({ repositoriesChecked: 1, scansStarted: 0 });
    expect(github.calls.tree).toBe(afterFirst.tree);
    expect(db.scans).toHaveLength(1);
  });

  it("scans again when the head moves, fetching only the blobs that changed", async () => {
    addRepo();
    const fake = github.setRepo("acme/api", { "a.js": RSA_JS, "b.js": `${RSA_JS}// b\n` }, "c1");
    await runCodeCryptoPass({ github, now: at(0) });
    expect(github.calls.blob).toBe(2);

    fake.files.set("b.js", `${RSA_JS}// changed\n`);
    fake.headSha = "c2";
    const outcome = await runCodeCryptoPass({ github, now: at(10) });
    expect(outcome.scansFinished).toBe(1);
    expect(github.calls.blob).toBe(3);
    expect(db.scans.map((s) => s.commitSha)).toEqual(["c1", "c2"]);
  });

  it("starts a scan somebody asked for even when the head has not moved", async () => {
    const repo = addRepo();
    github.setRepo("acme/api", { "a.js": RSA_JS }, "c1");
    await runCodeCryptoPass({ github, now: at(0) });

    repo.scanRequestedAt = at(1);
    const outcome = await runCodeCryptoPass({ github, now: at(2) });
    expect(outcome.scansFinished).toBe(1);
    expect(db.scans.map((s) => s.trigger)).toEqual(["push", "manual"]);
    expect(repo.scanRequestedAt).toBeNull();
    // The same tree: every blob came from the cache.
    expect(github.calls.blob).toBe(1);
  });

  it("keeps organizations' and repositories' caches apart", async () => {
    addRepo({ id: "r1", organizationId: "org-1", repo: "acme/api" });
    addRepo({ id: "r2", organizationId: "org-2", repo: "other/api" });
    github.setRepo("acme/api", { "a.js": RSA_JS }, "c1");
    github.setRepo("other/api", { "a.js": RSA_JS }, "d1");
    await runCodeCryptoPass({ github, now: at(0) });
    // The same blob at the same path, and still fetched once for each.
    expect(github.calls.blob).toBe(2);
    expect([...db.caches.keys()].sort()).toEqual([
      `org-1/r1/${SCANNER_VERSION}`,
      `org-2/r2/${SCANNER_VERSION}`,
    ]);
  });

  it("records GitHub's refusal on the repository and scans nothing", async () => {
    const repo = addRepo();
    github.failWith = new Error("GitHub could not find that");
    const outcome = await runCodeCryptoPass({ github, now: at(0) });
    expect(outcome).toMatchObject({ repositoriesChecked: 1, scansStarted: 0 });
    expect(repo.lastError).toBe("GitHub could not find that");
    expect(db.scans).toEqual([]);
  });

  it("fails a scan that throws and does not retry the same commit on its own", async () => {
    addRepo();
    github.setRepo("acme/api", { "a.js": RSA_JS }, "c1");
    const tree = github.listTree.bind(github);
    github.listTree = async () => {
      throw new Error("tree refused");
    };
    const first = await runCodeCryptoPass({ github, now: at(0) });
    expect(first.scansFailed).toBe(1);
    expect(db.scans[0]).toMatchObject({ status: "failed", error: "tree refused" });

    github.listTree = tree;
    const second = await runCodeCryptoPass({ github, now: at(10) });
    expect(second.scansStarted).toBe(0);
    expect(db.scans).toHaveLength(1);
  });

  it("leaves a scan that ran out of time running and finishes it on a later pass", async () => {
    addRepo();
    const files: Record<string, string> = {};
    for (let i = 0; i < 6; i++) files[`k${i}.js`] = `${RSA_JS}// ${i}\n`;
    github.setRepo("acme/api", files, "c1");

    const first = await runCodeCryptoPass({
      github,
      now: at(0),
      limits: { deadlineMs: 0, concurrency: 1 },
    });
    expect(first).toMatchObject({ scansStarted: 1, scansContinuing: 1, scansFinished: 0 });
    expect(db.scans[0]!.status).toBe("running");

    // The step gave its lease back at the time it stopped (the real clock).
    const second = await runCodeCryptoPass({ github, now: new Date(Date.now() + 1_000) });
    expect(second.scansFinished).toBe(1);
    expect(db.scans).toHaveLength(1);
    expect(db.scans[0]).toMatchObject({ status: "done", filesScanned: 6, attempts: 2 });
  });

  it("runs a bounded number of scan steps a pass and leaves the rest for the next", async () => {
    for (const name of ["a/one", "a/two", "a/three"]) {
      addRepo({ repo: name });
      github.setRepo(name, { "k.js": RSA_JS }, `${name}-c1`);
    }
    const first = await runCodeCryptoPass({ github, now: at(0), maxScanSteps: 2 });
    expect(first).toMatchObject({ scansStarted: 3, scansFinished: 2 });
    const second = await runCodeCryptoPass({
      github,
      now: new Date(Date.now() + 1_000),
      maxScanSteps: 2,
    });
    expect(second.scansFinished).toBe(1);
    expect(db.scans.every((s) => s.status === "done")).toBe(true);
  });
});

describe("scanReason", () => {
  const done = { commitSha: "c1", scannerVersion: "1", status: "done" as const };
  it("is a push for a first scan, a moved head or a new scanner version", () => {
    expect(scanReason({ scanRequestedAt: null }, null, "c1", "1")).toBe("push");
    expect(scanReason({ scanRequestedAt: null }, done, "c2", "1")).toBe("push");
    expect(scanReason({ scanRequestedAt: null }, done, "c1", "2")).toBe("push");
    expect(scanReason({ scanRequestedAt: null }, done, "c1", "1")).toBeNull();
  });
  it("is manual when asked for, and nothing while a scan is in flight", () => {
    expect(scanReason({ scanRequestedAt: new Date() }, done, "c1", "1")).toBe("manual");
    expect(
      scanReason({ scanRequestedAt: new Date() }, { ...done, status: "running" }, "c2", "1"),
    ).toBeNull();
    expect(
      scanReason({ scanRequestedAt: null }, { ...done, status: "failed" }, "c1", "1"),
    ).toBeNull();
  });
});
