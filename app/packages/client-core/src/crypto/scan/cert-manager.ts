import type { CryptoFinding } from "./finding";

/**
 * cert-manager `Certificate` manifests: `spec.privateKey.algorithm`.
 *
 * A parser of its own rather than a pattern rule, for two things a pattern
 * cannot say. A `Certificate` with **no** `privateKey.algorithm` gets an RSA
 * 2048 key, so the absence is the finding. And `privateKey.size` is not
 * always a bit length: for `MLDSA` it is the parameter set (44, 65 or 87).
 *
 * Read line by line from YAML, without a YAML parser: client-core's barrel
 * must not pull one in, and manifests are often templates (Helm) that no
 * parser accepts anyway.
 */

export const CERT_MANAGER_RULES = {
  algorithm: {
    id: "k8s.cert-manager.private-key-algorithm",
    title: "Private key algorithm of a cert-manager Certificate",
  },
  default: {
    id: "k8s.cert-manager.default-private-key",
    title: "cert-manager Certificate with the default RSA 2048 key",
  },
} as const;

const API_VERSION = /(?:^|\n)[ \t]*apiVersion:[ \t]*["']?cert-manager\.io\//;
const KIND = /(?:^|\n)([ \t]*)kind:[ \t]*["']?Certificate["']?[ \t]*(?=\r?\n|$)/;
const ALGORITHM = /(?:^|\n)[ \t]+algorithm:[ \t]*["']?(RSA|ECDSA|Ed25519|MLDSA)\b/;
const SIZE = /(?:^|\n)[ \t]+size:[ \t]*["']?(\d{2,5})\b/;
const PRIVATE_KEY = /(?:^|\n)([ \t]+)privateKey:[ \t]*(?:\r?\n|\{)/;
const IS_CA = /(?:^|\n)[ \t]+isCA:[ \t]*["']?true\b/;
const NAME = /(?:^|\n)[ \t]+name:[ \t]*["']?([\w.-]{1,200})/;

/** The lines indented under the key that ends at `from`, as one string. */
function blockAfter(text: string, from: number, indent: number): string {
  let end = from;
  for (;;) {
    const lineEnd = text.indexOf("\n", end);
    const line = text.slice(end, lineEnd === -1 ? text.length : lineEnd);
    const leading = /^[ \t]*/.exec(line)![0].length;
    if (line.trim() !== "" && leading <= indent && end !== from) break;
    if (lineEnd === -1) return text.slice(from);
    end = lineEnd + 1;
    if (end - from > 4000) break;
  }
  return text.slice(from, end);
}

/** Findings for every cert-manager `Certificate` in a (possibly multi-document) YAML file. */
export function scanCertManager(masked: string): CryptoFinding[] {
  const findings: CryptoFinding[] = [];
  if (!masked.includes("cert-manager.io/")) return findings;
  // Documents, with where each starts: `---` on a line of its own separates them.
  const documents: { start: number; text: string }[] = [];
  const separator = /(?:^|\n)---[ \t]*(?=\r?\n|$)/g;
  let from = 0;
  let boundary: RegExpExecArray | null;
  while ((boundary = separator.exec(masked)) !== null) {
    documents.push({ start: from, text: masked.slice(from, boundary.index) });
    from = boundary.index + boundary[0].length;
  }
  documents.push({ start: from, text: masked.slice(from) });

  for (const { start, text: part } of documents) {
    if (!API_VERSION.test(part)) continue;
    const kind = KIND.exec(part);
    if (!kind) continue;
    const kindOffset = start + kind.index + kind[0].indexOf("kind:");
    const name = NAME.exec(part)?.[1] ?? "";
    const lifetime = IS_CA.test(part) ? ({ lifetime: "long" } as const) : {};

    const privateKey = PRIVATE_KEY.exec(part);
    const block = privateKey
      ? blockAfter(part, privateKey.index + privateKey[0].length, privateKey[1]!.length)
      : "";
    const algorithm = ALGORITHM.exec(`\n${block}`);
    const size = SIZE.exec(`\n${block}`);

    if (!algorithm) {
      findings.push({
        offset: kindOffset,
        ruleId: CERT_MANAGER_RULES.default.id,
        algorithm: "RSA",
        keySize: size ? Number(size[1]) : 2048,
        usage: "certificate",
        confidence: "likely",
        match: `Certificate ${name} privateKey.algorithm unset`,
        detail: { note: "No privateKey.algorithm is set, so cert-manager issues an RSA key." },
        ...lifetime,
      });
      continue;
    }

    const offset =
      start + privateKey!.index + privateKey![0].length + Math.max(0, block.indexOf("algorithm:"));
    const finding: CryptoFinding = {
      offset,
      ruleId: CERT_MANAGER_RULES.algorithm.id,
      algorithm: algorithm[1]!,
      usage: "certificate",
      confidence: "confirmed",
      match: `Certificate ${name} privateKey.algorithm ${algorithm[1]}${size ? ` size ${size[1]}` : ""}`,
      ...lifetime,
    };
    if (algorithm[1] === "MLDSA") {
      // `size` is the parameter set here, not a bit length.
      finding.algorithm = size && /^(?:44|65|87)$/.test(size[1]!) ? `ML-DSA-${size[1]}` : "ML-DSA";
    } else if (algorithm[1] === "ECDSA") {
      const bits = size ? size[1]! : "256";
      if (bits === "256" || bits === "384" || bits === "521") finding.curve = `P-${bits}`;
    } else if (algorithm[1] === "RSA") {
      finding.keySize = size ? Number(size[1]) : 2048;
    }
    findings.push(finding);
  }
  return findings;
}
