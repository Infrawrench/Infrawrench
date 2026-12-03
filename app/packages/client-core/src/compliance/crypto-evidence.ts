/**
 * The cryptography-inventory evidence (`crypto-inventory`), computed purely
 * from the quantum readiness inventory so it is testable without a database.
 *
 * What an auditor asks of "use of cryptography" that this answers from data
 * the product already holds:
 * - Is there an inventory of where public-key cryptography is used? (every
 *   asset, by status, priority and source)
 * - Has what is most exposed been dealt with? (the rule below)
 * - Which risks were accepted, by whom and why? (the dismissals)
 *
 * **The rule.** The source shows a gap while any asset is all three of:
 * quantum-vulnerable (`status: "vulnerable"`), priority 1 (key exchange or
 * encryption, the uses exposed to harvest-now-decrypt-later), and not
 * accepted with a dismissal. Everything else is a figure, never a gap:
 * vulnerable certificates and signing keys (priorities 2 and 3) migrate on
 * their own renewal cycle, and `unknown` assets are counted so they are seen.
 * Neither framework names an algorithm, so the evidence is that the
 * inventory exists and its most urgent part was migrated or reviewed.
 */
import type { CryptoAssetLocation } from "../crypto/asset";
import type { CryptoAssetRow, CryptoEndpointCounts, CryptoInventoryCounts } from "../crypto/api";
import { CRYPTO_INVENTORY_SOURCES } from "../crypto/api";
import { countCryptoAssets } from "../crypto/asset";
import { NIST_IR_8547_TIMELINE } from "../crypto/classify";

/** What the evaluator hands in: the inventory as the server assembles it. */
export interface CryptoEvidenceInput {
  /** Live assets: everything no dismissal covers. */
  assets: readonly CryptoAssetRow[];
  /** Assets a dismissal is holding off the list. */
  dismissed: readonly CryptoAssetRow[];
  endpoints: CryptoEndpointCounts;
  probingEnabled: boolean;
}

/** One asset as the pack lists it. No value is here because an asset never holds one. */
export interface CryptoEvidenceRecord {
  key: string;
  decision: "open" | "accepted";
  status: string;
  priority: number;
  source: string;
  algorithm: string;
  usage: string;
  confidence: string;
  /** Where the asset is, in one line. */
  location: string;
  acceptedAt: string | null;
  acceptedBy: string | null;
  acceptedReason: string | null;
}

export interface CryptoEvidenceSummary {
  /** Counts of the live assets. */
  counts: CryptoInventoryCounts;
  /** Live, quantum-vulnerable, priority 1: the assets the rule is about. */
  vulnerablePriority1: number;
  /** Live assets the inventory could not classify. Not safe, only unread. */
  unknown: number;
  /** Assets accepted with a dismissal. */
  accepted: number;
  /** Accepted assets that would otherwise be a gap. */
  acceptedVulnerablePriority1: number;
  endpoints: {
    total: number;
    /** Endpoints whose latest probe negotiated a hybrid or post-quantum key exchange. */
    hybridOrPq: number;
    vulnerable: number;
    /** Endpoints the latest probe did not reach, which says nothing about them. */
    unreachable: number;
    notProbed: number;
    /** Discovered endpoints past the cap, which are not probed. */
    discoveredOmitted: number;
  };
  probingEnabled: boolean;
  /** The years the figures are read against, with the document they come from. */
  timeline: { source: string; deprecatedAfter: number; disallowedAfter: number };
  /** Every asset, open ones first, most urgent first within each. */
  records: CryptoEvidenceRecord[];
}

/** An asset's location in one line: a resource, an endpoint or a held key. */
export function cryptoEvidenceLocation(location: CryptoAssetLocation): string {
  switch (location.kind) {
    case "resource": {
      const name = location.displayName ?? location.resourceId;
      const field = location.field ? ` (${location.field})` : "";
      return `${location.pluginId} ${location.resourceTypeId} ${name}${field}`;
    }
    case "endpoint":
      return `${location.protocol}://${location.host}:${location.port}`;
    case "held-key":
      return `${location.store} ${location.label ?? location.id}`;
    case "file":
      return `${location.path}:${location.line}`;
  }
}

function toRecord(asset: CryptoAssetRow, decision: "open" | "accepted"): CryptoEvidenceRecord {
  return {
    key: asset.key,
    decision,
    status: asset.status,
    priority: asset.priority,
    source: asset.source,
    algorithm: asset.label,
    usage: asset.usage,
    confidence: asset.confidence,
    location: cryptoEvidenceLocation(asset.location),
    acceptedAt: asset.dismissal?.dismissedAt ?? null,
    acceptedBy: asset.dismissal?.dismissedBy ?? null,
    acceptedReason: asset.dismissal?.reason ?? null,
  };
}

const isUrgent = (asset: CryptoAssetRow) => asset.status === "vulnerable" && asset.priority === 1;

export function summarizeCryptoEvidence(input: CryptoEvidenceInput): CryptoEvidenceSummary {
  const bySource = Object.fromEntries(
    CRYPTO_INVENTORY_SOURCES.map((source) => [source, 0]),
  ) as CryptoInventoryCounts["bySource"];
  for (const asset of input.assets) {
    if (asset.source in bySource) bySource[asset.source as keyof typeof bySource]++;
  }
  const counts: CryptoInventoryCounts = { ...countCryptoAssets(input.assets), bySource };
  const { byStatus } = input.endpoints;
  return {
    counts,
    vulnerablePriority1: input.assets.filter(isUrgent).length,
    unknown: counts.byStatus.unknown,
    accepted: input.dismissed.length,
    acceptedVulnerablePriority1: input.dismissed.filter(isUrgent).length,
    endpoints: {
      total: input.endpoints.total,
      hybridOrPq: byStatus.hybrid + byStatus.pq,
      vulnerable: byStatus.vulnerable,
      unreachable: byStatus.unreachable,
      notProbed: byStatus["not-probed"],
      discoveredOmitted: input.endpoints.discoveredOmitted,
    },
    probingEnabled: input.probingEnabled,
    timeline: {
      source: NIST_IR_8547_TIMELINE.source.name,
      deprecatedAfter: NIST_IR_8547_TIMELINE.deprecatedAfter,
      disallowedAfter: NIST_IR_8547_TIMELINE.disallowedAfter,
    },
    records: [
      ...input.assets.map((asset) => toRecord(asset, "open")),
      ...input.dismissed.map((asset) => toRecord(asset, "accepted")),
    ],
  };
}

/** Whether the inventory holds nothing at all: no asset, accepted or not, and no endpoint. */
export function cryptoEvidenceIsEmpty(summary: CryptoEvidenceSummary): boolean {
  return summary.records.length === 0 && summary.endpoints.total === 0;
}

/**
 * Plain-language gaps: the rule in the module note, and nothing else. An
 * accepted asset is a decision somebody recorded with their name, which is
 * what the control asks for; an unreachable endpoint and an `unknown` asset
 * are figures in the pack.
 */
export function cryptoEvidenceGaps(summary: CryptoEvidenceSummary): string[] {
  if (summary.vulnerablePriority1 === 0) return [];
  return [
    `${summary.vulnerablePriority1} quantum-vulnerable key exchange or encryption asset(s) are neither migrated nor accepted`,
  ];
}
