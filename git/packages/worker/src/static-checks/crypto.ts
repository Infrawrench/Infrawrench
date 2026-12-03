/**
 * The `crypto` static check: the RSA and elliptic-curve cryptography a
 * version introduces, by client-core's scanner (`crypto/scan`).
 *
 * - **Introduced only.** Each changed file is scanned as it is at the
 *   version's tip and as it was at the version's base, and what the tip has
 *   that the base did not (`diffIntroduced`, by `cryptoAssetKey`) is
 *   reported. What a repository already uses is the inventory's
 *   (`crypto-inventory.ts`), not every branch page's. A renamed file is
 *   compared with the file it was, so moving a file introduces nothing.
 * - **One finding an asset**, fingerprinted by the asset's key, which is not
 *   its line: code moving above it leaves it the same finding, and a
 *   dismissal stays.
 * - **Severity** is the repository's `newClassicalSeverity` for what is
 *   quantum-vulnerable. An algorithm the scanner could not read (`unknown`)
 *   and a dependency signal are notes: neither is evidence of a new use.
 *   Hybrid and post-quantum cryptography is not reported.
 * - **A committed private key is its type and its place.** The scanner never
 *   reads past the key's header line, and the finding carries no evidence
 *   text at all. The forge has no leaked-credentials flow to hand it to; the
 *   finding is the notice.
 */
import {
  NIST_IR_8547_TIMELINE,
  type CryptoAsset,
  cryptoAlgorithmLabel,
  cryptoAssetKey,
  cryptoRuleTitle,
  diffIntroduced,
} from "@infrawrench/client-core";
import {
  CryptoCheckOptions,
  type CryptoCheckSeverity,
  DEFAULT_CRYPTO_CHECK_SEVERITY,
  staticReviewerName,
} from "@infrawrench/git-contract";
import type { FindingInput } from "@infrawrench/server-core/git-review/findings";
import type { GitFindingSeverity } from "@infrawrench/server-core/db/schema";
import type { CryptoFileRef } from "../repo/reader";
import { FORGE_SCANNER_VERSION } from "./scanner";
import {
  CRYPTO_CHECK_LIMITS,
  type CryptoCheckSummary,
  type StaticCheck,
  type StaticResult,
  blobKey,
} from "./types";

const SEVERITY: Readonly<Record<CryptoCheckSeverity, GitFindingSeverity>> = {
  note: "note",
  "should-fix": "should_fix",
  "must-fix": "must_fix",
};

const USAGE: Readonly<Record<string, string>> = {
  "key-exchange": "key exchange",
  encryption: "encryption",
  signature: "signature",
  certificate: "certificate",
  "stored-key": "stored key",
  "ssh-host-key": "SSH host key",
  "ssh-user-key": "SSH user key",
  library: "library dependency",
};

const STATUS: Readonly<Record<string, string>> = {
  vulnerable: "quantum-vulnerable",
  hybrid: "hybrid (classical with post-quantum)",
  pq: "post-quantum",
  "not-affected": "not affected",
  unknown: "unknown (the algorithm could not be read)",
};

/** The fingerprint of an asset's finding: the same asset on a later version is the same finding. */
export const cryptoFindingFingerprint = (asset: CryptoAsset): string =>
  `${staticReviewerName("crypto")}:${cryptoAssetKey(asset)}`;

/** Whether an introduced asset is reported, and how severely. Null: not reported. */
export const cryptoFindingSeverity = (
  asset: CryptoAsset,
  configured: CryptoCheckSeverity,
): GitFindingSeverity | null => {
  if (asset.status === "hybrid" || asset.status === "pq" || asset.status === "not-affected") {
    return null;
  }
  if (asset.status === "unknown" || asset.usage === "library") return "note";
  return SEVERITY[configured];
};

/** A finding for one introduced asset. Words only: no key, and for a private key no quoted text. */
export const cryptoFinding = (asset: CryptoAsset, severity: GitFindingSeverity): FindingInput => {
  const leaked = asset.detail.leakedPrivateKey === true;
  const algorithm = cryptoAlgorithmLabel(asset);
  const lines = [
    `- Algorithm: ${algorithm}`,
    `- Usage: ${USAGE[asset.usage] ?? asset.usage}`,
    `- Status: ${STATUS[asset.status] ?? asset.status}`,
    `- Confidence: ${asset.confidence}`,
  ];
  const parts = [lines.join("\n")];
  if (leaked) {
    parts.push(
      "A private key is committed here. Only its type and its place are recorded; the key should be replaced and taken out of the repository's history.",
    );
  }
  if (asset.status === "vulnerable") {
    parts.push(
      `${NIST_IR_8547_TIMELINE.source.name} deprecates quantum-vulnerable public-key cryptography after ${NIST_IR_8547_TIMELINE.deprecatedAfter} and disallows it after ${NIST_IR_8547_TIMELINE.disallowedAfter}.`,
    );
  }
  if (typeof asset.detail.note === "string" && asset.detail.note !== "") {
    parts.push(asset.detail.note);
  }
  if (asset.detail.hybridOffered === true) {
    parts.push("A hybrid or post-quantum entry is in the list but is not the preferred one.");
  }
  const title = leaked
    ? `Private key committed (${algorithm})`
    : (cryptoRuleTitle(asset.ruleId) ?? `${algorithm} (${USAGE[asset.usage] ?? asset.usage})`);
  const match = asset.detail.match;
  return {
    severity,
    title,
    body: parts.join("\n\n"),
    path: asset.location.kind === "file" ? asset.location.path : null,
    startLine: asset.location.kind === "file" ? asset.location.line : null,
    evidence:
      !leaked && typeof match === "string" && match !== "" ? [{ kind: "code", text: match }] : [],
    fingerprint: cryptoFindingFingerprint(asset),
  };
};

