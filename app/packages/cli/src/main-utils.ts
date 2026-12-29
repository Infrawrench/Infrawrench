import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { profileDir } from "./platform";
import { markPhase } from "./startup-timing";

export class UserFacingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserFacingError";
  }
}

let key: Buffer | undefined;

/** Keep the existing CLI token file format and never overwrite an unreadable key. */
export function getEncryptionKey(): Buffer {
  if (key) return key;
  const file = path.join(profileDir(), "master.key");
  if (!fs.existsSync(file)) {
    const fresh = crypto.randomBytes(32);
    try {
      fs.writeFileSync(file, fresh.toString("base64"), { mode: 0o600, flag: "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  const existing = Buffer.from(fs.readFileSync(file, "utf8"), "base64");
  if (existing.length !== 32)
    throw new UserFacingError(
      "The CLI profile key is invalid. Restore master.key to read this session.",
    );
  if (process.platform !== "win32") fs.chmodSync(file, 0o600);
  markPhase("master key read");
  key = existing;
  return key;
}

const V2_PREFIX = "v2:";

// With `aad`: emits `v2:<base64>`, AAD-bound (server-core wire format).
// Without `aad`: emits the legacy unprefixed v1 format (cloud-auth tokens,
// pre-existing rows).
export function encryptValue(
  plaintext: string,
  key: Buffer,
  aad?: string | Buffer,
): { ciphertext: string; iv: string } {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  if (aad != null) {
    cipher.setAAD(Buffer.isBuffer(aad) ? aad : Buffer.from(aad, "utf8"));
  }
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  const payload = Buffer.concat([encrypted, tag]).toString("base64");
  return {
    ciphertext: aad != null ? V2_PREFIX + payload : payload,
    iv: iv.toString("base64"),
  };
}

// `v2:<base64>` requires the same AAD; bare `<base64>` (v1) ignores AAD for
// back-compat with rows written before AAD existed.
export function decryptValue(
  ciphertext: string,
  ivBase64: string,
  key: Buffer,
  aad?: string | Buffer,
): string {
  const iv = Buffer.from(ivBase64, "base64");
  let payload: Buffer;
  let isV2: boolean;
  if (ciphertext.startsWith(V2_PREFIX)) {
    payload = Buffer.from(ciphertext.slice(V2_PREFIX.length), "base64");
    isV2 = true;
  } else {
    payload = Buffer.from(ciphertext, "base64");
    isV2 = false;
  }
  const tag = payload.subarray(-16);
  const encrypted = payload.subarray(0, -16);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  if (isV2) {
    if (aad == null) {
      throw new Error("AAD is required to decrypt v2 ciphertext");
    }
    decipher.setAAD(Buffer.isBuffer(aad) ? aad : Buffer.from(aad, "utf8"));
  }
  decipher.setAuthTag(tag);
  return decipher.update(encrypted).toString("utf8") + decipher.final("utf8");
}
