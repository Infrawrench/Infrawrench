import { tlsGroupName } from "./tls-groups";

/**
 * Just enough of TLS 1.3 (RFC 8446) to ask a server which key exchange group
 * it picks: a ClientHello builder and a reader for the first thing the server
 * says back. Bytes in, bytes out; no socket, no key agreement. The handshake
 * is never finished: once the ServerHello, HelloRetryRequest or alert has been
 * read the caller closes the connection.
 */

const RECORD_HANDSHAKE = 22;
const RECORD_ALERT = 21;
const HANDSHAKE_CLIENT_HELLO = 1;
const HANDSHAKE_SERVER_HELLO = 2;

const EXT_SERVER_NAME = 0;
const EXT_SUPPORTED_GROUPS = 10;
const EXT_SIGNATURE_ALGORITHMS = 13;
const EXT_SUPPORTED_VERSIONS = 43;
const EXT_KEY_SHARE = 51;

const TLS_1_2 = 0x0303;
const TLS_1_3 = 0x0304;

/** TLS_AES_128_GCM_SHA256, TLS_AES_256_GCM_SHA384, TLS_CHACHA20_POLY1305_SHA256. */
const CIPHER_SUITES = [0x1301, 0x1302, 0x1303];

/**
 * Every signature scheme a server might hold a certificate for, so the
 * server never refuses the hello for want of one: ECDSA, RSA-PSS, EdDSA,
 * RSA PKCS #1 and ML-DSA (0x0904 to 0x0906).
 */
const SIGNATURE_SCHEMES = [
  0x0403, 0x0503, 0x0603, 0x0807, 0x0808, 0x0804, 0x0805, 0x0806, 0x0809, 0x080a, 0x080b, 0x0401,
  0x0501, 0x0601, 0x0904, 0x0905, 0x0906,
];

/**
 * The `random` of a HelloRetryRequest: SHA-256 of "HelloRetryRequest"
 * (RFC 8446, section 4.1.3). It is what tells one from a ServerHello.
 */
export const HELLO_RETRY_REQUEST_RANDOM: Uint8Array = new Uint8Array([
  0xcf, 0x21, 0xad, 0x74, 0xe5, 0x9a, 0x61, 0x11, 0xbe, 0x1d, 0x8c, 0x02, 0x1e, 0x65, 0xb8, 0x91,
  0xc2, 0xa2, 0x11, 0x16, 0x7a, 0xbb, 0x8c, 0x5e, 0x07, 0x9e, 0x09, 0xe2, 0xc8, 0xa8, 0x33, 0x9c,
]);

export interface TlsClientHelloInput {
  /**
   * The name for SNI. Left out of the hello when it is empty or an IP
   * literal, which RFC 6066 does not allow there.
   */
  serverName?: string | undefined;
  /** Code points for `supported_groups`, in preference order. At least one. */
  groups: readonly number[];
  /**
   * The one key share sent, or `null` for an empty `key_share`, which asks
   * the server to choose a group with a HelloRetryRequest (RFC 8446, section
   * 4.2.8). The group has to be one of `groups`. For X25519 the key is any
   * 32 bytes: the handshake is never finished, so nobody needs the private
   * half.
   */
  keyShare: { group: number; key: Uint8Array } | null;
  /** 32 bytes from the caller's random source. */
  random: Uint8Array;
  /** 32 bytes for `legacy_session_id`, which middleboxes expect to be there. */
  sessionId: Uint8Array;
}

class Writer {
  private chunks: number[] = [];
  u8(v: number): this {
    this.chunks.push(v & 0xff);
    return this;
  }
  u16(v: number): this {
    this.chunks.push((v >> 8) & 0xff, v & 0xff);
    return this;
  }
  u24(v: number): this {
    this.chunks.push((v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff);
    return this;
  }
  bytes(b: Uint8Array | readonly number[]): this {
    for (let i = 0; i < b.length; i++) this.chunks.push(b[i]! & 0xff);
    return this;
  }
  /** `body` behind a length of `size` bytes. */
  vec(size: 1 | 2 | 3, body: Uint8Array): this {
    if (size === 1) this.u8(body.length);
    else if (size === 2) this.u16(body.length);
    else this.u24(body.length);
    return this.bytes(body);
  }
  done(): Uint8Array {
    return Uint8Array.from(this.chunks);
  }
}

function isIpLiteral(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
}

function asciiBytes(text: string): Uint8Array | null {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c <= 0x20 || c >= 0x7f) return null;
    out[i] = c;
  }
  return out;
}

function extension(type: number, body: Uint8Array): Uint8Array {
  return new Writer().u16(type).vec(2, body).done();
}

/**
 * A TLS 1.3 ClientHello in one handshake record. Throws on input that could
 * not be a hello (no group, a share for a group not offered, wrong lengths):
 * those are programming errors, not something a server caused.
 */
