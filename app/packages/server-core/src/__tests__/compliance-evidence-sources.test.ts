import { describe, expect, it, vi } from "vitest";
import type {
  CryptoAssetRow,
  LeakedSecret,
  LeakedSecretListResponse,
} from "@infrawrench/client-core";

vi.mock("../db/client", () => ({ db: {} }));
vi.mock("../access-review/feed", () => ({ listAccessReview: vi.fn() }));
vi.mock("../posture/feed", () => ({ listPosture: vi.fn() }));
vi.mock("../backups/feed", () => ({ listBackupCoverage: vi.fn() }));
vi.mock("../backups/drills", () => ({ listDrillCoverage: vi.fn() }));
vi.mock("../vulnerabilities/feed", () => ({ listVulnerabilities: vi.fn() }));
vi.mock("../jit-access/service", () => ({ listJitGrantIssues: vi.fn() }));
vi.mock("../ssh-recording/settings", () => ({ getSessionRecordingSettings: vi.fn() }));

const HINT = "sk_l…9f3a";
const leak = (over: Partial<LeakedSecret>): LeakedSecret => ({
  id: "l1",
  status: "rotated",
  scannerAccountId: "s",
  scannerAccountName: "GitHub org",
  scannerPluginId: "github",
  tokenType: "stripe_api_key",
  tokenTypeLabel: "Stripe secret key",
  ownerPluginId: "stripe",
  ownerPluginName: "Stripe",
  secretHint: HINT,
  repository: "acme/api",
  path: "config.ts",
  line: 3,
  commitSha: "abc123",
  url: null,
  upstreamState: "resolved",
  upstreamResolution: "revoked",
  validity: "active",
  publiclyLeaked: false,
  detectedAt: "2026-09-10T00:00:00Z",
  firstSeenAt: "2026-09-10T00:00:00Z",
  matchKind: "account",
  matchConfidence: "fingerprint",
  matchedAccountId: "acc",
  matchedAccountName: "Stripe live",
  matchedResourceId: null,
  matchedResourceName: null,
  matchedResourceTypeId: null,
  matchedPluginId: null,
  matchedFieldKey: null,
  candidateAccountIds: [],
  rotation: { mode: "account", manageUrl: null },
  rotatedAt: "2026-09-10T03:00:00Z",
  rotatedBy: "Ada",
  rotationMethod: "detected",
  dismissedReason: null,
  dismissedComment: null,
  dismissedAt: null,
  dismissedBy: null,
  upstreamResolvedAt: "2026-09-10T03:01:00Z",
  upstreamResolveError: null,
  canResolveUpstream: true,
  ...over,
});

const listLeakedSecrets = vi.fn(async (): Promise<LeakedSecretListResponse> => ({
  leaks: [
    leak({}),
    leak({
      id: "l2",
      status: "dismissed",
      rotatedAt: null,
      rotationMethod: null,
      dismissedAt: "2026-09-11T00:00:00Z",
      dismissedReason: "false-positive",
      dismissedComment: "test fixture",
      upstreamResolvedAt: null,
    }),
  ],
  counts: { open: 0, rotated: 1, dismissed: 1, resolved: 0 },
  scanners: [
    {
      accountId: "s",
      accountName: "GitHub org",
      pluginId: "github",
      label: "Secret scanning",
      canResolve: true,
      returnsSecretValue: true,
      lastScannedAt: "2026-10-01T00:00:00Z",
      lastError: null,
      lastCount: 2,
    },
  ],
  generatedAt: "2026-10-01T00:00:00Z",
}));
vi.mock("../leaked-secrets/store", () => ({ listLeakedSecrets }));

vi.mock("../scorecards/store", () => ({
  listScorecardRecords: async () => [{ id: "sc1" }],
  scorecardToWire: () => ({
    id: "sc1",
    name: "Production readiness",
    description: null,
    checks: [],
    levels: [{ key: "bronze", name: "Bronze", minScore: 50, color: null }],
    applicableTiers: [],
    alertOnLevelDrop: true,
    enabled: true,
    isDefault: true,
    lastEvaluatedAt: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  }),
  listScorecardResults: async () => [
    {
      scorecardId: "sc1",
      scorecardName: "Production readiness",
      serviceId: "svc1",
      score: 30,
      level: null,
      levelName: null,
      checks: [
        {
          checkId: "r",
          type: "has_runbook",
          name: "Has runbook",
          weight: 1,
          status: "fail",
          detail: "No runbook linked",
        },
      ],
      evaluatedAt: "2026-09-30T23:00:00Z",
    },
  ],
}));
vi.mock("../scorecards/org-snapshots", () => ({
  listOrgScorecardTrend: async () => [
    // Before the period: not evidence of it.
    { day: "2026-06-30", score: 40, grade: "F", pillars: {} },
    { day: "2026-08-01", score: 72, grade: "C", pillars: { posture: 80 } },
    { day: "2026-09-30", score: 84, grade: "B", pillars: { posture: 90 } },
  ],
}));
vi.mock("../service-catalog/store", () => ({
  listServiceRecords: async () => [
    { id: "svc1", name: "Checkout API", slug: "checkout", tier: 1, ownerTeam: "Payments" },
  ],
}));

