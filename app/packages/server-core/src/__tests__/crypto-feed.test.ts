import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CryptoDismissal,
  CryptoEndpoint,
  CryptoEndpointListResponse,
  CryptoHeldKey,
} from "@infrawrench/client-core";
import { fakePostgres } from "./helpers/fake-postgres";

const pg = fakePostgres();
vi.mock("../db/client", () => ({ db: pg.db }));

const plugins = [
  {
    plugin: {
      manifest: { id: "cloud", displayName: "Cloud" },
      resourceTypes: [
        {
          id: "certificate",
          displayName: "Certificate",
          fields: [{ key: "keyAlgorithm", label: "Key", crypto: { role: "certificate-key" } }],
          outputs: [],
        },
      ],
    },
  },
];
vi.mock("../plugin-loader", () => ({ loadPlugins: async () => plugins }));

let heldKeys: CryptoHeldKey[] = [];
vi.mock("../crypto/held-keys", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../crypto/held-keys")>()),
  listCryptoHeldKeys: async () => ({ keys: heldKeys, sshHosts: [] }),
}));
let endpointList: CryptoEndpointListResponse;
vi.mock("../crypto/endpoints", () => ({ listCryptoEndpoints: async () => endpointList }));
let dismissals: CryptoDismissal[] = [];
vi.mock("../crypto/dismissals", () => ({ listCryptoDismissals: async () => dismissals }));

const {
  cryptoForgeLink,
  exportCryptoCbom,
  filterCryptoInventory,
  listCryptoInventory,
  summarizeCryptoInventory,
} = await import("../crypto/feed");

const endpoint = (
  id: string,
  host: string,
  status: CryptoEndpoint["status"],
  latestProbe: CryptoEndpoint["latestProbe"],
): CryptoEndpoint => ({
  id,
  host,
  port: 443,
  protocol: "tls",
  origin: "discovered",
  enabled: true,
  resource: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  createdBy: null,
  status,
  latestProbe,
});

const probe = (over: Partial<NonNullable<CryptoEndpoint["latestProbe"]>>) => ({
  checkedAt: "2026-12-02T00:00:00.000Z",
  tlsVersion: null,
  negotiatedGroup: null,
  hybridSupported: null,
  pqOnlySupported: null,
  certificate: null,
  ssh: null,
  errorClass: null,
  ...over,
});

/** The three reads `loadCryptoScanRows` makes, in order: resources, then accounts. */
function queueScanRows() {
  pg.queueRows([
    {
      id: "cert-1",
      pluginId: "cloud",
      resourceTypeId: "certificate",
      accountId: "acct-1",
      displayName: "api cert",
      fieldsJson: { keyAlgorithm: "RSA-2048" },
      outputsJson: {},
    },
    {
      id: "cert-2",
      pluginId: "cloud",
      resourceTypeId: "certificate",
      accountId: "acct-2",
      displayName: "edge cert",
      fieldsJson: { keyAlgorithm: "ML-DSA-65" },
      outputsJson: {},
    },
  ]);
  pg.queueRows([
    { id: "acct-1", displayName: "Production" },
    { id: "acct-2", displayName: "Edge" },
  ]);
}

beforeEach(() => {
  pg.reset();
  dismissals = [];
  heldKeys = [
    { store: "ssh-keys", id: "k1", label: "deploy", usage: "ssh-user-key", keyType: "ssh-ed25519" },
    { store: "trusted-ssh-hosts", id: "h1", label: "vm:22", usage: "ssh-host-key" },
  ];
  endpointList = {
    endpoints: [
      endpoint(
        "e1",
        "hybrid.example.com",
        "hybrid",
        probe({
          tlsVersion: "TLSv1.3",
          negotiatedGroup: "X25519MLKEM768",
          hybridSupported: "yes",
          certificate: { algorithm: "RSA", keySize: 2048, curve: null },
        }),
      ),
      endpoint(
        "e2",
        "internal.example.com",
        "unreachable",
        probe({ errorClass: "blocked-address" }),
      ),
      endpoint("e3", "new.example.com", "not-probed", null),
    ],
    probingEnabled: true,
    discoveredOmitted: 2,
    limits: {
      manualPerOrganization: 100,
      discoveredPerOrganization: 500,
      probeIntervalHours: 24,
      probeNowCooldownSeconds: 60,
    },
  };
});

