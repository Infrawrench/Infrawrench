import {
  compareCryptoAssetsByLocation,
  normalizeCryptoMatch,
  type CryptoAsset,
  type CryptoAssetDetail,
} from "../asset";
import {
  classifyCryptoAlgorithm,
  classifyCryptoAlgorithmList,
  cryptoPriority,
  type CryptoClassification,
} from "../classify";
import { CERT_MANAGER_RULES, scanCertManager } from "./cert-manager";
import { runCryptoRules } from "./engine";
import type { CryptoFinding } from "./finding";
import {
  CRYPTO_LEXER_FAMILY,
  classifyScanPath,
  languageFromShebang,
  looksGenerated,
  mayBeDerPath,
  normalizeScanPath,
  type CryptoLanguage,
  type CryptoSkipReason,
} from "./languages";
import { lexSource, lineStarts, maskComments, positionAt } from "./lexers";
import { MANIFEST_RULES, scanManifest } from "./manifests";
import { PEM_RULES, scanDerBytes, scanPemBlocks } from "./pem";
import type { CryptoRule } from "./rule-types";
import { CRYPTO_RULES } from "./rules";
import { SSH_KEY_RULES, scanSshPublicKeys } from "./ssh-keys";
import { TERRAFORM_RULE, scanTerraform, type TerraformCryptoAttributes } from "./terraform";
import { SCANNER_VERSION } from "./version";

/**
 * The static cryptography scanner.
 *
 * Pure and synchronous: it is handed paths and contents and returns assets.
 * Fetching a tree, caching by blob and deciding what "introduced" is measured
 * against belong to the caller (the forge's static check, the GitHub pass,
 * `infrawrench crypto scan`), which is how one scanner serves all of them.
 *
 * A scan is honest about what it did not read: every file left out is
 * counted by reason, the ones a caller may want to chase are listed, and a
 * cap that was hit is named in `capsHit`. Nothing is dropped silently.
 */

/** Rules that are parsers rather than patterns, with the id each emits. */
export const CRYPTO_PARSER_RULES: readonly { id: string; title: string }[] = [
  ...Object.values(PEM_RULES),
  ...Object.values(SSH_KEY_RULES),
  ...Object.values(CERT_MANAGER_RULES),
  TERRAFORM_RULE,
  ...Object.values(MANIFEST_RULES),
];

/** Every rule id the scanner can emit: the pattern rules and the parsers. */
export const CRYPTO_SCAN_RULE_IDS: readonly string[] = [
  ...CRYPTO_RULES.map((rule) => rule.id),
  ...CRYPTO_PARSER_RULES.map((rule) => rule.id),
];

const RULE_TITLES: ReadonlyMap<string, string> = new Map(
  [...CRYPTO_RULES, ...CRYPTO_PARSER_RULES].map((rule) => [rule.id, rule.title]),
);

/** A rule's title, for a finding's heading. English; a data string to the UI. */
export function cryptoRuleTitle(ruleId: string): string | undefined {
  return RULE_TITLES.get(ruleId);
}

export const CRYPTO_SCAN_DEFAULTS = {
  /** Files read in one scan. */
  maxFiles: 20_000,
  /** One file, in bytes (1 MiB). Larger files are generated or data. */
  maxFileBytes: 1_048_576,
  /** All files read in one scan, in bytes (256 MiB). */
  maxTotalBytes: 268_435_456,
  /** Assets kept from one file. */
  maxAssetsPerFile: 500,
  /** Entries kept in `skipped`. Counts in `skippedCounts` are never capped. */
  maxSkippedListed: 2_000,
} as const;

export interface CryptoScanOptions {
  maxFiles?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
  maxAssetsPerFile?: number;
  maxSkippedListed?: number;
  /**
   * Which Terraform attributes carry an algorithm, supplied by the caller
   * from plugin fields flagged `crypto` (see `terraform.ts`). The scanner
   * names no provider attribute itself.
   */
  terraformCryptoAttributes?: TerraformCryptoAttributes;
  /**
   * Keep assets for symmetric ciphers and hashes too. Off by default: the
   * inventory is of what has to migrate, and the rules capture such names
   * only incidentally (`Cipher.getInstance` is matched for RSA alone).
   */
  includeNotAffected?: boolean;
  /** The pattern rules to run. Defaults to all of them; the tests narrow it. */
  rules?: readonly CryptoRule[];
}

export interface CryptoScanFile {
  path: string;
  content: string | Uint8Array;
}

export interface CryptoSkippedFile {
  path: string;
  reason: CryptoSkipReason;
}

/** A cap a scan ran into. An empty `capsHit` means the scan read everything it was given. */
export type CryptoScanCap =
  "file-count" | "file-size" | "total-bytes" | "assets-per-file" | "skipped-list";

