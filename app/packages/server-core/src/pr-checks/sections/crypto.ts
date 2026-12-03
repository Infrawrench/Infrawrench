/**
 * The `crypto` section: the RSA and elliptic-curve cryptography a pull
 * request introduces, by client-core's static scanner (`crypto/scan`).
 *
 * - **Static only.** No model reads the pull request here. An AI assessment
 *   of a pull request is a separate, optional step that is not built; its
 *   output would be its own part of the report and its own comment section,
 *   and would never change what this section found.
 * - **Introduced only.** Each changed file is scanned as it is at the head
 *   and as it was at the merge base, and what the head has that the base
 *   did not (`diffIntroduced`, by `cryptoAssetKey`) is reported. What the
 *   repository already uses is the default-branch inventory's, not every
 *   pull request's. A renamed file is compared with the file it was, so
 *   moving a file introduces nothing.
 * - **Severity** is the organisation's
 *   (`crypto_settings.default_new_classical_severity`) for what is
 *   quantum-vulnerable, and maps to GitHub's annotation levels: `note` is a
 *   notice, `should-fix` a warning, `must-fix` a failure, which also fails
 *   the check. An algorithm the scanner could not read and a dependency
 *   signal are notes: neither is evidence of a new use. Hybrid and
 *   post-quantum cryptography is not reported. The forge's static check
 *   (`git/packages/worker/src/static-checks/crypto.ts`) has the same rules.
 * - **A committed private key is its type and its place.** The scanner does
 *   not read past the key's header line, and nothing here quotes the file.
 * - **Nothing from the pull request is run**, as with the cost section.
 */
import {
  NIST_IR_8547_TIMELINE,
  PR_CHECK_CRYPTO_MAX_FILES,
  PR_CHECK_CRYPTO_MAX_FINDINGS,
  cryptoAlgorithmLabel,
  cryptoAssetKey,
  cryptoRuleTitle,
  diffIntroduced,
  scanCryptoFile,
  shouldScanPath,
  type CryptoAsset,
  type CryptoNewClassicalSeverity,
  type PrCheckConclusion,
  type PrCheckCryptoFinding,
  type PrCheckCryptoSection,
  type TerraformCryptoAttributes,
} from "@infrawrench/client-core";

import type { GithubCheckRunAnnotation } from "../../github/issues-api.js";
import type { PrCheckSourceFile } from "../diff.js";
import type { PrCheckSection } from "./types.js";

/** Rows in the section's table before the rest are counted, not listed. */
const MAX_TABLE_ROWS = 40;

const ANNOTATION_LEVEL: Readonly<
  Record<CryptoNewClassicalSeverity, GithubCheckRunAnnotation["annotation_level"]>
> = {
  note: "notice",
  "should-fix": "warning",
  "must-fix": "failure",
};

const SEVERITY_RANK: Readonly<Record<CryptoNewClassicalSeverity, number>> = {
  "must-fix": 0,
  "should-fix": 1,
  note: 2,
};