const cryptoAsset = (n: number, over: Partial<CryptoAssetRow> = {}): CryptoAssetRow => ({
  key: `ca1_${String(n).padStart(40, "0")}`,
  label: "X25519",
  source: "endpoint",
  location: { kind: "endpoint", host: "api.example.com", port: 443, protocol: "tls" },
  algorithm: "X25519",
  usage: "key-exchange",
  status: "vulnerable",
  priority: 1,
  confidence: "confirmed",
  ruleId: "endpoint.tls-key-exchange",
  detail: {},
  ...over,
});
const cryptoInventory = (assets: CryptoAssetRow[], dismissed: CryptoAssetRow[]) => ({
  assets,
  dismissed,
  endpoints: {
    total: 1,
    byStatus: { vulnerable: 1, unknown: 0, hybrid: 0, pq: 0, unreachable: 0, "not-probed": 0 },
    discoveredOmitted: 0,
  },
  probingEnabled: true,
  generatedAt: "2026-10-01T00:00:00.000Z",
});
const listCryptoInventory = vi.fn();
vi.mock("../crypto/feed", () => ({ listCryptoInventory }));

const { getEvidenceEvaluator } = await import("../compliance/evidence");

const ctx = {
  organizationId: "org-1",
  period: { from: "2026-07-01", to: "2026-09-30" },
  start: new Date("2026-07-01T00:00:00Z"),
  end: new Date("2026-10-01T00:00:00Z"),
  now: new Date("2026-10-01T00:00:00Z"),
};

describe("leaked-credentials evidence", () => {
  it("logs the period's leaks without the secret hint anywhere in the pack files", async () => {
    const out = await getEvidenceEvaluator("leaked-credentials")!(ctx);
    expect(out.result.status).toBe("present");
    expect(out.result.itemCount).toBe(2);
    expect(out.csv).toContain("False positive");
    expect(out.csv).toContain('"3"'); // hours to rotate
    expect(out.csv).not.toContain(HINT);
    expect(JSON.stringify(out.json)).not.toContain(HINT);
    expect(JSON.stringify(out.json)).not.toContain("secretHint");
    // Everything fit in the first read, so no per-status reads.
    expect(listLeakedSecrets).toHaveBeenCalledTimes(1);
  });
});

describe("scorecards evidence", () => {
  it("reports a service below the lowest level as a gap with its failing checks", async () => {
    const out = await getEvidenceEvaluator("scorecards")!(ctx);
    expect(out.result.status).toBe("gap");
    expect(out.result.gaps).toEqual([
      '1 service(s) are below the Bronze level of "Production readiness"',
    ]);
    expect(out.csv).toContain("Checkout API");
    expect(out.csv).toContain("Has runbook: No runbook linked");
  });

  it("reports the org grade from the daily readings inside the period", async () => {
    const out = await getEvidenceEvaluator("scorecards")!(ctx);
    const metric = (key: string) => out.result.metrics.find((x) => x.key === key)?.value;
    expect(metric("orgGrade")).toBe("B 84 on 2026-09-30");
    expect(metric("orgGradeLowest")).toBe("C 72 on 2026-08-01");
    expect(metric("orgGradeReadings")).toBe(2);
  });
});

describe("crypto-inventory evidence", () => {
  const evaluate = () => getEvidenceEvaluator("crypto-inventory")!(ctx);

  it("is a gap while a vulnerable key exchange is neither migrated nor accepted", async () => {
    listCryptoInventory.mockResolvedValue(
      cryptoInventory(
        [cryptoAsset(1), cryptoAsset(2, { usage: "certificate", priority: 2, label: "RSA-2048" })],
        [],
      ),
    );
    const out = await evaluate();
    // Read without the organisation's SSH keys: the source's permission is resources:read.
    expect(listCryptoInventory).toHaveBeenCalledWith("org-1", { includeSshKeys: false });
    expect(out.result.status).toBe("gap");
    expect(out.result.gaps).toEqual([
      "1 quantum-vulnerable key exchange or encryption asset(s) are neither migrated nor accepted",
    ]);
    expect(out.result.itemCount).toBe(2);
    expect(out.csv).toContain('"tls://api.example.com:443"');
  });

  it("passes once it is accepted, and the pack names who accepted it and why", async () => {
    listCryptoInventory.mockResolvedValue(
      cryptoInventory(
        [cryptoAsset(2, { usage: "certificate", priority: 2, label: "RSA-2048" })],
        [
          cryptoAsset(1, {
            dismissal: {
              assetKey: `ca1_${"0".repeat(39)}1`,
              dismissedAt: "2026-09-20T00:00:00.000Z",
              dismissedBy: "Ada",
              reason: "retired in January",
            },
          }),
        ],
      ),
    );
    const out = await evaluate();
    expect(out.result.status).toBe("present");
    expect(out.result.gaps).toEqual([]);
    expect(out.result.metrics.find((x) => x.key === "accepted")?.value).toBe(1);
    expect(out.csv).toContain('"accepted"');
    expect(out.csv).toContain('"Ada"');
    expect(out.csv).toContain('"retired in January"');
  });

  it("reports no data for an empty inventory, never a pass", async () => {
    const empty = cryptoInventory([], []);
    empty.endpoints.total = 0;
    listCryptoInventory.mockResolvedValue(empty);
    const out = await evaluate();
    expect(out.result.status).toBe("no-data");
  });
});