export function buildTlsClientHello(input: TlsClientHelloInput): Uint8Array {
  if (input.groups.length === 0 || input.groups.length > 64) {
    throw new Error("A ClientHello offers between 1 and 64 groups");
  }
  if (input.random.length !== 32) throw new Error("ClientHello random is 32 bytes");
  if (input.sessionId.length !== 32) throw new Error("ClientHello session id is 32 bytes");
  if (input.keyShare) {
    if (!input.groups.includes(input.keyShare.group)) {
      throw new Error("The key share's group is not one of the groups offered");
    }
    if (input.keyShare.key.length === 0 || input.keyShare.key.length > 4096) {
      throw new Error("A key share is between 1 and 4096 bytes");
    }
  }

  const extensions = new Writer();
  const name = input.serverName?.trim().replace(/\.$/, "").toLowerCase() ?? "";
  const nameBytes =
    name !== "" && !isIpLiteral(name) && name.length <= 253 ? asciiBytes(name) : null;
  if (nameBytes) {
    // ServerNameList { NameType host_name(0), HostName<1..2^16-1> }
    const entry = new Writer().u8(0).vec(2, nameBytes).done();
    extensions.bytes(extension(EXT_SERVER_NAME, new Writer().vec(2, entry).done()));
  }

  const groupList = new Writer();
  for (const group of input.groups) groupList.u16(group);
  extensions.bytes(extension(EXT_SUPPORTED_GROUPS, new Writer().vec(2, groupList.done()).done()));

  const schemes = new Writer();
  for (const scheme of SIGNATURE_SCHEMES) schemes.u16(scheme);
  extensions.bytes(extension(EXT_SIGNATURE_ALGORITHMS, new Writer().vec(2, schemes.done()).done()));

  extensions.bytes(
    extension(EXT_SUPPORTED_VERSIONS, new Writer().vec(1, new Writer().u16(TLS_1_3).done()).done()),
  );

  const shares = new Writer();
  if (input.keyShare) shares.u16(input.keyShare.group).vec(2, input.keyShare.key);
  extensions.bytes(extension(EXT_KEY_SHARE, new Writer().vec(2, shares.done()).done()));

  const suites = new Writer();
  for (const suite of CIPHER_SUITES) suites.u16(suite);

  const body = new Writer()
    .u16(TLS_1_2) // legacy_version
    .bytes(input.random)
    .vec(1, input.sessionId)
    .vec(2, suites.done())
    .vec(1, Uint8Array.of(0)) // legacy_compression_methods: null
    .vec(2, extensions.done())
    .done();

  const handshake = new Writer().u8(HANDSHAKE_CLIENT_HELLO).vec(3, body).done();
  // The record layer says TLS 1.0 on a first flight, for old middleboxes.
  return new Writer().u8(RECORD_HANDSHAKE).u16(0x0301).vec(2, handshake).done();
}

/** RFC 8446 section 6.2 and the IANA "TLS Alerts" registry: the ones a hello can draw. */
const ALERT_NAMES: Readonly<Record<number, string>> = {
  0: "close_notify",
  10: "unexpected_message",
  20: "bad_record_mac",
  22: "record_overflow",
  40: "handshake_failure",
  42: "bad_certificate",
  47: "illegal_parameter",
  50: "decode_error",
  51: "decrypt_error",
  70: "protocol_version",
  71: "insufficient_security",
  80: "internal_error",
  86: "inappropriate_fallback",
  109: "missing_extension",
  110: "unsupported_extension",
  112: "unrecognized_name",
  116: "certificate_required",
  120: "no_application_protocol",
};

export function tlsVersionName(version: number): string {
  switch (version) {
    case 0x0304:
      return "TLSv1.3";
    case 0x0303:
      return "TLSv1.2";
    case 0x0302:
      return "TLSv1.1";
    case 0x0301:
      return "TLSv1";
    case 0x0300:
      return "SSLv3";
    default:
      return `0x${version.toString(16).padStart(4, "0")}`;
  }
}

export type TlsServerReply =
  | {
      kind: "server-hello" | "hello-retry-request";
      /** The negotiated version: `supported_versions` when present, else the legacy field. */
      version: number;
      versionName: string;
      /** The group of the server's key share (or the one a retry asks for). TLS 1.3 only. */
      group?: number;
      groupName?: string;
      cipherSuite: number;
    }
  | { kind: "alert"; level: number; description: number; name: string }
  /** Well-formed so far, and more bytes are needed. */
  | { kind: "incomplete" }
  /** Not a TLS server's answer to a ClientHello. */
  | { kind: "not-tls" };

/** A ServerHello carrying an ML-KEM-1024 hybrid share is about 1.7 kB; nothing read here is near this. */
const MAX_HANDSHAKE = 16_384;