const SEVERITY_LABEL: Readonly<Record<CryptoNewClassicalSeverity, string>> = {
  "must-fix": "must fix",
  "should-fix": "should fix",
  note: "note",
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

/** GitHub's level for an organisation's severity. */
export function cryptoAnnotationLevel(
  severity: CryptoNewClassicalSeverity,
): GithubCheckRunAnnotation["annotation_level"] {
  return ANNOTATION_LEVEL[severity];
}

/** Whether an introduced asset is reported, and how severely. Null: not reported. */
export function cryptoFindingSeverity(
  asset: CryptoAsset,
  configured: CryptoNewClassicalSeverity,
): CryptoNewClassicalSeverity | null {
  if (asset.detail.leakedPrivateKey === true) {
    // A committed private key is reported whatever its algorithm, and never as a mere note.
    return configured === "note" ? "should-fix" : configured;
  }
  if (asset.status === "hybrid" || asset.status === "pq" || asset.status === "not-affected") {
    return null;
  }
  if (asset.status === "unknown" || asset.usage === "library") return "note";
  return configured;
}

/** An asset as it would be had its file always been at `path`: what a rename's source is compared as. */
function movedTo(asset: CryptoAsset, path: string): CryptoAsset {
  return asset.location.kind === "file" && asset.location.path !== path
    ? { ...asset, location: { ...asset.location, path } }
    : asset;
}

function toFinding(asset: CryptoAsset, severity: CryptoNewClassicalSeverity): PrCheckCryptoFinding {
  const location = asset.location;
  const algorithm = cryptoAlgorithmLabel(asset);
  const leaked = asset.detail.leakedPrivateKey === true;
  return {
    assetKey: cryptoAssetKey(asset),
    path: location.kind === "file" ? location.path : "",
    line: location.kind === "file" ? location.line : 1,
    algorithm,
    usage: asset.usage,
    status: asset.status,
    ruleId: asset.ruleId,
    title: leaked
      ? `Private key committed (${algorithm})`
      : (cryptoRuleTitle(asset.ruleId) ?? `${algorithm} (${USAGE[asset.usage] ?? asset.usage})`),
    severity,
    leakedPrivateKey: leaked,
  };
}

export interface CryptoSectionInput {
  /** Changed files, both sides. `after` null is a removed file, which introduces nothing. */
  files: readonly PrCheckSourceFile[];
  severity: CryptoNewClassicalSeverity;
  terraformCryptoAttributes?: TerraformCryptoAttributes | undefined;
  /** Changed files that were not read at all, by reason (a cap, a file GitHub would not give). */
  unread?: Record<string, number> | undefined;
  /** Caps the caller hit before the files got here (`changes`, `file-count`). */
  capsHit?: readonly string[] | undefined;
}

/** Scan both sides of every changed file and keep what the head introduces. Pure. */
export function analyzeCryptoSection(input: CryptoSectionInput): PrCheckCryptoSection {
  const options = input.terraformCryptoAttributes
    ? { terraformCryptoAttributes: input.terraformCryptoAttributes }
    : {};
  const skippedCounts: Record<string, number> = { ...input.unread };
  const caps = new Set<string>(input.capsHit ?? []);
  const findings: PrCheckCryptoFinding[] = [];
  let filesScanned = 0;

  for (const file of input.files) {
    if (file.after === null) continue;
    const head = scanCryptoFile({ path: file.path, content: file.after }, options);
    if (head.skipped !== undefined) {
      skippedCounts[head.skipped] = (skippedCounts[head.skipped] ?? 0) + 1;
      if (head.skipped === "too-large") caps.add("file-size");
      if (head.skipped === "asset-cap") caps.add("assets-per-file");
      if (head.skipped !== "asset-cap") continue;
    }
    filesScanned++;
    const base =
      file.before === null
        ? []
        : scanCryptoFile(
            { path: file.previousPath ?? file.path, content: file.before },
            options,
          ).assets.map((asset) => movedTo(asset, file.path));
    for (const asset of diffIntroduced(base, head.assets)) {
      const severity = cryptoFindingSeverity(asset, input.severity);
      if (severity) findings.push(toFinding(asset, severity));
    }
  }

  findings.sort(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) ||
      a.line - b.line,
  );
  if (findings.length > PR_CHECK_CRYPTO_MAX_FINDINGS) caps.add("findings");
  return {
    severity: input.severity,
    introduced: findings.slice(0, PR_CHECK_CRYPTO_MAX_FINDINGS),
    introducedCount: findings.length,
    filesScanned,
    capsHit: [...caps].sort(),
    skippedCounts,
  };
}

/**
 * Which of a pull request's changed files the section reads: the ones the
 * scanner has rules for, up to the cap. The rest are counted.
 */
export function selectCryptoFiles<T extends { filename: string; status: string }>(
  listed: readonly T[],
): { files: T[]; unread: Record<string, number>; capsHit: string[] } {
  const files: T[] = [];
  const unread: Record<string, number> = {};
  const capsHit: string[] = [];
  for (const file of listed) {
    if (file.status === "removed") continue;
    if (!shouldScanPath(file.filename)) continue;
    if (files.length >= PR_CHECK_CRYPTO_MAX_FILES) {
      unread["file-cap"] = (unread["file-cap"] ?? 0) + 1;
      if (!capsHit.includes("file-count")) capsHit.push("file-count");
      continue;
    }
    files.push(file);
  }
  return { files, unread, capsHit };
}

function cell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

const CAP_NOTE: Readonly<Record<string, string>> = {
  changes: "the pull request changes more files than the check lists",
  "file-count": `only the first ${PR_CHECK_CRYPTO_MAX_FILES} changed files were read`,
  "file-size": "a changed file is too large to read",
  "assets-per-file": "a changed file holds more uses than are kept from one file",
  findings: `only the first ${PR_CHECK_CRYPTO_MAX_FINDINGS} are kept`,
};

