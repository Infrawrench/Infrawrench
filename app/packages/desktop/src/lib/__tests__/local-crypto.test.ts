import { describe, expect, it } from "vitest";
import type { CryptoAssetRow } from "@infrawrench/client-core";
import {
  filterLocalCrypto,
  localCryptoCbom,
  summarizeLocalCrypto,
  type LocalCryptoInventory,
} from "../local-crypto";

function asset(overrides: Partial<CryptoAssetRow>): CryptoAssetRow {
  return {
    key: `ca1_${"a".repeat(40)}`,
    label: "RSA-2048",
    source: "infrastructure",
    location: {
      kind: "resource",
      pluginId: "aws",
      accountId: "acc-1",
      resourceTypeId: "cert",
      resourceId: "cert-1",
    },
    algorithm: "RSA",
    keySize: 2048,
    usage: "certificate",
    status: "vulnerable",
    priority: 2,
    confidence: "confirmed",
    ruleId: "infrastructure.certificate-key",
    detail: {},
    ...overrides,
  };
}

const dismissal = {
  assetKey: `ca1_${"b".repeat(40)}`,
  dismissedAt: "2026-12-01T00:00:00.000Z",
  dismissedBy: null,
  reason: null,
};

const inventory: LocalCryptoInventory = {
  generatedAt: "2026-12-03T00:00:00.000Z",
  assets: [
    asset({}),
    asset({ key: dismissal.assetKey, label: "ECDSA P-256", algorithm: "ECDSA", dismissal }),
    asset({
      key: `ca1_${"c".repeat(40)}`,
      label: "unknown",
      algorithm: "unknown",
      source: "held-key",
      status: "unknown",
      usage: "ssh-user-key",
      location: { kind: "held-key", store: "ssh-keys", id: "k1" },
    }),
  ],
};

describe("local quantum readiness", () => {
  it("counts live assets only, keeps unknown its own bucket and has no endpoints", () => {
    const summary = summarizeLocalCrypto(inventory);
    expect(summary.counts.total).toBe(2);
    expect(summary.counts.byStatus).toMatchObject({ vulnerable: 1, unknown: 1, "not-affected": 0 });
    expect(summary.counts.bySource).toEqual({ infrastructure: 1, endpoint: 0, "held-key": 1 });
    expect(summary.dismissedCount).toBe(1);
    expect(summary.endpoints.total).toBe(0);
    expect(summary.timeline.nist.disallowedAfter).toBe(2035);
    expect(summary.timeline.nist.source.url).toMatch(/^https:\/\//);
  });

  it("applies the server's filters", () => {
    expect(filterLocalCrypto(inventory).assets.map((a) => a.label)).toEqual([
      "RSA-2048",
      "unknown",
    ]);
    expect(filterLocalCrypto(inventory, { dismissed: true }).assets.map((a) => a.label)).toEqual([
      "ECDSA P-256",
    ]);
    expect(filterLocalCrypto(inventory, { source: "held-key" }).totalCount).toBe(1);
    expect(filterLocalCrypto(inventory, { accountId: "acc-1" }).totalCount).toBe(1);
    expect(filterLocalCrypto(inventory, { accountId: "acc-2" }).totalCount).toBe(0);
    expect(filterLocalCrypto(inventory, { status: "unknown" }).assets[0]?.source).toBe("held-key");
    const capped = filterLocalCrypto(inventory, { limit: 1 });
    expect(capped.assets).toHaveLength(1);
    expect(capped.totalCount).toBe(2);
  });

  it("exports every asset, dismissed ones included", () => {
    const bom = JSON.parse(localCryptoCbom(inventory)) as {
      bomFormat: string;
      components: unknown[];
    };
    expect(bom.bomFormat).toBe("CycloneDX");
    expect(JSON.stringify(bom)).toContain("ECDSA");
  });
});
