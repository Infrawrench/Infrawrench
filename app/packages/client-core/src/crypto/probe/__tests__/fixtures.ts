/**
 * Bytes servers really sent, captured on 2026-12-03 with this package's own
 * ClientHello (random 0x11 x 32, session id 0x22 x 32) and SSH identification.
 * Only the first record of each TLS reply is kept; the encrypted flight that
 * follows a ServerHello is not read by anything.
 */
export function hexBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** cloudflare.com:443, offered X25519MLKEM768 alone with no key share. */
export const HRR_X25519MLKEM768 = hexBytes(
  "1603030058020000540303cf21ad74e59a6111be1d8c021e65b891c2a211167abb8c5e079e09e2c8a8339c202222222222222222222222222222222222222222222222222222222222222222130100000c002b000203040033000211ec",
);

/** github.com:443, offered x25519 alone with no key share. */
export const HRR_X25519 = hexBytes(
  "1603030058020000540303cf21ad74e59a6111be1d8c021e65b891c2a211167abb8c5e079e09e2c8a8339c202222222222222222222222222222222222222222222222222222222222222222130100000c002b0002030400330002001d",
);

/** cloudflare.com:443, offered x25519 with an X25519 key share. */
export const SERVER_HELLO_X25519 = hexBytes(
  "160303007a020000760303ffb19cfe3cde5e00a089128364c9ea86cd4b7b2c294a5ccd59a9d93162d08b9f202222222222222222222222222222222222222222222222222222222222222222130100002e00330024001d00207d506577477b28af667f05034d40e1185ae41b03ecb4dfef90ea3205fbe6882b002b00020304",
);

/** github.com:443, offered X25519MLKEM768 alone with no key share: fatal handshake_failure. */
export const ALERT_HANDSHAKE_FAILURE = hexBytes("15030300020228");

/** github.com:22: identification string, then SSH_MSG_KEXINIT. */
export const SSH_GITHUB = hexBytes(
  "5353482d322e302d65623032303263300d0a000003340b14c8a378253be10625cc00b76c53c405c5000000f96d6c6b656d3736387832353531392d7368613235362c736e747275703736317832353531392d7368613531322c736e747275703736317832353531392d736861353132406f70656e7373682e636f6d2c637572766532353531392d7368613235362c637572766532353531392d736861323536406c69627373682e6f72672c656364682d736861322d6e697374703235362c656364682d736861322d6e697374703338342c656364682d736861322d6e697374703532312c6469666669652d68656c6c6d616e2d67726f75702d65786368616e67652d7368613235362c6b65782d7374726963742d732d763030406f70656e7373682e636f6d000000417373682d656432353531392c65636473612d736861322d6e697374703235362c7273612d736861322d3531322c7273612d736861322d3235362c7373682d7273610000006c63686163686132302d706f6c7931333035406f70656e7373682e636f6d2c6165733235362d67636d406f70656e7373682e636f6d2c6165733132382d67636d406f70656e7373682e636f6d2c6165733235362d6374722c6165733139322d6374722c6165733132382d6374720000006c63686163686132302d706f6c7931333035406f70656e7373682e636f6d2c6165733235362d67636d406f70656e7373682e636f6d2c6165733132382d67636d406f70656e7373682e636f6d2c6165733235362d6374722c6165733139322d6374722c6165733132382d63747200000057686d61632d736861322d3531322d65746d406f70656e7373682e636f6d2c686d61632d736861322d3235362d65746d406f70656e7373682e636f6d2c686d61632d736861322d3531322c686d61632d736861322d32353600000057686d61632d736861322d3531322d65746d406f70656e7373682e636f6d2c686d61632d736861322d3235362d65746d406f70656e7373682e636f6d2c686d61632d736861322d3531322c686d61632d736861322d323536000000156e6f6e652c7a6c6962406f70656e7373682e636f6d000000156e6f6e652c7a6c6962406f70656e7373682e636f6d000000000000000000000000000000000000000000000000",
);

export function ascii(text: string): Uint8Array {
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function u32(value: number): Uint8Array {
  return Uint8Array.of(value >>> 24, (value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff);
}

/** An SSH_MSG_KEXINIT packet with the given key exchange and host key lists. */
export function sshKexInitPacket(kex: string[], hostKeys: string[]): Uint8Array {
  const list = (names: string[]): Uint8Array => {
    const body = ascii(names.join(","));
    return concat(u32(body.length), body);
  };
  const payload = concat(
    Uint8Array.of(20),
    new Uint8Array(16).fill(0xab),
    list(kex),
    list(hostKeys),
    list(["aes256-ctr"]),
    list(["aes256-ctr"]),
    list(["hmac-sha2-256"]),
    list(["hmac-sha2-256"]),
    list(["none"]),
    list(["none"]),
    list([]),
    list([]),
    Uint8Array.of(0),
    u32(0),
  );
  const padding = 8 - ((payload.length + 5) % 8) + 4;
  return concat(
    u32(payload.length + padding + 1),
    Uint8Array.of(padding),
    payload,
    new Uint8Array(padding),
  );
}