/** The section's Markdown, or null when there is nothing to say. */
export function renderCryptoMarkdown(section: PrCheckCryptoSection): string | null {
  const notes = section.capsHit.flatMap((cap) => (CAP_NOTE[cap] ? [CAP_NOTE[cap]] : []));
  const unread = section.skippedCounts["unread"] ?? 0;
  if (unread > 0)
    notes.push(`${plural(unread, "changed file", "changed files")} could not be read`);
  if (section.introducedCount === 0 && notes.length === 0) return null;

  const lines: string[] = ["### Cryptography", ""];
  if (section.introducedCount === 0) {
    lines.push("No new RSA or elliptic-curve cryptography was found in the files that were read.");
  } else {
    const keys = section.introduced.filter((f) => f.leakedPrivateKey).length;
    lines.push(
      `This pull request introduces **${plural(section.introducedCount, "use", "uses")}** of public-key cryptography that a quantum computer breaks, or that could not be read.` +
        (keys > 0
          ? ` ${plural(keys, "private key is", "private keys are")} committed in it: replace ${keys === 1 ? "it" : "them"} and take ${keys === 1 ? "it" : "them"} out of the repository's history.`
          : ""),
      "",
      "| File | Line | Algorithm | Usage | Severity |",
      "| --- | ---: | --- | --- | --- |",
    );
    for (const f of section.introduced.slice(0, MAX_TABLE_ROWS)) {
      lines.push(
        `| \`${cell(f.path)}\` | ${f.line} | ${cell(f.leakedPrivateKey ? `${f.algorithm} private key` : f.algorithm)} | ${USAGE[f.usage] ?? f.usage} | ${SEVERITY_LABEL[f.severity]} |`,
      );
    }
    if (section.introducedCount > MAX_TABLE_ROWS) {
      lines.push("", `…and ${section.introducedCount - MAX_TABLE_ROWS} more.`);
    }
  }
  lines.push("");
  if (notes.length > 0) {
    lines.push(`Not everything was read: ${notes.join("; ")}.`, "");
  }
  lines.push(
    `<sub>Static analysis of the files this pull request changes; only what it introduces is listed. ${NIST_IR_8547_TIMELINE.source.name} deprecates quantum-vulnerable public-key cryptography after ${NIST_IR_8547_TIMELINE.deprecatedAfter} and disallows it after ${NIST_IR_8547_TIMELINE.disallowedAfter}.</sub>`,
  );
  return lines.join("\n");
}

/** One annotation per introduced use, at the organisation's severity. */
export function renderCryptoAnnotations(section: PrCheckCryptoSection): GithubCheckRunAnnotation[] {
  return section.introduced.map((f) => ({
    path: f.path,
    start_line: f.line,
    end_line: f.line,
    annotation_level: ANNOTATION_LEVEL[f.severity],
    title: f.title.slice(0, 255),
    message: f.leakedPrivateKey
      ? "A private key is committed here. Only its type and its place are recorded. Replace the key and take it out of the repository's history."
      : f.status === "unknown"
        ? `${f.algorithm} (${USAGE[f.usage] ?? f.usage}): the algorithm could not be read, so it is not counted as safe.`
        : f.usage === "library"
          ? `${f.algorithm}: a dependency that implements quantum-vulnerable public-key cryptography.`
          : `${f.algorithm} (${USAGE[f.usage] ?? f.usage}) is quantum-vulnerable. ${NIST_IR_8547_TIMELINE.source.name} deprecates it after ${NIST_IR_8547_TIMELINE.deprecatedAfter} and disallows it after ${NIST_IR_8547_TIMELINE.disallowedAfter}.`,
  }));
}

/** `must-fix` findings fail the check; anything less leaves the conclusion to the other sections. */
export function cryptoConclusion(section: PrCheckCryptoSection): PrCheckConclusion {
  return section.introduced.some((f) => f.severity === "must-fix") ? "failure" : "success";
}

export const cryptoSection: PrCheckSection = {
  id: "crypto",
  title: (report) =>
    report.crypto && report.crypto.introducedCount > 0
      ? {
          text: `${plural(report.crypto.introducedCount, "new use", "new uses")} of classical cryptography`,
          empty: false,
        }
      : null,
  markdown: (report) => (report.crypto ? renderCryptoMarkdown(report.crypto) : null),
  annotations: (report) => (report.crypto ? renderCryptoAnnotations(report.crypto) : []),
  conclusion: (report) => (report.crypto ? cryptoConclusion(report.crypto) : "success"),
  conclusionLine: (conclusion) =>
    conclusion === "failure"
      ? "> ❌ This pull request introduces cryptography the organization requires to be fixed.\n\n"
      : "",
  worthComment: (report) => (report.crypto?.introducedCount ?? 0) > 0,
};
