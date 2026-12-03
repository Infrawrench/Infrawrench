/**
 * The first two things an SSH server says, both in the clear: its
 * identification string (RFC 4253, section 4.2) and its `SSH_MSG_KEXINIT`
 * (section 7.1), which lists every key exchange method and host key
 * algorithm it accepts. Reading them takes no key exchange, no
 * authentication and no credentials.
 */

/** What a probe identifies itself as. Nothing follows it: the probe never sends a KEXINIT. */
export const SSH_PROBE_IDENTIFICATION = "SSH-2.0-InfrawrenchProbe_1.0\r\n";

/** RFC 4253: an identification string is at most 255 characters with its line ending. */
const MAX_IDENTIFICATION = 255;
/** Lines a server may send before its identification (a banner, a notice). */
const MAX_PREAMBLE = 8_192;
/** RFC 4253 section 6.1: every implementation handles packets of 35000 bytes. */
const MAX_PACKET = 35_000;
/** The most bytes a caller ever needs to hand over. */
export const SSH_HELLO_MAX_BYTES = MAX_PREAMBLE + MAX_IDENTIFICATION + 4 + MAX_PACKET;

const SSH_MSG_KEXINIT = 20;
const MAX_NAMES = 256;
const MAX_NAME_LENGTH = 64;

export interface SshKexInit {
  kexAlgorithms: string[];
  hostKeyAlgorithms: string[];
  /** Ciphers client to server, then the ones server to client that are not already listed. */
  ciphers: string[];
  macs: string[];
  compression: string[];
}

export type SshServerHello =
  | { kind: "hello"; banner: string; kexInit: SshKexInit }
  /** More bytes are needed. `banner` is set once the identification line has been read. */
  | { kind: "incomplete"; banner?: string }
  | { kind: "not-ssh" };

/** A name-list: uint32 length, then comma-separated US-ASCII names (RFC 4251, section 5). */
function readNameList(bytes: Uint8Array, offset: number, end: number): [string[], number] | null {
  if (offset + 4 > end) return null;
  const length =
    bytes[offset]! * 0x1000000 +
    ((bytes[offset + 1]! << 16) | (bytes[offset + 2]! << 8) | bytes[offset + 3]!);
  const start = offset + 4;
  const stop = start + length;
  if (stop > end) return null;
  const names: string[] = [];
  let name = "";
  for (let i = start; i <= stop; i++) {
    const c = i === stop ? 0x2c : bytes[i]!;
    if (c === 0x2c) {
      if (name !== "") {
        if (names.length >= MAX_NAMES) return null;
        names.push(name);
      }
      name = "";
      continue;
    }
    // Names are printable US-ASCII without spaces; anything else is not a KEXINIT.
    if (c <= 0x20 || c >= 0x7f || name.length >= MAX_NAME_LENGTH) return null;
    name += String.fromCharCode(c);
  }
  return [names, stop];
}

function parseKexInitPayload(bytes: Uint8Array, start: number, end: number): SshKexInit | null {
  // byte SSH_MSG_KEXINIT, byte[16] cookie, ten name-lists, boolean, uint32.
  if (end - start < 17 || bytes[start] !== SSH_MSG_KEXINIT) return null;
  let offset = start + 17;
  const lists: string[][] = [];
  for (let i = 0; i < 10; i++) {
    const read = readNameList(bytes, offset, end);
    if (!read) return null;
    lists.push(read[0]);
    offset = read[1];
  }
  const merge = (a: string[], b: string[]): string[] => [...a, ...b.filter((n) => !a.includes(n))];
  return {
    kexAlgorithms: lists[0]!,
    hostKeyAlgorithms: lists[1]!,
    ciphers: merge(lists[2]!, lists[3]!),
    macs: merge(lists[4]!, lists[5]!),
    compression: merge(lists[6]!, lists[7]!),
  };
}

/**
 * Read a server's identification string and its KEXINIT from the start of a
 * connection. Call it again with more bytes while it says `incomplete`, and
 * stop feeding it at {@link SSH_HELLO_MAX_BYTES}. The bytes are untrusted:
 * every length is capped and checked, and nothing here throws.
 */
export function parseSshServerHello(bytes: Uint8Array): SshServerHello {
  let lineStart = 0;
  let banner: string | undefined;
  let packetStart = -1;
  while (banner === undefined) {
    // Does this line start like an identification? Decide on as few bytes as there are.
    const prefix = [0x53, 0x53, 0x48, 0x2d]; // "SSH-"
    let isIdentification = true;
    for (let i = 0; i < 4 && lineStart + i < bytes.length; i++) {
      if (bytes[lineStart + i] !== prefix[i]) {
        isIdentification = false;
        break;
      }
    }
    let lineEnd = -1;
    const limit = Math.min(
      bytes.length,
      lineStart + (isIdentification ? MAX_IDENTIFICATION : MAX_PREAMBLE),
    );
    for (let i = lineStart; i < limit; i++) {
      const c = bytes[i]!;
      if (c === 0x0a) {
        lineEnd = i;
        break;
      }
      // Text only: a NUL or another control byte means this is not SSH talking.
      if (c !== 0x0d && c !== 0x09 && (c < 0x20 || c === 0x7f)) return { kind: "not-ssh" };
    }
    if (lineEnd === -1) {
      if (limit < bytes.length || bytes.length - lineStart >= MAX_PREAMBLE)
        return { kind: "not-ssh" };
      // Nothing yet, or a line still arriving. A server that speaks first with
      // something other than "SSH-" and a line ending is caught by the checks above.
      return { kind: "incomplete" };
    }
    if (!isIdentification) {
      if (lineEnd + 1 > MAX_PREAMBLE) return { kind: "not-ssh" };
      lineStart = lineEnd + 1;
      continue;
    }
    let text = "";
    const stop = lineEnd > lineStart && bytes[lineEnd - 1] === 0x0d ? lineEnd - 1 : lineEnd;
    for (let i = lineStart; i < stop; i++) text += String.fromCharCode(bytes[i]!);
    // Only protocol 2 (and 1.99, which is 2 with a version 1 fallback) has a KEXINIT.
    if (!/^SSH-(2\.0|1\.99)-\S/.test(text)) return { kind: "not-ssh" };
    banner = text;
    packetStart = lineEnd + 1;
  }

  // uint32 packet_length, byte padding_length, payload, padding. No MAC before NEWKEYS.
  if (packetStart + 5 > bytes.length) return { kind: "incomplete", banner };
  const packetLength =
    bytes[packetStart]! * 0x1000000 +
    ((bytes[packetStart + 1]! << 16) | (bytes[packetStart + 2]! << 8) | bytes[packetStart + 3]!);
  const paddingLength = bytes[packetStart + 4]!;
  if (packetLength < 2 || packetLength > MAX_PACKET || paddingLength + 1 >= packetLength) {
    return { kind: "not-ssh" };
  }
  const end = packetStart + 4 + packetLength;
  if (end > bytes.length) return { kind: "incomplete", banner };
  const kexInit = parseKexInitPayload(bytes, packetStart + 5, end - paddingLength);
  if (!kexInit) return { kind: "not-ssh" };
  return { kind: "hello", banner, kexInit };
}
