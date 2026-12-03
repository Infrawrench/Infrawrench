import type { CryptoPriority, CryptoUsage, QuantumStatus } from "./classify";
import { sha256Hex } from "./sha256";

/**
 * The one shape every source of the cryptography inventory produces.
 *
 * A source is where the asset was seen, and sources are never merged: a
 * static finding and an AI finding about the same line are two assets, each
 * labelled with its own source, and one never changes the other.
 */
export type CryptoAssetSource =
  /** The static scanner in `scan/`: deterministic, no model. */
  | "static"
  /** A model's own discovery. Never better than `possible`. */
  | "ai"
  /** A synced resource's field flagged `crypto` by its plugin. */
  | "infrastructure"
  /** What an endpoint answered in a TLS or SSH handshake. */
  | "endpoint"
  /** A key Infrawrench or the forge holds itself. */
  | "held-key"
  /** An alert imported from a code scanning provider. */
  | "code-scanning";

export const CRYPTO_ASSET_SOURCES: readonly CryptoAssetSource[] = [
  "static",
  "ai",
  "infrastructure",
  "endpoint",
  "held-key",
  "code-scanning",
];

/**
 * How sure the source is that the asset is what it says.
 *
 * - `confirmed`: read from the thing itself (a parsed certificate, an API
 *   call with a literal algorithm, a negotiated handshake).
 * - `likely`: a call whose algorithm follows from a default or from nearby
 *   text rather than a literal.
 * - `possible`: a signal only (a dependency, an expression the scanner could
 *   not evaluate, anything a model found).
 */
export type CryptoConfidence = "confirmed" | "likely" | "possible";

export const CRYPTO_CONFIDENCES: readonly CryptoConfidence[] = ["confirmed", "likely", "possible"];

/** Where an asset is. Lines and columns are 1-based. */
export type CryptoAssetLocation =
  | {
      kind: "file";
      /** Repository-relative, forward slashes. */
      path: string;
      line: number;
      column: number;
    }
  | {
      kind: "resource";
      pluginId: string;
      accountId: string;
      resourceTypeId: string;
      resourceId: string;
      /** The flagged field or output the algorithm was read from. */
      field?: string;
      displayName?: string;
    }
  | {
      kind: "endpoint";
      host: string;
      port: number;
      protocol: "tls" | "ssh";
    }
  | {
      kind: "held-key";
      /** Which store holds it: `ssh-keys`, `trusted-ssh-hosts`, `bastions`, `forge-user-keys`. */
      store: string;
      id: string;
      label?: string;
    };

/**
 * What a source knows beyond the common fields. Scalars only, and never a
 * value: no key bytes, no certificate private half, no secret. A committed
 * private key is described by its header and nothing after it.
 */
export interface CryptoAssetDetail {
  /**
   * The matched text, whitespace collapsed and capped (`normalizeCryptoMatch`).
   * For a private key this is the PEM header line and never the body.
   */
  match?: string;
  /**
   * Which one of several identical matches in the same file this is, counted
   * from 1 in file order. Part of the key, so a second identical call added
   * to a file is a new asset.
   */
  occurrence?: number;
  /**
   * A private key was found in the scanned content. The asset records its
   * type and location only; callers hand it to the leaked-credentials flow.
   */
  leakedPrivateKey?: boolean;
  /** The scanner's language id for the file. */
  language?: string;
  /** A preference list as found, comma separated (TLS groups, SSH algorithms). */
  list?: string;
  /** A hybrid or post-quantum entry is in the list but is not the preferred one. */
  hybridOffered?: boolean;
  /** `tls` or `ssh`, when the asset is a protocol setting. */
  protocol?: string;
  /** A dependency's package name. */
  library?: string;
  /** SHA-256 of the public key or certificate, the way `ssh-keygen -l` and browsers print it. */
  fingerprint?: string;
  /** A certificate's subject and issuer, as distinguished names. */
  subject?: string;
  issuer?: string;
  /** A certificate's validity, ISO 8601. */
  notBefore?: string;
  notAfter?: string;
  /** The certificate is a CA (basicConstraints). */
  ca?: boolean;
  /** The algorithm the certificate was signed with, which is its issuer's key type. */
  signatureAlgorithm?: string;
  /** Something a reader should know that is not a finding (from the classifier). */
  note?: string;
  [key: string]: string | number | boolean | null | undefined;
}

export interface CryptoAsset {
  source: CryptoAssetSource;
  location: CryptoAssetLocation;
  /** The classifier's name for the algorithm. */
  algorithm: string;
  /** Key size in bits. */
  keySize?: number;
  curve?: string;
  usage: CryptoUsage;
  status: QuantumStatus;
  priority: CryptoPriority;
  confidence: CryptoConfidence;
  /** The rule, parser or check that produced the asset. Stable; part of the key. */
  ruleId: string;
  detail: CryptoAssetDetail;
}

const MATCH_MAX = 200;

/**
 * Matched text in the form the key uses: runs of whitespace are one space,
 * the ends are trimmed, and the text is capped. Re-indenting a call or
 * breaking it across lines does not change it.
 */
export function normalizeCryptoMatch(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length > MATCH_MAX ? collapsed.slice(0, MATCH_MAX) : collapsed;
}

