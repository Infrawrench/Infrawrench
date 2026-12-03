import { base64ToBytes, bytesToBase64Unpadded, sha256Bytes } from "../sha256";
import type { CryptoFinding } from "./finding";
import { normalizeScanPath } from "./languages";

/**
 * OpenSSH public keys: `.pub` files, `authorized_keys`, `known_hosts`, and a
 * key pasted into anything else the scanner reads (cloud-init, Terraform, a
 * deploy script). A line is `[options] type base64 [comment]`; the type is
 * checked against the one the blob itself declares, so a word that merely
 * looks like a key type is not a key. The blob is public material, and the
 * asset keeps only its type, its size and its SHA-256 fingerprint, the form
 * `ssh-keygen -l` prints.
 */

export const SSH_KEY_RULES = {
  publicKey: { id: "artifact.openssh-public-key", title: "OpenSSH public key" },
  authorizedKey: { id: "artifact.ssh-authorized-key", title: "Key in authorized_keys" },
  knownHost: { id: "artifact.ssh-known-host", title: "Host key in known_hosts" },
} as const;

const KEY_TYPE =
  /(?:sk-)?(?:ssh-(?:rsa|dss|ed25519|ed448|mldsa-(?:44|65|87)|mldsa44-ed25519|mldsa87-p384)|ecdsa-sha2-nistp(?:256|384|521))(?:-cert-v01)?(?:@openssh\.com)?/
    .source;

const KEY_LINE = new RegExp(
  `(?<![\\w-])(${KEY_TYPE})[ \\t]+(AAAA[A-Za-z0-9+/]{16,12000}={0,3})`,
  "g",
);

function readUint32(bytes: Uint8Array, offset: number): number | null {
  if (offset + 4 > bytes.length) return null;
  return (
    ((bytes[offset]! << 24) |
      (bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!) >>>
    0
  );
}

/** One length-prefixed field of an SSH wire blob. */
function readField(bytes: Uint8Array, offset: number): { start: number; end: number } | null {
  const length = readUint32(bytes, offset);
  if (length === null || offset + 4 + length > bytes.length) return null;
  return { start: offset + 4, end: offset + 4 + length };
}

function bitLength(bytes: Uint8Array, start: number, end: number): number {
  let i = start;
  while (i < end && bytes[i] === 0) i++;
  if (i === end) return 0;
  let top = bytes[i]!;
  let bits = (end - i - 1) * 8;
  while (top > 0) {
    bits++;
    top >>= 1;
  }
  return bits;
}

/** What kind of file the key is in, which decides whose key it is. */
function keyContext(path: string): { ruleId: string; usage: "ssh-host-key" | "ssh-user-key" } {
  const name = normalizeScanPath(path).split("/").pop() ?? "";
  if (/^(?:ssh_)?known_hosts2?$/.test(name)) {
    return { ruleId: SSH_KEY_RULES.knownHost.id, usage: "ssh-host-key" };
  }
  if (/^authorized_keys2?$/.test(name)) {
    return { ruleId: SSH_KEY_RULES.authorizedKey.id, usage: "ssh-user-key" };
  }
  if (/^ssh_host_\w+_key\.pub$/.test(name)) {
    return { ruleId: SSH_KEY_RULES.publicKey.id, usage: "ssh-host-key" };
  }
  return { ruleId: SSH_KEY_RULES.publicKey.id, usage: "ssh-user-key" };
}

/** Find OpenSSH public keys in `masked` (a file's text with its comments blanked). */
export function scanSshPublicKeys(masked: string, path: string): CryptoFinding[] {
  const findings: CryptoFinding[] = [];
  if (!masked.includes("AAAA")) return findings;
  const context = keyContext(path);
  KEY_LINE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = KEY_LINE.exec(masked)) !== null) {
    const declared = m[1]!;
    const blob = base64ToBytes(m[2]!);
    const typeField = readField(blob, 0);
    if (!typeField) continue;
    let inner = "";
    for (let i = typeField.start; i < typeField.end && i < typeField.start + 64; i++) {
      inner += String.fromCharCode(blob[i]!);
    }
    if (inner !== declared) continue;

    const finding: CryptoFinding = {
      offset: m.index,
      ruleId: context.ruleId,
      algorithm: declared,
      usage: context.usage,
      confidence: "confirmed",
      match: "",
      detail: { keyType: declared },
    };
    if (declared === "ssh-rsa") {
      // string "ssh-rsa", mpint e, mpint n
      const exponent = readField(blob, typeField.end);
      const modulus = exponent ? readField(blob, exponent.end) : null;
      if (modulus) finding.keySize = bitLength(blob, modulus.start, modulus.end);
    }
    const fingerprint = `SHA256:${bytesToBase64Unpadded(sha256Bytes(blob))}`;
    finding.detail!.fingerprint = fingerprint;
    finding.match = `${declared} ${fingerprint}`;
    findings.push(finding);
  }
  return findings;
}