/** An asset as it would be had its file always been at `path`: what a rename's source is compared as. */
const movedTo = (asset: CryptoAsset, path: string): CryptoAsset =>
  asset.location.kind === "file" && asset.location.path !== path
    ? { ...asset, location: { ...asset.location, path } }
    : asset;

const add = (counts: Record<string, number>, reason: string, by = 1): void => {
  counts[reason] = (counts[reason] ?? 0) + by;
};

/** Reasons a file's scan says nothing about what is in it. `asset-cap` read it in part. */
const UNREAD = new Set(["too-large", "binary", "generated", "asset-cap", "unsupported"]);

interface Options {
  readonly newClassicalSeverity: CryptoCheckSeverity;
}

export const crypto: StaticCheck<Options> = {
  kind: "crypto",
  name: "cryptography",
  defaults: { newClassicalSeverity: DEFAULT_CRYPTO_CHECK_SEVERITY },
  // The contract's Schema has the key optional; `staticCheckOptionsOf` lays it over the defaults.
  options: CryptoCheckOptions as unknown as NonNullable<StaticCheck<Options>["options"]>,
  applies: () => true,
  run: async (cx): Promise<StaticResult> => {
    const changes = await cx.reader.cryptoChanges({
      baseOid: cx.version.baseOid,
      headOid: cx.version.tipOid,
    });
    const skippedCounts: Record<string, number> = { ...changes.skippedCounts };
    const capsHit = new Set<string>();
    if (changes.truncated) capsHit.add("changes");
    const read = changes.files.slice(0, CRYPTO_CHECK_LIMITS.maxFiles);
    const unreadPaths: string[] = [];
    for (const file of changes.files.slice(read.length)) {
      add(skippedCounts, "file-cap");
      unreadPaths.push(file.path);
      capsHit.add("file-count");
    }

    const wanted: CryptoFileRef[] = [];
    for (const file of read) {
      wanted.push({ path: file.path, oid: file.oid });
      if (file.before) wanted.push(file.before);
    }
    const scans = await cx.scanBlobs(wanted);

    const introduced: CryptoAsset[] = [];
    let filesScanned = 0;
    for (const file of read) {
      const head = scans.get(blobKey(file));
      if (!head) {
        // The storage answered for less than was asked: nothing is known of this file.
        unreadPaths.push(file.path);
        add(skippedCounts, "unread");
        continue;
      }
      if (head.skipped !== null) {
        add(skippedCounts, head.skipped);
        if (UNREAD.has(head.skipped)) unreadPaths.push(file.path);
        if (head.skipped === "too-large") capsHit.add("file-size");
        if (head.skipped === "asset-cap") capsHit.add("assets-per-file");
        if (head.skipped !== "asset-cap") continue;
      }
      filesScanned++;
      const before = file.before ? scans.get(blobKey(file.before)) : undefined;
      const base = (before?.assets ?? []).map((asset) => movedTo(asset, file.path));
      introduced.push(...diffIntroduced(base, head.assets));
    }

    const findings: FindingInput[] = [];
    const kept: CryptoAsset[] = [];
    let truncated = false;
    for (const asset of introduced) {
      const severity = cryptoFindingSeverity(asset, cx.options.newClassicalSeverity);
      if (severity === null) continue;
      if (findings.length >= CRYPTO_CHECK_LIMITS.maxFindings) {
        truncated = true;
        capsHit.add("findings");
        continue;
      }
      findings.push(cryptoFinding(asset, severity));
      kept.push(asset);
    }

    const summary: CryptoCheckSummary = {
      scannerVersion: FORGE_SCANNER_VERSION,
      filesChanged: changes.files.length,
      filesScanned,
      introduced: kept,
      introducedTruncated: truncated,
      skippedCounts,
      capsHit: [...capsHit].sort(),
    };
    return {
      findings,
      // A list of changes cut short, or more findings than are written, says nothing of the rest.
      complete: !changes.truncated && !truncated,
      unreadPaths,
      summary: summary as unknown as Record<string, unknown>,
    };
  },
};
