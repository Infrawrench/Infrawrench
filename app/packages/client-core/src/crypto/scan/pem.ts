import { base64ToBytes, sha256Hex } from "../sha256";
import {
  parseCertificate,
  parseCertificateRequest,
  parseRsaPublicKey,
  parseSubjectPublicKeyInfo,
  type DerPublicKey,
} from "./asn1";
import type { CryptoFinding } from "./finding";

/**
 * PEM blocks, in a key file or embedded in anything else the scanner reads
 * (a YAML secret template, a string in source, a Terraform heredoc).
 *
 * Certificates, public keys and certificate requests are decoded and their
 * public key read. **A private key is never decoded.** It is recognised by
 * its `-----BEGIN … PRIVATE KEY-----` line, typed from the words on that line
 * alone. Two things past the line are checked and neither reads the key: the
 * one line break that tells a real block from a string constant such as
 * `pem.includes("-----BEGIN RSA PRIVATE KEY-----")`, and how far away the
 * matching END line is, which tells a key from a placeholder. The body is
 * never copied, decoded or inspected. The asset carries the
 * header text, the location and `leakedPrivateKey: true`, and no byte of the
 * key, so callers can hand it to the leaked-credentials flow.
 */

export const PEM_RULES = {
  certificate: { id: "artifact.x509-certificate", title: "X.509 certificate" },
  publicKey: { id: "artifact.pem-public-key", title: "Public key in PEM" },
  request: { id: "artifact.pem-certificate-request", title: "Certificate signing request" },
  privateKey: { id: "artifact.pem-private-key", title: "Private key committed in PEM" },
} as const;

const BEGIN = /-----BEGIN ([A-Z0-9][A-Z0-9 ]{0,40})-----/g;

/** The largest block read. An SLH-DSA certificate is about 70 kB of base64. */
const MAX_BLOCK = 131_072;
/**
 * The shortest body a real private key has is about 64 base64 characters
 * (an Ed25519 key in PKCS #8); anything well under that is a placeholder.
 */
const MIN_PRIVATE_KEY_BODY = 40;
/** A block shorter than this is a placeholder (`MIIB...`), not a certificate. */
const MIN_BODY = 64;

/** What the words before `PRIVATE KEY` say the key is. `unknown` when they say nothing. */
const PRIVATE_KEY_ALGORITHM: Readonly<Record<string, string>> = {
  RSA: "RSA",
  EC: "EC",
  DSA: "DSA",
  // PKCS #8, encrypted PKCS #8, OpenSSH and PGP name no algorithm in the header.
  "": "unknown",
  ENCRYPTED: "unknown",
  OPENSSH: "unknown",
  PGP: "unknown",
};

/**
 * The base64 of a block's body. In a file that is the body; in source it may
 * be split across string literals and carry `\n` escapes, which are removed.
 */