export interface CryptoScanResult {
  scannerVersion: string;
  /** Sorted by path, line, column and rule. */
  assets: CryptoAsset[];
  filesScanned: number;
  bytesScanned: number;
  /**
   * Files not read, or (reason `asset-cap`) read only in part, for a reason
   * a reader may act on: too large, binary, generated, or past a cap. Files
   * the scanner simply has no rules for (`unsupported`), lockfiles and
   * dependency directories are counted in `skippedCounts` and not listed.
   * Capped at `maxSkippedListed`; `capsHit` says when it was.
   */
  skipped: CryptoSkippedFile[];
  /** Every file left out, by reason. Never capped. */
  skippedCounts: Partial<Record<CryptoSkipReason, number>>;
  /** Which caps were hit, sorted. */
  capsHit: CryptoScanCap[];
}

/** The result of scanning one file's content. */
export interface CryptoFileScan {
  assets: CryptoAsset[];
  /** Set when the file was not read, or (`asset-cap`) read only in part. */
  skipped?: CryptoSkipReason;
  /** Bytes read, 0 when the file was skipped before decoding. */
  bytes: number;
}

/** Reasons counted but not listed: they say nothing a reader can act on. */
const UNLISTED: ReadonlySet<CryptoSkipReason> = new Set<CryptoSkipReason>([
  "unsupported",
  "excluded-directory",
  "lockfile",
]);

/** How many leading bytes are checked for a NUL, the test Git itself uses for "binary". */
const BINARY_SNIFF = 8000;

function isBinary(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length, BINARY_SNIFF);
  for (let i = 0; i < end; i++) if (bytes[i] === 0) return true;
  return false;
}

function isBinaryText(text: string): boolean {
  const end = Math.min(text.length, BINARY_SNIFF);
  for (let i = 0; i < end; i++) if (text.charCodeAt(i) === 0) return true;
  return false;
}

/** UTF-8 size of a string without encoding it. */
function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

function classify(finding: CryptoFinding): CryptoClassification & { hybridOffered?: boolean } {
  if (finding.list) {
    return classifyCryptoAlgorithmList(
      finding.list.names,
      finding.usage,
      finding.list.order,
      finding.lifetime,
    );
  }
  return classifyCryptoAlgorithm({
    algorithm: finding.algorithm,
    keySize: finding.keySize,
    curve: finding.curve,
    usage: finding.usage,
    lifetime: finding.lifetime,
  });
}

