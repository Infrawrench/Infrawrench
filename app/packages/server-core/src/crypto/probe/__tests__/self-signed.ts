import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";

/**
 * A self-signed certificate made in the test with `node:crypto` alone, so no
 * private key is ever committed and nothing shells out to `openssl`.
 */

function der(tag: number, ...parts: Uint8Array[]): Buffer {
  const body = Buffer.concat(parts);
  const length =
    body.length < 0x80
      ? Buffer.from([body.length])
      : body.length < 0x100
        ? Buffer.from([0x81, body.length])
        : Buffer.from([0x82, body.length >> 8, body.length & 0xff]);
  return Buffer.concat([Buffer.from([tag]), length, body]);
}

function oid(dotted: string): Buffer {
  const [first, second, ...rest] = dotted.split(".").map(Number) as [number, number, ...number[]];
  const bytes = [first * 40 + second];
  for (const arc of rest) {
    const group = [arc & 0x7f];
    for (let v = arc >> 7; v > 0; v >>= 7) group.unshift((v & 0x7f) | 0x80);
    bytes.push(...group);
  }
  return der(0x06, Buffer.from(bytes));
}

const NULL = Buffer.from([0x05, 0x00]);

function certificate(key: { publicKey: KeyObject; privateKey: KeyObject }, kind: "ec" | "rsa") {
  const algorithm =
    kind === "ec"
      ? der(0x30, oid("1.2.840.10045.4.3.2")) // ecdsa-with-SHA256
      : der(0x30, oid("1.2.840.113549.1.1.11"), NULL); // sha256WithRSAEncryption
  const name = der(
    0x30,
    der(0x31, der(0x30, oid("2.5.4.3"), der(0x0c, Buffer.from("probe.test")))),
  );
  const validity = der(
    0x30,
    der(0x17, Buffer.from("250101000000Z")),
    der(0x17, Buffer.from("491231235959Z")),
  );
  const spki = key.publicKey.export({ type: "spki", format: "der" });
  const serial = createHash("sha256").update(spki).digest().subarray(0, 8);
  serial[0] = serial[0]! & 0x7f || 1;
  const tbs = der(
    0x30,
    der(0xa0, der(0x02, Buffer.from([2]))), // v3
    der(0x02, serial),
    algorithm,
    name,
    validity,
    name,
    spki,
  );
  const signature = sign("sha256", tbs, key.privateKey);
  const full = der(0x30, tbs, algorithm, der(0x03, Buffer.from([0]), signature));
  const body = full
    .toString("base64")
    .match(/.{1,64}/g)!
    .join("\n");
  return {
    key: key.privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    cert: `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----\n`,
  };
}

export function selfSignedEc(): { key: string; cert: string } {
  return certificate(generateKeyPairSync("ec", { namedCurve: "prime256v1" }), "ec");
}

export function selfSignedRsa(): { key: string; cert: string } {
  return certificate(generateKeyPairSync("rsa", { modulusLength: 2048 }), "rsa");
}
