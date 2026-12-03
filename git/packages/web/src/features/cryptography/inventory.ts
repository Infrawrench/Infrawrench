/**
 * What the Cryptography pages say of the scanner's vocabularies. The values
 * are the scanner's (client-core `crypto/`), sent as strings so a newer
 * server's additions still render: anything not named here shows as it is.
 */
import type { CryptoCounts, CryptoScan } from "@infrawrench/git-contract";
import type { BadgeTone } from "../../components/Badge";

export const STATUS_ORDER = ["vulnerable", "unknown", "hybrid", "pq", "not-affected"] as const;

const STATUS_LABEL: Readonly<Record<string, string>> = {
  vulnerable: "Vulnerable",
  unknown: "Unknown",
  hybrid: "Hybrid",
  pq: "Post-quantum",
  "not-affected": "Not affected",
};

const STATUS_TONE: Readonly<Record<string, BadgeTone>> = {
  vulnerable: "danger",
  unknown: "warning",
  hybrid: "notice",
  pq: "success",
  "not-affected": "neutral",
};

export const statusLabel = (status: string): string => STATUS_LABEL[status] ?? status;
export const statusTone = (status: string): BadgeTone => STATUS_TONE[status] ?? "outline";

const USAGE_LABEL: Readonly<Record<string, string>> = {
  "key-exchange": "Key exchange",
  encryption: "Encryption",
  signature: "Signature",
  certificate: "Certificate",
  "stored-key": "Stored key",
  "ssh-host-key": "SSH host key",
  "ssh-user-key": "SSH user key",
  library: "Library",
};

export const usageLabel = (usage: string): string => USAGE_LABEL[usage] ?? usage;

/** What a model called the code an asset is in. Its words, shown beside the scanner's row. */
const VERDICT_LABEL: Readonly<Record<string, string>> = {
  real: "In use",
  test: "Test fixture",
  doc: "Documentation",
  vendored: "Vendored code",
  unclear: "Unclear",
};

export const verdictLabel = (verdict: string): string => VERDICT_LABEL[verdict] ?? verdict;

/** Whether an assessment run is still waiting or working. */
export const assessmentActive = (run: { readonly status: string } | null | undefined): boolean =>
  run != null && (run.status === "queued" || run.status === "running");

export const PRIORITIES = ["1", "2", "3", "4"] as const;

const PRIORITY_LABEL: Readonly<Record<string, string>> = {
  "1": "Key exchange and encryption",
  "2": "Long-lived signing and keys",
  "3": "Short-lived signatures",
  "4": "Libraries and the rest",
};

export const priorityLabel = (priority: string | number): string =>
  PRIORITY_LABEL[String(priority)] ?? `Priority ${priority}`;

/** `RSA-2048`, `ECDSA P-256`: an algorithm with what sizes it, when the scan read it. */
export const algorithmLabel = (asset: {
  readonly algorithm: string;
  readonly keySize: number | null;
  readonly curve: string | null;
}): string =>
  asset.curve !== null
    ? `${asset.algorithm} ${asset.curve}`
    : asset.keySize !== null
      ? `${asset.algorithm}-${asset.keySize}`
      : asset.algorithm;

const CAP_LABEL: Readonly<Record<string, string>> = {
  "file-count": "more files than one scan reads",
  "file-size": "files over 1 MB",
  "total-bytes": "more bytes than one scan reads",
  "assets-per-file": "a file with more assets than are kept",
  assets: "more assets than one inventory keeps",
  tree: "more directories than one scan walks",
};

const SKIP_LABEL: Readonly<Record<string, string>> = {
  "too-large": "too large",
  binary: "binary",
  generated: "generated",
  lockfile: "lockfiles",
  "excluded-directory": "dependency and build directories",
  unsupported: "not a kind of file the scanner reads",
  "file-cap": "past the file limit",
  "total-bytes-cap": "past the size limit",
  "asset-cap": "read in part",
  unread: "could not be read",
};

/** What a scan left out, in words: the limits it ran into and how many files by reason. Empty when nothing. */
export function scanGaps(scan: Pick<CryptoScan, "capsHit" | "skippedCounts">): string[] {
  const gaps = scan.capsHit.map((cap) => `Limit reached: ${CAP_LABEL[cap] ?? cap}`);
  const skipped = Object.entries(scan.skippedCounts)
    .filter(([, count]) => count > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([reason, count]) => `${count.toLocaleString("en")} ${SKIP_LABEL[reason] ?? reason}`);
  if (skipped.length > 0) gaps.push(`Not read: ${skipped.join(", ")}`);
  return gaps;
}

/** How many assets need migrating: the vulnerable ones and the ones the scanner could not read. */
export const needingAttention = (counts: CryptoCounts): number =>
  (counts.byStatus["vulnerable"] ?? 0) + (counts.byStatus["unknown"] ?? 0);

/** Saves text as a file from the page, with nothing sent anywhere. */
export function saveFile(name: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