function bodyBytes(body: string): Uint8Array {
  const joined = body.replace(/\\[nrt]/g, "").replace(/["'`][ \t\r\n]*[+.,]?[ \t\r\n]*["'`]/g, "");
  return base64ToBytes(joined);
}

function publicKeyFinding(
  offset: number,
  rule: { id: string },
  key: DerPublicKey,
  usage: "certificate" | "stored-key",
  fingerprint: string,
  what: string,
): CryptoFinding {
  const finding: CryptoFinding = {
    offset,
    ruleId: rule.id,
    algorithm: key.algorithm,
    usage,
    confidence: "confirmed",
    match: `${what} sha256:${fingerprint}`,
    detail: { fingerprint: `sha256:${fingerprint}` },
  };
  if (key.keySize !== undefined) finding.keySize = key.keySize;
  if (key.curve !== undefined) finding.curve = key.curve;
  return finding;
}

function certificateFinding(offset: number, der: Uint8Array): CryptoFinding | null {
  const certificate = parseCertificate(der);
  if (!certificate) return null;
  const finding = publicKeyFinding(
    offset,
    PEM_RULES.certificate,
    certificate.publicKey,
    "certificate",
    sha256Hex(der),
    "certificate",
  );
  const detail = finding.detail!;
  if (certificate.subject !== undefined) detail.subject = certificate.subject;
  if (certificate.issuer !== undefined) detail.issuer = certificate.issuer;
  if (certificate.notBefore !== undefined) detail.notBefore = certificate.notBefore;
  if (certificate.notAfter !== undefined) detail.notAfter = certificate.notAfter;
  detail.signatureAlgorithm = certificate.signatureAlgorithm;
  detail.ca = certificate.ca;
  detail.selfSigned = certificate.selfSigned;
  if (certificate.ca) finding.lifetime = "long";
  return finding;
}

/** A certificate or public key that looked like one and could not be read: `unknown`, not nothing. */
function unreadable(
  offset: number,
  rule: { id: string },
  usage: "certificate" | "stored-key",
  der: Uint8Array,
  what: string,
): CryptoFinding {
  const fingerprint = sha256Hex(der);
  return {
    offset,
    ruleId: rule.id,
    algorithm: "unknown",
    usage,
    confidence: "possible",
    match: `${what} sha256:${fingerprint}`,
    detail: { fingerprint: `sha256:${fingerprint}`, note: "The block could not be parsed." },
  };
}

/** Find PEM blocks in `masked` (a file's text with its comments blanked). */
export function scanPemBlocks(masked: string): CryptoFinding[] {
  const findings: CryptoFinding[] = [];
  if (!masked.includes("-----BEGIN ")) return findings;
  BEGIN.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = BEGIN.exec(masked)) !== null) {
    const label = m[1]!;
    const offset = m.index;
    const headerEnd = offset + m[0].length;

    const privateKey = /^(?:(.*) )?PRIVATE KEY(?: BLOCK)?$/.exec(label);
    if (privateKey) {
      // Only a line break after the header makes it a block: a real one, or
      // the `\n` escape a key takes inside a string (a JSON credential file).
      if (!/^(?:\r?\n|\\r|\\n)/.test(masked.slice(headerEnd, headerEnd + 2))) continue;
      // A form placeholder or a test stub (`...`, `fake`) closes almost at
      // once. Only the distance to the END line is measured; what lies
      // between is not looked at.
      const close = masked.indexOf(`-----END ${label}-----`, headerEnd);
      if (close !== -1 && close - headerEnd < MIN_PRIVATE_KEY_BODY) continue;
      const kind = privateKey[1] ?? "";
      const detail: CryptoFinding["detail"] = { leakedPrivateKey: true, keyFormat: label };
      if (kind === "ENCRYPTED") detail.encrypted = true;
      findings.push({
        offset,
        ruleId: PEM_RULES.privateKey.id,
        algorithm: PRIVATE_KEY_ALGORITHM[kind] ?? "unknown",
        usage: "stored-key",
        confidence: "confirmed",
        match: m[0],
        detail,
      });
      continue;
    }

    const isCertificate = /^(?:TRUSTED |X509 )?CERTIFICATE$/.test(label);
    const isRequest = /^(?:NEW )?CERTIFICATE REQUEST$/.test(label);
    const isPublicKey = label === "PUBLIC KEY" || label === "RSA PUBLIC KEY";
    if (!isCertificate && !isRequest && !isPublicKey) continue;

    const end = masked.indexOf(`-----END ${label}-----`, headerEnd);
    if (end === -1 || end - headerEnd > MAX_BLOCK) continue;
    BEGIN.lastIndex = end;
    const der = bodyBytes(masked.slice(headerEnd, end));
    if (der.length < MIN_BODY || der[0] !== 0x30) continue;

    if (isCertificate) {
      findings.push(
        certificateFinding(offset, der) ??
          unreadable(offset, PEM_RULES.certificate, "certificate", der, "certificate"),
      );
    } else if (isRequest) {
      const request = parseCertificateRequest(der);
      if (request) {
        const finding = publicKeyFinding(
          offset,
          PEM_RULES.request,
          request.publicKey,
          "certificate",
          sha256Hex(der),
          "certificate request",
        );
        if (request.subject !== undefined) finding.detail!.subject = request.subject;
        findings.push(finding);
      } else {
        findings.push(
          unreadable(offset, PEM_RULES.request, "certificate", der, "certificate request"),
        );
      }
    } else {
      const key =
        label === "RSA PUBLIC KEY" ? parseRsaPublicKey(der) : parseSubjectPublicKeyInfo(der);
      findings.push(
        key
          ? publicKeyFinding(
              offset,
              PEM_RULES.publicKey,
              key,
              "stored-key",
              sha256Hex(der),
              "public key",
            )
          : unreadable(offset, PEM_RULES.publicKey, "stored-key", der, "public key"),
      );
    }
  }
  return findings;
}

/**
 * Read a binary DER file: a certificate, a certificate request or a public
 * key. Anything else (a private key included) is left alone: telling a DER
 * private key from other DER means reading into it, which the scanner does
 * not do.
 */
export function scanDerBytes(bytes: Uint8Array): CryptoFinding[] {
  if (bytes.length < MIN_BODY || bytes[0] !== 0x30) return [];
  const certificate = certificateFinding(0, bytes);
  if (certificate) return [certificate];
  const request = parseCertificateRequest(bytes);
  if (request) {
    const finding = publicKeyFinding(
      0,
      PEM_RULES.request,
      request.publicKey,
      "certificate",
      sha256Hex(bytes),
      "certificate request",
    );
    if (request.subject !== undefined) finding.detail!.subject = request.subject;
    return [finding];
  }
  const key = parseSubjectPublicKeyInfo(bytes);
  if (key) {
    return [
      publicKeyFinding(0, PEM_RULES.publicKey, key, "stored-key", sha256Hex(bytes), "public key"),
    ];
  }
  return [];
}