function parseServerHello(body: Uint8Array): TlsServerReply {
  // legacy_version(2) random(32) session_id<0..32> cipher_suite(2) compression(1) extensions<..>
  if (body.length < 2 + 32 + 1) return { kind: "not-tls" };
  const legacyVersion = (body[0]! << 8) | body[1]!;
  if (body[0] !== 0x03) return { kind: "not-tls" };
  let retry = true;
  for (let i = 0; i < 32; i++) {
    if (body[2 + i] !== HELLO_RETRY_REQUEST_RANDOM[i]) {
      retry = false;
      break;
    }
  }
  let offset = 34;
  const sessionLength = body[offset]!;
  offset += 1 + sessionLength;
  if (sessionLength > 32 || offset + 3 > body.length) return { kind: "not-tls" };
  const cipherSuite = (body[offset]! << 8) | body[offset + 1]!;
  offset += 3;

  let version = legacyVersion;
  let group: number | undefined;
  // A TLS 1.2 ServerHello may end here, with no extensions at all.
  if (offset + 2 <= body.length) {
    const end = offset + 2 + ((body[offset]! << 8) | body[offset + 1]!);
    offset += 2;
    if (end > body.length) return { kind: "not-tls" };
    while (offset + 4 <= end) {
      const type = (body[offset]! << 8) | body[offset + 1]!;
      const length = (body[offset + 2]! << 8) | body[offset + 3]!;
      const start = offset + 4;
      offset = start + length;
      if (offset > end) return { kind: "not-tls" };
      if (type === EXT_SUPPORTED_VERSIONS && length === 2) {
        version = (body[start]! << 8) | body[start + 1]!;
      } else if (type === EXT_KEY_SHARE && length >= 2) {
        // ServerHello: KeyShareEntry { group, key<1..2^16-1> }. HelloRetryRequest: the group alone.
        group = (body[start]! << 8) | body[start + 1]!;
      }
    }
  }

  const reply: TlsServerReply = {
    kind: retry ? "hello-retry-request" : "server-hello",
    version,
    versionName: tlsVersionName(version),
    cipherSuite,
  };
  if (group !== undefined && version === TLS_1_3) {
    reply.group = group;
    reply.groupName = tlsGroupName(group);
  }
  return reply;
}

/**
 * Read the first thing a server sent after a ClientHello: a ServerHello, a
 * HelloRetryRequest or an alert. Anything after it (the encrypted flight) is
 * ignored. The bytes are untrusted: every length is checked against the
 * buffer before it is used, and nothing here throws.
 */
export function parseTlsServerReply(bytes: Uint8Array): TlsServerReply {
  const handshake: number[] = [];
  let offset = 0;
  while (true) {
    if (offset + 5 > bytes.length) {
      // Fewer than five bytes of something that has not yet looked wrong.
      if (offset < bytes.length) {
        const type = bytes[offset]!;
        if (type !== RECORD_HANDSHAKE && type !== RECORD_ALERT) return { kind: "not-tls" };
        if (offset + 1 < bytes.length && bytes[offset + 1] !== 0x03) return { kind: "not-tls" };
      }
      return { kind: "incomplete" };
    }
    const type = bytes[offset]!;
    const length = (bytes[offset + 3]! << 8) | bytes[offset + 4]!;
    if (bytes[offset + 1] !== 0x03 || bytes[offset + 2]! > 0x04) return { kind: "not-tls" };
    // A plaintext record holds at most 2^14 bytes.
    if (length === 0 || length > 16_384) return { kind: "not-tls" };
    if (type !== RECORD_HANDSHAKE && type !== RECORD_ALERT) return { kind: "not-tls" };
    const start = offset + 5;
    const end = start + length;

    if (type === RECORD_ALERT) {
      // An alert in the middle of a handshake message is not something a server sends.
      if (handshake.length > 0 || length !== 2) return { kind: "not-tls" };
      if (end > bytes.length) return { kind: "incomplete" };
      const description = bytes[start + 1]!;
      return {
        kind: "alert",
        level: bytes[start]!,
        description,
        name: ALERT_NAMES[description] ?? `alert_${description}`,
      };
    }

    const available = Math.min(end, bytes.length);
    for (let i = start; i < available; i++) handshake.push(bytes[i]!);
    if (handshake.length >= 1 && handshake[0] !== HANDSHAKE_SERVER_HELLO)
      return { kind: "not-tls" };
    if (handshake.length >= 4) {
      const messageLength = (handshake[1]! << 16) | (handshake[2]! << 8) | handshake[3]!;
      if (messageLength > MAX_HANDSHAKE) return { kind: "not-tls" };
      if (handshake.length >= 4 + messageLength) {
        return parseServerHello(Uint8Array.from(handshake.slice(4, 4 + messageLength)));
      }
    }
    if (end > bytes.length) return { kind: "incomplete" };
    offset = end;
  }
}