/** The fields the key is made of, in order. Exported for the tests. */
export function cryptoAssetKeyParts(asset: CryptoAsset): string[] {
  const common = [asset.source, asset.ruleId, asset.algorithm, asset.usage];
  const location = asset.location;
  switch (location.kind) {
    case "file":
      return [
        "file",
        ...common,
        location.path,
        asset.detail.match ?? "",
        String(asset.detail.occurrence ?? 1),
      ];
    case "resource":
      return [
        "resource",
        ...common,
        location.pluginId,
        location.accountId,
        location.resourceTypeId,
        location.resourceId,
        location.field ?? "",
      ];
    case "endpoint":
      return [
        "endpoint",
        ...common,
        location.host.toLowerCase(),
        String(location.port),
        location.protocol,
      ];
    case "held-key":
      return ["held-key", ...common, location.store, location.id];
  }
}

/**
 * A stable identity for an asset, used for dismissals, for finding
 * fingerprints and for telling what a version introduces.
 *
 * What it is made of, and why:
 *
 * - **A file asset** is its path, its rule, its algorithm and usage, the
 *   normalised matched text, and which identical match in the file it is.
 *   **Not the line or the column**: code above a finding moves it without
 *   changing it, and a dismissal that forgot itself on every edit would be
 *   worthless. The cost is that reordering two identical calls inside one
 *   file swaps their keys, which changes nothing anyone can see.
 * - **A resource asset** is the resource, the flagged field and the
 *   algorithm. A key rotated to another algorithm is a different asset, so a
 *   dismissal of the old one does not cover the new one.
 * - **An endpoint asset** is host, port, protocol and algorithm, for the
 *   same reason.
 * - **A held key** is its store, its id and its algorithm.
 *
 * Status, priority and confidence are left out on purpose: they are the
 * classifier's opinion and may change between scanner versions, and a
 * dismissal has to survive that. The key is `ca1_` and 40 hex characters of
 * SHA-256, so it carries no path and fits a column or a URL.
 */
export function cryptoAssetKey(asset: CryptoAsset): string {
  // A unit separator cannot appear in a path, a rule id or matched text
  // (control characters are whitespace-collapsed out of matches), so the
  // joined form is unambiguous.
  return `ca1_${sha256Hex(cryptoAssetKeyParts(asset).join("\u001f")).slice(0, 40)}`;
}

/**
 * The assets of `head` that `base` does not have, by `cryptoAssetKey`: what a
 * version introduces. An asset that only moved is not introduced; a second
 * identical call in a file is (its `occurrence` differs).
 */
export function diffIntroduced(
  base: readonly CryptoAsset[],
  head: readonly CryptoAsset[],
): CryptoAsset[] {
  const known = new Set(base.map(cryptoAssetKey));
  return head.filter((asset) => !known.has(cryptoAssetKey(asset)));
}

const STATUS_ORDER: Record<QuantumStatus, number> = {
  vulnerable: 0,
  unknown: 1,
  hybrid: 2,
  pq: 3,
  "not-affected": 4,
};

function locationSortKey(location: CryptoAssetLocation): string {
  switch (location.kind) {
    case "file":
      return `0\u001f${location.path}\u001f${String(location.line).padStart(8, "0")}\u001f${String(location.column).padStart(6, "0")}`;
    case "resource":
      return `1\u001f${location.pluginId}\u001f${location.accountId}\u001f${location.resourceTypeId}\u001f${location.resourceId}\u001f${location.field ?? ""}`;
    case "endpoint":
      return `2\u001f${location.host}\u001f${String(location.port).padStart(5, "0")}\u001f${location.protocol}`;
    case "held-key":
      return `3\u001f${location.store}\u001f${location.id}`;
  }
}

/** Order by location, then rule: the order a scan returns and a CBOM lists. */
export function compareCryptoAssetsByLocation(a: CryptoAsset, b: CryptoAsset): number {
  const ka = locationSortKey(a.location);
  const kb = locationSortKey(b.location);
  if (ka !== kb) return ka < kb ? -1 : 1;
  if (a.ruleId !== b.ruleId) return a.ruleId < b.ruleId ? -1 : 1;
  return a.algorithm < b.algorithm ? -1 : a.algorithm > b.algorithm ? 1 : 0;
}

/** Order by urgency: priority, then status (vulnerable and unknown first), then location. */
export function compareCryptoAssetsByUrgency(a: CryptoAsset, b: CryptoAsset): number {
  if (a.priority !== b.priority) return a.priority - b.priority;
  if (a.status !== b.status) return STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
  return compareCryptoAssetsByLocation(a, b);
}

export interface CryptoAssetCounts {
  total: number;
  byStatus: Record<QuantumStatus, number>;
  byPriority: Record<CryptoPriority, number>;
}

/** Counts for a summary. `unknown` is its own bucket and is never folded into another. */
export function countCryptoAssets(assets: readonly CryptoAsset[]): CryptoAssetCounts {
  const counts: CryptoAssetCounts = {
    total: assets.length,
    byStatus: { vulnerable: 0, hybrid: 0, pq: 0, "not-affected": 0, unknown: 0 },
    byPriority: { 1: 0, 2: 0, 3: 0, 4: 0 },
  };
  for (const asset of assets) {
    counts.byStatus[asset.status]++;
    counts.byPriority[asset.priority]++;
  }
  return counts;
}
