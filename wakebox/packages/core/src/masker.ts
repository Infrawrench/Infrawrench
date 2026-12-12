/**
 * Streaming secret masker for Wakebox runtime secrets, SSE streams, logs,
 * webhook tool outputs, and centralized memories.
 *
 * Masks every registered secret value in raw, base64, and URL-encoded forms,
 * plus known platform/provider credential patterns. Uses a sliding tail buffer
 * when streaming chunks so secrets split across SSE chunk boundaries cannot
 * slip through unredacted.
 */

export const REDACTED_MARKER = "[REDACTED]";

const CREDENTIAL_PATTERNS: ReadonlyArray<RegExp> = [
  /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g,
  /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g,
  /\brk_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bwbk_[A-Za-z0-9_-]{16,}\b/g,
  /\bwbt_[A-Za-z0-9_.-]{20,}\b/g,
  /\biwg_[A-Za-z0-9_-]{16,}\b/g,
  /\biwk_[A-Za-z0-9_-]{16,}\b/g,
  /-----BEGIN [A-Z0-9 ]+PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]+PRIVATE KEY-----/g,
];

function toBase64Utf8(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function expandSecretVariants(values: ReadonlyArray<string>): string[] {
  const variants = new Set<string>();
  for (const raw of values) {
    if (raw.length < 4) continue;
    variants.add(raw);
    const b64 = toBase64Utf8(raw);
    if (b64.length >= 6) variants.add(b64);
    const b64NoPad = b64.replace(/=+$/, "");
    if (b64NoPad.length >= 6) variants.add(b64NoPad);
    const urlEncoded = encodeURIComponent(raw);
    if (urlEncoded !== raw && urlEncoded.length >= 4) variants.add(urlEncoded);
  }
  // Longest first so shorter substrings never partially mask a longer variant.
  return [...variants].sort((a, b) => b.length - a.length);
}

export interface SecretMasker {
  /** Masks a complete string (single-shot). */
  mask(text: string): string;
  /** Streams a chunk through the masker, holding back a tail buffer for boundary safety. */
  push(chunk: string): string;
  /** Flushes any remaining buffered text at end-of-stream. */
  flush(): string;
}

export function createSecretMasker(secretValues: ReadonlyArray<string> = []): SecretMasker {
  const variants = expandSecretVariants(secretValues);
  const maxVariantLen = variants.reduce((m, v) => Math.max(m, v.length), 0);
  const holdback = Math.max(maxVariantLen - 1, 64);

  const maskAll = (input: string): string => {
    let out = input;
    for (const variant of variants) {
      if (out.includes(variant)) {
        out = out.split(variant).join(REDACTED_MARKER);
      }
    }
    for (const pattern of CREDENTIAL_PATTERNS) {
      out = out.replace(pattern, REDACTED_MARKER);
    }
    return out;
  };

  let pending = "";

  return {
    mask: maskAll,
    push(chunk: string): string {
      pending += chunk;
      const masked = maskAll(pending);
      if (masked.length <= holdback) {
        pending = masked;
        return "";
      }
      const emitLen = masked.length - holdback;
      const emitted = masked.slice(0, emitLen);
      pending = masked.slice(emitLen);
      return emitted;
    },
    flush(): string {
      const out = maskAll(pending);
      pending = "";
      return out;
    },
  };
}