describe("listCryptoInventory", () => {
  it("joins the three sources, each labelled, most urgent first", async () => {
    queueScanRows();
    const inventory = await listCryptoInventory("org-1");
    expect(inventory.assets.map((a) => [a.source, a.status, a.priority])).toEqual([
      ["infrastructure", "vulnerable", 2],
      ["endpoint", "vulnerable", 2],
      ["held-key", "unknown", 2],
      ["held-key", "vulnerable", 3],
      ["endpoint", "hybrid", 4],
      ["infrastructure", "pq", 4],
    ]);
    for (const asset of inventory.assets) {
      expect(asset.key).toMatch(/^ca1_[0-9a-f]{40}$/);
      expect(asset.label).not.toBe("");
    }
    expect(inventory.assets[0]!.label).toBe("RSA-2048");
  });

  it("makes no asset of an unreachable or unprobed endpoint, and counts them as what they are", async () => {
    queueScanRows();
    const inventory = await listCryptoInventory("org-1");
    const hosts = inventory.assets
      .filter((a) => a.location.kind === "endpoint")
      .map((a) => (a.location.kind === "endpoint" ? a.location.host : ""));
    expect(new Set(hosts)).toEqual(new Set(["hybrid.example.com"]));
    expect(inventory.endpoints).toEqual({
      total: 3,
      byStatus: { vulnerable: 0, unknown: 0, hybrid: 1, pq: 0, unreachable: 1, "not-probed": 1 },
      discoveredOmitted: 2,
    });
  });

  it("moves a dismissed asset out of the list and the counts, and keeps it reviewable", async () => {
    queueScanRows();
    const before = await listCryptoInventory("org-1");
    const accepted = before.assets[0]!;
    dismissals = [
      {
        assetKey: accepted.key,
        reason: "Planned",
        dismissedBy: "Ada",
        dismissedAt: "2026-12-02T00:00:00.000Z",
      },
      // A dismissal whose asset is gone is inert.
      {
        assetKey: `ca1_${"0".repeat(40)}`,
        reason: null,
        dismissedBy: null,
        dismissedAt: "2026-12-02T00:00:00.000Z",
      },
    ];
    queueScanRows();
    const after = await listCryptoInventory("org-1");
    expect(after.assets.map((a) => a.key)).not.toContain(accepted.key);
    expect(after.dismissed).toHaveLength(1);
    expect(after.dismissed[0]).toMatchObject({
      key: accepted.key,
      dismissal: { reason: "Planned" },
    });
    const summary = summarizeCryptoInventory(after);
    expect(summary.counts.total).toBe(before.assets.length - 1);
    expect(summary.dismissedCount).toBe(1);
    expect(summary.counts.byStatus.unknown).toBe(1);
    expect(summary.timeline.nist).toMatchObject({ deprecatedAfter: 2030, disallowedAfter: 2035 });
    expect(summary.timeline.nist.source.url).toMatch(/^https:\/\/nvlpubs\.nist\.gov\//);
    expect(summary.timeline.usFederal.milestones).toHaveLength(2);
    expect(summary.timeline.cnsa.source.name).toContain("CNSA 2.0");
  });

  it("leaves the organisation's SSH keys out for a caller who could not list them", async () => {
    queueScanRows();
    const inventory = await listCryptoInventory("org-1", { includeSshKeys: false });
    const stores = inventory.assets
      .filter((a) => a.location.kind === "held-key")
      .map((a) => (a.location.kind === "held-key" ? a.location.store : ""));
    expect(stores).toEqual(["trusted-ssh-hosts"]);
  });
});

describe("filterCryptoInventory", () => {
  it("filters by source, status, priority and account, and counts before the limit", async () => {
    queueScanRows();
    const inventory = await listCryptoInventory("org-1");
    expect(filterCryptoInventory(inventory, { source: "held-key" }).totalCount).toBe(2);
    expect(filterCryptoInventory(inventory, { status: "vulnerable" }).totalCount).toBe(3);
    expect(filterCryptoInventory(inventory, { priority: 4 }).totalCount).toBe(2);
    const account = filterCryptoInventory(inventory, { accountId: "acct-2" });
    expect(account.assets.map((a) => a.algorithm)).toEqual(["ML-DSA-65"]);
    const capped = filterCryptoInventory(inventory, { limit: 2 });
    expect(capped.assets).toHaveLength(2);
    expect(capped.totalCount).toBe(6);
    expect(capped.counts.bySource).toEqual({ infrastructure: 2, endpoint: 2, "held-key": 2 });
    expect(filterCryptoInventory(inventory, { dismissed: true }).assets).toEqual([]);
  });
});

describe("exportCryptoCbom", () => {
  it("exports every asset, dismissed ones included, as CycloneDX with no API-only fields", async () => {
    queueScanRows();
    const first = await listCryptoInventory("org-1");
    dismissals = [
      {
        assetKey: first.assets[0]!.key,
        reason: null,
        dismissedBy: null,
        dismissedAt: "2026-12-02T00:00:00.000Z",
      },
    ];
    queueScanRows();
    pg.queueRows([{ name: "Example Org" }]);
    const document = JSON.parse(await exportCryptoCbom("org-1"));
    expect(document.bomFormat).toBe("CycloneDX");
    expect(document.specVersion).toBe("1.7");
    expect(document.metadata.component.name).toBe("Example Org");
    const text = JSON.stringify(document);
    expect(text).toContain("RSA");
    expect(text).not.toContain("dismissal");
  });
});

describe("cryptoForgeLink", () => {
  it("is a link to the namespace's Cryptography page and nothing else", async () => {
    pg.queueRows([{ slug: "acme" }]);
    const link = await cryptoForgeLink("org-1", { includeUrl: true });
    expect(link).toEqual({
      connected: true,
      url: "https://git.infrawrench.com/acme?tab=cryptography",
    });
    expect(Object.keys(link).sort()).toEqual(["connected", "url"]);
  });

  it("withholds the address from a caller without git:read, and says when there is no namespace", async () => {
    pg.queueRows([{ slug: "acme" }]);
    expect(await cryptoForgeLink("org-1", { includeUrl: false })).toEqual({
      connected: true,
      url: null,
    });
    pg.queueRows([]);
    expect(await cryptoForgeLink("org-1", { includeUrl: true })).toEqual({
      connected: false,
      url: null,
    });
  });
});