/** Turn one file's findings into assets: classify, place, count identical matches, sort. */
function toAssets(
  findings: readonly CryptoFinding[],
  path: string,
  text: string,
  language: CryptoLanguage,
  includeNotAffected: boolean,
): CryptoAsset[] {
  const starts = lineStarts(text);
  const assets: { asset: CryptoAsset; offset: number }[] = [];
  const seen = new Set<string>();
  for (const finding of [...findings].sort((a, b) => a.offset - b.offset)) {
    const classified = classify(finding);
    if (classified.status === "unknown" && finding.skipUnrecognised) continue;
    if (classified.status === "not-affected" && !includeNotAffected) continue;
    // Two rules, or one rule twice, on the same spot report it once.
    const dedupe = `${finding.ruleId}\u001f${finding.offset}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);

    const status = finding.forceUnknown ? "unknown" : classified.status;
    const detail: CryptoAssetDetail = {
      ...finding.detail,
      match: normalizeCryptoMatch(finding.match),
      language,
    };
    if (finding.list) detail.list = finding.list.names.join(",");
    if (classified.hybridOffered && status !== "hybrid" && status !== "pq")
      detail.hybridOffered = true;
    if (classified.note !== undefined && detail.note === undefined) detail.note = classified.note;

    const position = positionAt(starts, finding.offset);
    const asset: CryptoAsset = {
      source: "static",
      location: { kind: "file", path, line: position.line, column: position.column },
      algorithm: classified.algorithm,
      usage: finding.usage,
      status,
      priority: finding.forceUnknown
        ? cryptoPriority(finding.usage, "unknown", finding.lifetime)
        : classified.priority,
      confidence: finding.confidence,
      ruleId: finding.ruleId,
      detail,
    };
    if (classified.keySize !== undefined) asset.keySize = classified.keySize;
    if (classified.curve !== undefined) asset.curve = classified.curve;
    assets.push({ asset, offset: finding.offset });
  }

  // Number identical matches in file order, so each has its own key.
  const occurrences = new Map<string, number>();
  for (const { asset } of assets) {
    const identity = `${asset.ruleId}\u001f${asset.algorithm}\u001f${asset.usage}\u001f${asset.detail.match ?? ""}`;
    const n = (occurrences.get(identity) ?? 0) + 1;
    occurrences.set(identity, n);
    asset.detail.occurrence = n;
  }
  return assets.map(({ asset }) => asset);
}

/**
 * Scan one file's content. The unit a per-blob cache stores: the result
 * depends on the path (it picks the language and some parsers) as well as
 * the bytes, so a cache keys on both, with `SCANNER_VERSION`.
 *
 * Applies the path rules, the size cap, the binary and generated checks and
 * the per-file asset cap, and says in `skipped` which one stopped it.
 */
export function scanCryptoFile(
  file: CryptoScanFile,
  options: CryptoScanOptions = {},
): CryptoFileScan {
  const path = normalizeScanPath(file.path);
  const decision = classifyScanPath(path);
  if (!decision.scan) return { assets: [], skipped: decision.reason, bytes: 0 };

  const maxFileBytes = options.maxFileBytes ?? CRYPTO_SCAN_DEFAULTS.maxFileBytes;
  const maxAssets = options.maxAssetsPerFile ?? CRYPTO_SCAN_DEFAULTS.maxAssetsPerFile;
  const includeNotAffected = options.includeNotAffected ?? false;
  const content = file.content;
  const bytes = typeof content === "string" ? utf8Length(content) : content.length;
  if (bytes > maxFileBytes) return { assets: [], skipped: "too-large", bytes: 0 };

  let text: string;
  if (typeof content === "string") {
    if (isBinaryText(content)) return { assets: [], skipped: "binary", bytes: 0 };
    text = content;
  } else if (isBinary(content)) {
    if (!mayBeDerPath(path)) return { assets: [], skipped: "binary", bytes: 0 };
    const assets = toAssets(scanDerBytes(content), path, "", "text", includeNotAffected);
    return assets.length > 0 ? { assets, bytes } : { assets: [], skipped: "binary", bytes: 0 };
  } else {
    text = new TextDecoder("utf-8", { fatal: false }).decode(content);
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (looksGenerated(text)) return { assets: [], skipped: "generated", bytes: 0 };

  const language =
    decision.language === "text" ? (languageFromShebang(text) ?? "text") : decision.language;
  const kinds = lexSource(text, language);
  const masked = maskComments(text, kinds, CRYPTO_LEXER_FAMILY[language] === "shell");

  const findings: CryptoFinding[] = [
    ...runCryptoRules(options.rules ?? CRYPTO_RULES, language, path, text, masked, kinds),
    ...scanPemBlocks(masked),
    ...scanSshPublicKeys(masked, path),
    ...scanManifest(masked, path),
  ];
  if (language === "yaml") findings.push(...scanCertManager(masked));
  if (language === "hcl" && options.terraformCryptoAttributes) {
    findings.push(...scanTerraform(text, kinds, options.terraformCryptoAttributes));
  }

  const assets = toAssets(findings, path, text, language, includeNotAffected);
  if (assets.length > maxAssets) {
    return { assets: assets.slice(0, maxAssets), skipped: "asset-cap", bytes };
  }
  return { assets, bytes };
}

/**
 * Scan a set of files. Lazy over `files`: once the file or byte cap is
 * reached nothing more is decoded, but the iterable is still drained so
 * every file left out is counted.
 */
export function scanFiles(
  files: Iterable<CryptoScanFile>,
  options: CryptoScanOptions = {},
): CryptoScanResult {
  const maxFiles = options.maxFiles ?? CRYPTO_SCAN_DEFAULTS.maxFiles;
  const maxTotalBytes = options.maxTotalBytes ?? CRYPTO_SCAN_DEFAULTS.maxTotalBytes;
  const maxSkippedListed = options.maxSkippedListed ?? CRYPTO_SCAN_DEFAULTS.maxSkippedListed;

  const assets: CryptoAsset[] = [];
  const skipped: CryptoSkippedFile[] = [];
  const skippedCounts: Partial<Record<CryptoSkipReason, number>> = {};
  const caps = new Set<CryptoScanCap>();
  let filesScanned = 0;
  let bytesScanned = 0;

  const skip = (path: string, reason: CryptoSkipReason) => {
    skippedCounts[reason] = (skippedCounts[reason] ?? 0) + 1;
    if (reason === "too-large") caps.add("file-size");
    if (reason === "file-cap") caps.add("file-count");
    if (reason === "total-bytes-cap") caps.add("total-bytes");
    if (reason === "asset-cap") caps.add("assets-per-file");
    if (UNLISTED.has(reason)) return;
    if (skipped.length >= maxSkippedListed) {
      caps.add("skipped-list");
      return;
    }
    skipped.push({ path, reason });
  };

  for (const file of files) {
    const path = normalizeScanPath(file.path);
    const decision = classifyScanPath(path);
    if (!decision.scan) {
      skip(path, decision.reason);
      continue;
    }
    if (filesScanned >= maxFiles) {
      skip(path, "file-cap");
      continue;
    }
    const size = typeof file.content === "string" ? file.content.length : file.content.length;
    if (
      bytesScanned + size > maxTotalBytes &&
      size <= (options.maxFileBytes ?? CRYPTO_SCAN_DEFAULTS.maxFileBytes)
    ) {
      skip(path, "total-bytes-cap");
      continue;
    }
    const result = scanCryptoFile({ path, content: file.content }, options);
    if (result.skipped !== undefined) skip(path, result.skipped);
    if (result.skipped === undefined || result.skipped === "asset-cap") {
      filesScanned++;
      bytesScanned += result.bytes;
      for (const asset of result.assets) assets.push(asset);
    }
  }

  assets.sort(compareCryptoAssetsByLocation);
  skipped.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return {
    scannerVersion: SCANNER_VERSION,
    assets,
    filesScanned,
    bytesScanned,
    skipped,
    skippedCounts,
    capsHit: [...caps].sort(),
  };
}
